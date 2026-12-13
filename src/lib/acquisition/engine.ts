/**
 * The acquisition engine.
 *
 * It takes a reading that a source adapter produced and does the same four
 * things for every source: fingerprint it so a repeated sync does not duplicate
 * it, detect that the source changed, match it against this business's records,
 * and decide what a person still has to review. It then stores the item.
 *
 * What it cannot do is post. It does not import the ledger, it cannot create a
 * transaction, and no amount it stores is a balance. The only path from an
 * acquired item to the books is a person opening the evidence in Add, seeing a
 * prepared draft, and confirming it through the existing posting engine.
 */
import "server-only";

import { all } from "../db";
import { sha256Hex } from "../files/hash";
import { resolveParty } from "../parties/resolve";
import { phoneKey } from "./phone";
import { sourceDescriptor } from "./registry";
import {
  findItemByFingerprint,
  findLatestBySourceRef,
  insertItem,
  listPaymentProfiles,
  markPaymentProfileConflict,
  recordAttempt,
  recordSuccess,
  touchItem,
  type ItemRow,
} from "./store";
import { detectProfileConflict } from "./upi-uri";
import type {
  AcquisitionFields,
  AcquisitionOutcome,
  AcquisitionSourceType,
  AdapterReading,
  ConsentStatus,
  MatchResult,
  ReviewReason,
} from "./types";
import { NO_MATCH } from "./types";

export interface AcquireRequest {
  businessId: string;
  actor: string;
  sourceType: AcquisitionSourceType;
  consent: ConsentStatus;
  reading: AdapterReading;
}

export type AcquireResult =
  | { ok: true; outcome: AcquisitionOutcome }
  | { ok: false; reason: "permission_denied" | "unsupported_source" };

function textField(fields: AcquisitionFields, name: keyof AcquisitionFields): string | null {
  const field = fields[name];
  if (!field || field.value === null || field.value === undefined) return null;
  return String(field.value);
}

function minorField(fields: AcquisitionFields, name: keyof AcquisitionFields): number | null {
  const field = fields[name];
  if (!field || typeof field.value !== "number" || !Number.isFinite(field.value)) return null;
  return Math.round(field.value);
}

/* -------------------------------------------------------------------------- */
/* Matching                                                                   */
/* -------------------------------------------------------------------------- */

async function matchByVpa(businessId: string, vpa: string): Promise<MatchResult> {
  const rows = await all<{ party_id: string; name: string; kind: "customer" | "supplier" }>(
    `SELECT h.party_id, p.name, p.kind
     FROM party_upi_ids h
     JOIN parties p ON p.id = h.party_id AND p.business_id = h.business_id
     WHERE h.business_id = ? AND h.upi_id = ? AND p.is_archived = 0`,
    [businessId, vpa.toLowerCase()],
  );
  if (rows.length === 1) {
    return {
      status: "matched",
      partyId: rows[0].party_id,
      partyName: rows[0].name,
      basis: "vpa",
      candidates: [{ id: rows[0].party_id, name: rows[0].name, kind: rows[0].kind }],
      detail: null,
    };
  }
  if (rows.length > 1) {
    return {
      status: "ambiguous",
      partyId: null,
      partyName: null,
      basis: "vpa",
      candidates: rows.map((row) => ({ id: row.party_id, name: row.name, kind: row.kind })),
      detail: "Several people have this UPI ID saved.",
    };
  }
  return NO_MATCH;
}

async function matchByPhone(businessId: string, phone: string): Promise<MatchResult> {
  const key = phoneKey(phone);
  if (!key) return NO_MATCH;
  const rows = await all<{ id: string; name: string; kind: "customer" | "supplier"; phone: string | null }>(
    `SELECT id, name, kind, phone FROM parties
     WHERE business_id = ? AND is_archived = 0 AND phone IS NOT NULL`,
    [businessId],
  );
  const hits = rows.filter((row) => phoneKey(row.phone ?? "") === key);
  if (hits.length === 1) {
    return {
      status: "matched",
      partyId: hits[0].id,
      partyName: hits[0].name,
      basis: "phone",
      candidates: [{ id: hits[0].id, name: hits[0].name, kind: hits[0].kind }],
      detail: null,
    };
  }
  if (hits.length > 1) {
    return {
      status: "ambiguous",
      partyId: null,
      partyName: null,
      basis: "phone",
      candidates: hits.map((row) => ({ id: row.id, name: row.name, kind: row.kind })),
      detail: "Several people have this number saved.",
    };
  }
  return NO_MATCH;
}

async function matchByName(businessId: string, name: string): Promise<MatchResult> {
  const resolution = await resolveParty(businessId, name);
  if (resolution.status === "resolved") {
    return {
      status: "matched",
      partyId: resolution.party.id,
      partyName: resolution.party.name,
      basis: resolution.basis === "exact" ? "name" : resolution.basis === "alias" ? "alias" : "name",
      candidates: [
        { id: resolution.party.id, name: resolution.party.name, kind: resolution.party.kind },
      ],
      detail: null,
    };
  }
  if (resolution.status === "ambiguous") {
    return {
      status: "ambiguous",
      partyId: null,
      partyName: null,
      basis: "name",
      candidates: resolution.candidates.map((candidate) => ({
        id: candidate.id,
        name: candidate.name,
        kind: candidate.kind,
      })),
      detail: "More than one person matches this name.",
    };
  }
  return NO_MATCH;
}

async function resolveMatch(
  businessId: string,
  sourceType: AcquisitionSourceType,
  reading: AdapterReading,
): Promise<MatchResult> {
  const fields = reading.fields;
  const vpa = textField(fields, "vpa");
  const phone = textField(fields, "phone");
  const name = textField(fields, "payeeName") ?? textField(fields, "contactName");

  if (reading.match?.kind === "vpa" || (sourceType === "upi_qr" || sourceType === "upi_link")) {
    if (vpa) {
      const byVpa = await matchByVpa(businessId, vpa);
      if (byVpa.status !== "none") return byVpa;
    }
  }
  if (reading.match?.kind === "phone" || sourceType === "contacts") {
    if (phone) return matchByPhone(businessId, phone);
  }
  if (name) return matchByName(businessId, name);
  return NO_MATCH;
}

/* -------------------------------------------------------------------------- */
/* Saving a payee, once the person confirms                                   */
/* -------------------------------------------------------------------------- */

/**
 * A UPI ID the business already saved is compared with what this reading says.
 * A different name for the same ID, or a different ID for the same name, is a
 * conflict to show, not a correction to apply.
 */
async function profileConflict(
  businessId: string,
  fields: AcquisitionFields,
): Promise<{ conflict: boolean; note: string | null }> {
  const vpa = textField(fields, "vpa");
  if (!vpa) return { conflict: false, note: null };
  const payeeName = textField(fields, "payeeName") ?? "";
  const saved = await listPaymentProfiles(businessId, 100);
  const verdict = detectProfileConflict(
    { vpa, payeeName },
    saved.map((profile) => ({ vpa: profile.vpa, payeeName: profile.payee_name })),
  );

  if (verdict === "payee_name_changed") {
    await markPaymentProfileConflict(businessId, vpa);
    return {
      conflict: true,
      note: "The payee name on this QR is different from the name saved for the same UPI ID.",
    };
  }
  if (verdict === "payee_vpa_changed") {
    const sameName = saved.find(
      (profile) => profile.payee_name.trim().toLowerCase() === payeeName.trim().toLowerCase(),
    );
    if (sameName) await markPaymentProfileConflict(businessId, sameName.vpa);
    return {
      conflict: true,
      note: "A different UPI ID was saved earlier for this payee name.",
    };
  }
  return { conflict: false, note: null };
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

function outcomeFromExisting(row: ItemRow): AcquisitionOutcome {
  let fields: AcquisitionFields = {};
  let reasons: ReviewReason[] = [];
  try {
    fields = JSON.parse(row.payload) as AcquisitionFields;
  } catch {
    fields = {};
  }
  try {
    const parsed = JSON.parse(row.review_reasons) as ReviewReason[];
    reasons = Array.isArray(parsed) ? parsed : [];
  } catch {
    reasons = [];
  }
  return {
    itemId: row.id,
    sourceType: row.source_type,
    sourceId: row.source_ref,
    retrievedAt: row.retrieved_at,
    evidenceRef: row.evidence_ref,
    evidence: row.evidence_text ?? "",
    fields,
    confidence: Number(row.confidence ?? 0),
    consent: row.consent,
    duplicate: { status: "repeat", ofId: row.id },
    match: {
      status: row.match_status,
      partyId: row.match_party_id,
      partyName: null,
      basis: null,
      candidates: [],
      detail: row.match_detail,
    },
    review: { status: row.review_status === "ready" ? "ready" : "needs_review", reasons },
  };
}

export async function acquire(request: AcquireRequest): Promise<AcquireResult> {
  const { businessId, sourceType, reading } = request;

  // Consent is checked here, not in the screen. A denied or revoked permission
  // cannot be bypassed by calling the action directly.
  if (request.consent !== "granted") return { ok: false, reason: "permission_denied" };

  const descriptor = sourceDescriptor(sourceType);
  if (!descriptor?.implemented) return { ok: false, reason: "unsupported_source" };

  await recordAttempt(businessId, sourceType);

  const fingerprint = await sha256Hex([sourceType, ...reading.identity].join("|"));
  const existing = await findItemByFingerprint(businessId, fingerprint);
  if (existing) {
    await touchItem(businessId, existing.id);
    await recordSuccess({ businessId, sourceType, discovered: 0 });
    return { ok: true, outcome: outcomeFromExisting(existing) };
  }

  const match = await resolveMatch(businessId, sourceType, reading);
  const reasons = new Set<ReviewReason>(reading.reasons);

  if (sourceType === "upi_qr" || sourceType === "upi_link") {
    // A QR or a link is a request. It is never a settlement, whatever the
    // screenshot or the payment app said.
    reasons.add("payment_unverified");
    reasons.add("request_only");
    const amount = minorField(reading.fields, "amountMinor");
    if (amount === null) reasons.add("amount_missing");
    if (match.status === "none") reasons.add("payee_unknown");
    if (match.status === "ambiguous") reasons.add("payee_ambiguous");
    const conflict = await profileConflict(businessId, reading.fields);
    if (conflict.conflict) reasons.add("payee_conflict");
  }

  if (sourceType === "contacts") {
    // A phone contact is a person, not a customer. Adding them is a decision.
    reasons.add("contact_not_customer");
    if (match.status === "ambiguous") reasons.add("payee_ambiguous");
  }

  if (Object.keys(reading.fields).length === 0) reasons.add("low_confidence");

  const latest = await findLatestBySourceRef({
    businessId,
    sourceType,
    sourceRef: reading.sourceId,
  });
  const changed = latest !== null && latest.fingerprint !== fingerprint;
  const duplicate = changed
    ? { status: "changed" as const, ofId: latest.id }
    : { status: "new" as const, ofId: null };
  if (changed) reasons.add("changed_source");

  const confidence = Math.max(
    0,
    Math.min(
      0.95,
      Object.values(reading.fields).reduce(
        (best, field) => Math.max(best, field?.confidence ?? 0),
        0,
      ),
    ),
  );

  const reviewStatus = reasons.size > 0 ? "needs_review" : "ready";

  const stored = await insertItem({
    businessId,
    actor: request.actor,
    sourceType,
    sourceRef: reading.sourceId,
    fingerprint,
    evidenceRef: reading.evidenceRef,
    evidenceText: reading.evidence,
    fields: reading.fields,
    confidence,
    consent: request.consent,
    duplicate,
    match,
    reviewStatus,
    reasons: [...reasons],
  });

  await recordSuccess({
    businessId,
    sourceType,
    discovered: duplicate.status === "new" || duplicate.status === "changed" ? 1 : 0,
  });

  return {
    ok: true,
    outcome: {
      itemId: stored.id,
      sourceType,
      sourceId: stored.source_ref,
      retrievedAt: stored.retrieved_at,
      evidenceRef: stored.evidence_ref,
      evidence: stored.evidence_text ?? reading.evidence,
      fields: reading.fields,
      confidence,
      consent: request.consent,
      duplicate,
      match,
      review: { status: reviewStatus, reasons: [...reasons] },
    },
  };
}
