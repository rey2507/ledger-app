/**
 * Where acquisition state lives.
 *
 * Three tables, three purposes:
 *
 *   acquisition_sources  permission and health. Which source, allowed until
 *                        when, when it last worked, and why it last failed.
 *   acquisition_items    evidence about something a source revealed. Never a
 *                        transaction; a person still has to confirm a draft.
 *   payment_profiles     payees the person confirmed from a QR or link, for
 *                        matching next time.
 *
 * Every query is scoped by the session's business id. An id from another tenant
 * behaves exactly like a missing one, and the database triggers refuse a party
 * link that belongs to a different business.
 */
import "server-only";

import { all, newId, nowIso, one, run } from "../db";
import { insertAudit } from "../db/events";
import type {
  AcquisitionFields,
  AcquisitionSourceType,
  ConsentStatus,
  DuplicateStatus,
  MatchResult,
  ReviewReason,
} from "./types";

export interface SourceStateRow {
  id: string;
  source_type: AcquisitionSourceType;
  status: "connected" | "disconnected";
  permission: ConsentStatus;
  scope_label: string | null;
  connected_at: string | null;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  items_discovered: number;
  created_at: string;
}

export async function listSourceStates(businessId: string): Promise<SourceStateRow[]> {
  const rows = await all<SourceStateRow>(
    `SELECT id, source_type, status, permission, scope_label, connected_at,
            last_attempt_at, last_success_at, last_error, items_discovered, created_at
     FROM acquisition_sources
     WHERE business_id = ?
     ORDER BY created_at`,
    [businessId],
  );
  return rows.map((row) => ({ ...row, items_discovered: Number(row.items_discovered ?? 0) }));
}

export async function getSourceState(
  businessId: string,
  sourceType: AcquisitionSourceType,
): Promise<SourceStateRow | null> {
  return one<SourceStateRow>(
    `SELECT id, source_type, status, permission, scope_label, connected_at,
            last_attempt_at, last_success_at, last_error, items_discovered, created_at
     FROM acquisition_sources
     WHERE business_id = ? AND source_type = ?`,
    [businessId, sourceType],
  );
}

/** Records the person's decision to let a source be read, and its scope. */
export async function connectSource(input: {
  businessId: string;
  actor: string;
  sourceType: AcquisitionSourceType;
  permission: ConsentStatus;
  scopeLabel: string | null;
}): Promise<void> {
  const now = nowIso();
  await run(
    `INSERT INTO acquisition_sources
       (id, business_id, source_type, status, permission, scope_label,
        connected_at, last_attempt_at, last_success_at, last_error, items_discovered,
        created_at, created_by)
     VALUES (?, ?, ?, 'connected', ?, ?, ?, NULL, NULL, NULL, 0, ?, ?)
     ON CONFLICT (business_id, source_type) DO UPDATE SET
       status = 'connected',
       permission = excluded.permission,
       scope_label = excluded.scope_label,
       connected_at = excluded.connected_at,
       last_error = NULL`,
    [
      newId(),
      input.businessId,
      input.sourceType,
      input.permission,
      input.scopeLabel,
      input.permission === "granted" ? now : null,
      now,
      input.actor,
    ],
  );
  void insertAudit(
    input.businessId,
    "acquisition_source",
    input.sourceType,
    "connected",
    input.actor,
    `Allowed ${input.sourceType} acquisition (${input.permission})`,
    { permission: input.permission, scope: input.scopeLabel },
  );
}

/**
 * Revokes a source.
 *
 * Items that have not become ledger entries are deleted, because a revocation
 * is also a deletion request. Items that were already imported stay: they are
 * the evidence behind a confirmed entry and deleting them would break the audit
 * trail. Their consent is marked revoked either way.
 */
export async function disconnectSource(input: {
  businessId: string;
  actor: string;
  sourceType: AcquisitionSourceType;
  purge: boolean;
}): Promise<{ removed: number }> {
  const now = nowIso();
  let removed = 0;

  if (input.purge) {
    const pending = await all<{ id: string }>(
      `SELECT id FROM acquisition_items
       WHERE business_id = ? AND source_type = ? AND review_status <> 'imported'`,
      [input.businessId, input.sourceType],
    );
    removed = pending.length;
    await run(
      `DELETE FROM acquisition_items
       WHERE business_id = ? AND source_type = ? AND review_status <> 'imported'`,
      [input.businessId, input.sourceType],
    );
  }

  await run(
    `UPDATE acquisition_items SET consent = 'revoked', updated_at = ?
     WHERE business_id = ? AND source_type = ?`,
    [now, input.businessId, input.sourceType],
  );

  await run(
    `UPDATE acquisition_sources
     SET status = 'disconnected', permission = 'revoked', connected_at = NULL
     WHERE business_id = ? AND source_type = ?`,
    [input.businessId, input.sourceType],
  );

  void insertAudit(
    input.businessId,
    "acquisition_source",
    input.sourceType,
    "disconnected",
    input.actor,
    `Revoked ${input.sourceType} acquisition`,
    { purgedItems: removed },
  );

  return { removed };
}

export async function recordAttempt(
  businessId: string,
  sourceType: AcquisitionSourceType,
): Promise<void> {
  await run(
    `UPDATE acquisition_sources SET last_attempt_at = ?
     WHERE business_id = ? AND source_type = ?`,
    [nowIso(), businessId, sourceType],
  );
}

export async function recordSuccess(input: {
  businessId: string;
  sourceType: AcquisitionSourceType;
  discovered: number;
}): Promise<void> {
  const now = nowIso();
  await run(
    `UPDATE acquisition_sources
     SET last_attempt_at = ?, last_success_at = ?,
         items_discovered = items_discovered + ?, last_error = NULL
     WHERE business_id = ? AND source_type = ?`,
    [now, now, Math.max(0, input.discovered), input.businessId, input.sourceType],
  );
}

export async function recordError(input: {
  businessId: string;
  sourceType: AcquisitionSourceType;
  error: string;
}): Promise<void> {
  await run(
    `UPDATE acquisition_sources
     SET last_attempt_at = ?, last_error = ?
     WHERE business_id = ? AND source_type = ?`,
    [nowIso(), input.error.slice(0, 200), input.businessId, input.sourceType],
  );
}

/* -------------------------------------------------------------------------- */
/* Items                                                                      */
/* -------------------------------------------------------------------------- */

export interface ItemRow {
  id: string;
  source_type: AcquisitionSourceType;
  source_ref: string;
  fingerprint: string;
  evidence_ref: string | null;
  evidence_text: string | null;
  retrieved_at: string;
  payload: string;
  confidence: number;
  consent: ConsentStatus;
  duplicate_status: DuplicateStatus;
  duplicate_of: string | null;
  match_status: MatchResult["status"];
  match_party_id: string | null;
  match_detail: string | null;
  review_status: "needs_review" | "ready" | "dismissed" | "imported";
  review_reasons: string;
  created_at: string;
  updated_at: string;
}

export interface ReviewItem extends ItemRow {
  party_name: string | null;
  fields: AcquisitionFields;
  reasons: ReviewReason[];
}

const ITEM_COLUMNS = `id, source_type, source_ref, fingerprint, evidence_ref, evidence_text,
  retrieved_at, payload, confidence, consent, duplicate_status, duplicate_of,
  match_status, match_party_id, match_detail, review_status, review_reasons,
  created_at, updated_at`;

const ALIASED_ITEM_COLUMNS = `i.id, i.source_type, i.source_ref, i.fingerprint, i.evidence_ref,
  i.evidence_text, i.retrieved_at, i.payload, i.confidence, i.consent, i.duplicate_status,
  i.duplicate_of, i.match_status, i.match_party_id, i.match_detail, i.review_status,
  i.review_reasons, i.created_at, i.updated_at`;

function toReviewItem(row: ItemRow & { party_name?: string | null }): ReviewItem {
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
  return { ...row, fields, reasons, party_name: row.party_name ?? null };
}

export async function findItemByFingerprint(
  businessId: string,
  fingerprint: string,
): Promise<ItemRow | null> {
  return one<ItemRow>(
    `SELECT ${ITEM_COLUMNS} FROM acquisition_items WHERE business_id = ? AND fingerprint = ?`,
    [businessId, fingerprint],
  );
}

/** The latest item from the same external thing, for change detection. */
export async function findLatestBySourceRef(input: {
  businessId: string;
  sourceType: AcquisitionSourceType;
  sourceRef: string;
}): Promise<ItemRow | null> {
  return one<ItemRow>(
    `SELECT ${ITEM_COLUMNS} FROM acquisition_items
     WHERE business_id = ? AND source_type = ? AND source_ref = ?
     ORDER BY retrieved_at DESC LIMIT 1`,
    [input.businessId, input.sourceType, input.sourceRef],
  );
}

export interface NewItem {
  businessId: string;
  actor: string;
  sourceType: AcquisitionSourceType;
  sourceRef: string;
  fingerprint: string;
  evidenceRef: string | null;
  evidenceText: string;
  fields: AcquisitionFields;
  confidence: number;
  consent: ConsentStatus;
  duplicate: { status: DuplicateStatus; ofId: string | null };
  match: MatchResult;
  reviewStatus: "needs_review" | "ready";
  reasons: ReviewReason[];
}

export async function insertItem(input: NewItem): Promise<ItemRow> {
  const now = nowIso();
  const id = newId();
  try {
    await run(
      `INSERT INTO acquisition_items
         (id, business_id, source_type, source_ref, fingerprint, evidence_ref, evidence_text,
          retrieved_at, payload, confidence, consent, duplicate_status, duplicate_of,
          match_status, match_party_id, match_detail, review_status, review_reasons,
          created_at, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.businessId,
        input.sourceType,
        input.sourceRef.slice(0, 240),
        input.fingerprint,
        input.evidenceRef?.slice(0, 300) ?? null,
        input.evidenceText.slice(0, 4000),
        now,
        JSON.stringify(input.fields),
        input.confidence,
        input.consent,
        input.duplicate.status,
        input.duplicate.ofId,
        input.match.status,
        input.match.partyId,
        input.match.detail,
        input.reviewStatus,
        JSON.stringify(input.reasons),
        now,
        input.actor,
        now,
      ],
    );
  } catch {
    // Two readings of the same fact can race. The unique fingerprint decides;
    // the loser reads the winner rather than creating a second copy.
    const existing = await findItemByFingerprint(input.businessId, input.fingerprint);
    if (!existing) throw new Error("could not record the acquired item");
    return existing;
  }

  const stored = await one<ItemRow>(
    `SELECT ${ITEM_COLUMNS} FROM acquisition_items WHERE id = ? AND business_id = ?`,
    [id, input.businessId],
  );
  if (!stored) throw new Error("could not read back the acquired item");
  return stored;
}

export async function touchItem(businessId: string, itemId: string): Promise<void> {
  await run(`UPDATE acquisition_items SET retrieved_at = ?, updated_at = ? WHERE id = ? AND business_id = ?`, [
    nowIso(),
    nowIso(),
    itemId,
    businessId,
  ]);
}

/**
 * One item, by id, for this business only.
 *
 * The review queue used to hand Add a flattened sentence. This read is what
 * lets Add carry the item's own fields, evidence and source instead.
 */
export async function getReviewItem(
  businessId: string,
  itemId: string,
): Promise<ReviewItem | null> {
  const row = await one<ItemRow & { party_name: string | null }>(
    `SELECT ${ALIASED_ITEM_COLUMNS}, p.name AS party_name
     FROM acquisition_items i
     LEFT JOIN parties p ON p.id = i.match_party_id AND p.business_id = i.business_id
     WHERE i.id = ? AND i.business_id = ?`,
    [itemId, businessId],
  );
  return row ? toReviewItem(row) : null;
}

export async function listReviewItems(businessId: string, limit = 25): Promise<ReviewItem[]> {  const rows = await all<ItemRow & { party_name: string | null }>(
    `SELECT ${ALIASED_ITEM_COLUMNS}, p.name AS party_name
     FROM acquisition_items i
     LEFT JOIN parties p ON p.id = i.match_party_id AND p.business_id = i.business_id
     WHERE i.business_id = ? AND i.review_status = 'needs_review'
     ORDER BY i.retrieved_at DESC
     LIMIT ?`,
    [businessId, Math.max(1, Math.min(limit, 100))],
  );
  return rows.map(toReviewItem);
}

export async function listItemsBySource(
  businessId: string,
  sourceType: AcquisitionSourceType,
  limit = 20,
): Promise<ReviewItem[]> {
  const rows = await all<ItemRow & { party_name: string | null }>(
    `SELECT ${ALIASED_ITEM_COLUMNS}, p.name AS party_name
     FROM acquisition_items i
     LEFT JOIN parties p ON p.id = i.match_party_id AND p.business_id = i.business_id
     WHERE i.business_id = ? AND i.source_type = ? AND i.review_status <> 'dismissed'
     ORDER BY i.retrieved_at DESC
     LIMIT ?`,
    [businessId, sourceType, Math.max(1, Math.min(limit, 100))],
  );
  return rows.map(toReviewItem);
}

export async function reviewCounts(businessId: string): Promise<Record<string, number>> {
  const rows = await all<{ source_type: string; n: number }>(
    `SELECT source_type, COUNT(*) AS n FROM acquisition_items
     WHERE business_id = ? AND review_status = 'needs_review'
     GROUP BY source_type`,
    [businessId],
  );
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.source_type] = Number(row.n);
  return counts;
}

export interface PipelineActivity {
  documents: { count: number; lastAt: string | null };
  statements: { count: number; lastAt: string | null };
  sms: { count: number; lastAt: string | null };
}

/**
 * What the pipelines that already existed have discovered.
 *
 * Documents, statements and bank SMS were built before the acquisition
 * registry, and their evidence lives in their own tables. Counting it here
 * means the Connected Sources screen tells the truth instead of showing zero
 * for a source that has been used many times.
 */
export async function pipelineActivity(businessId: string): Promise<PipelineActivity> {
  const row = await one<{
    documents: number;
    documents_at: string | null;
    statements: number;
    statements_at: string | null;
    sms: number;
    sms_at: string | null;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM intake_documents WHERE business_id = ?) AS documents,
       (SELECT MAX(created_at) FROM intake_documents WHERE business_id = ?) AS documents_at,
       (SELECT COUNT(*) FROM statement_imports WHERE business_id = ?) AS statements,
       (SELECT MAX(created_at) FROM statement_imports WHERE business_id = ?) AS statements_at,
       (SELECT COUNT(*) FROM sms_events WHERE business_id = ?) AS sms,
       (SELECT MAX(created_at) FROM sms_events WHERE business_id = ?) AS sms_at`,
    [businessId, businessId, businessId, businessId, businessId, businessId],
  );
  return {
    documents: { count: Number(row?.documents ?? 0), lastAt: row?.documents_at ?? null },
    statements: { count: Number(row?.statements ?? 0), lastAt: row?.statements_at ?? null },
    sms: { count: Number(row?.sms ?? 0), lastAt: row?.sms_at ?? null },
  };
}

export async function setItemReviewStatus(input: {
  businessId: string;
  itemId: string;
  status: "needs_review" | "ready" | "dismissed" | "imported";
}): Promise<boolean> {
  const result = await run(
    `UPDATE acquisition_items SET review_status = ?, updated_at = ?
     WHERE id = ? AND business_id = ?`,
    [input.status, nowIso(), input.itemId, input.businessId],
  );
  return Number(result.changes ?? 0) > 0;
}

export async function deleteItem(businessId: string, itemId: string): Promise<boolean> {
  const result = await run(`DELETE FROM acquisition_items WHERE id = ? AND business_id = ?`, [
    itemId,
    businessId,
  ]);
  return Number(result.changes ?? 0) > 0;
}

/* -------------------------------------------------------------------------- */
/* Reusable payment profiles                                                  */
/* -------------------------------------------------------------------------- */

export interface PaymentProfileRow {
  id: string;
  party_id: string | null;
  party_name: string | null;
  vpa: string;
  payee_name: string;
  label: string | null;
  status: "active" | "conflict";
  times_used: number;
  first_seen_at: string;
  last_seen_at: string;
}

export async function listPaymentProfiles(
  businessId: string,
  limit = 25,
): Promise<PaymentProfileRow[]> {
  const rows = await all<PaymentProfileRow>(
    `SELECT pp.id, pp.party_id, p.name AS party_name, pp.vpa, pp.payee_name, pp.label,
            pp.status, pp.times_used, pp.first_seen_at, pp.last_seen_at
     FROM payment_profiles pp
     LEFT JOIN parties p ON p.id = pp.party_id AND p.business_id = pp.business_id
     WHERE pp.business_id = ?
     ORDER BY pp.last_seen_at DESC
     LIMIT ?`,
    [businessId, Math.max(1, Math.min(limit, 100))],
  );
  return rows.map((row) => ({ ...row, times_used: Number(row.times_used ?? 0) }));
}

export async function getPaymentProfile(
  businessId: string,
  vpa: string,
): Promise<PaymentProfileRow | null> {
  return one<PaymentProfileRow>(
    `SELECT pp.id, pp.party_id, p.name AS party_name, pp.vpa, pp.payee_name, pp.label,
            pp.status, pp.times_used, pp.first_seen_at, pp.last_seen_at
     FROM payment_profiles pp
     LEFT JOIN parties p ON p.id = pp.party_id AND p.business_id = pp.business_id
     WHERE pp.business_id = ? AND pp.vpa = ?`,
    [businessId, vpa.toLowerCase()],
  );
}

/** Saves a payee the person confirmed. Re-saving the same VPA updates it once. */
export async function upsertPaymentProfile(input: {
  businessId: string;
  actor: string;
  vpa: string;
  payeeName: string;
  label: string | null;
  partyId: string | null;
  conflict: boolean;
}): Promise<{ ok: true; id: string } | { ok: false; reason: "duplicate" }> {
  const existing = await getPaymentProfile(input.businessId, input.vpa);
  const now = nowIso();

  if (existing) {
    if (input.partyId && existing.party_id && existing.party_id !== input.partyId) {
      return { ok: false, reason: "duplicate" };
    }
    await run(
      `UPDATE payment_profiles
       SET payee_name = ?, label = COALESCE(?, label), party_id = COALESCE(?, party_id),
           status = ?, last_seen_at = ?, times_used = times_used + 1
       WHERE id = ? AND business_id = ?`,
      [
        input.payeeName.slice(0, 120),
        input.label,
        input.partyId,
        input.conflict ? "conflict" : "active",
        now,
        existing.id,
        input.businessId,
      ],
    );
    void insertAudit(
      input.businessId,
      "payment_profile",
      existing.id,
      "updated",
      input.actor,
      `Reused payee ${input.payeeName} (${input.vpa})`,
      { vpa: input.vpa, conflict: input.conflict },
    );
    return { ok: true, id: existing.id };
  }

  const id = newId();
  await run(
    `INSERT INTO payment_profiles
       (id, business_id, party_id, vpa, payee_name, label, status, times_used,
        first_seen_at, last_seen_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    [
      id,
      input.businessId,
      input.partyId,
      input.vpa.toLowerCase(),
      input.payeeName.slice(0, 120),
      input.label,
      input.conflict ? "conflict" : "active",
      now,
      now,
      input.actor,
    ],
  );
  void insertAudit(
    input.businessId,
    "payment_profile",
    id,
    "created",
    input.actor,
    `Saved payee ${input.payeeName} (${input.vpa})`,
    { vpa: input.vpa, partyId: input.partyId },
  );
  return { ok: true, id };
}

export async function markPaymentProfileConflict(
  businessId: string,
  vpa: string,
): Promise<void> {
  await run(
    `UPDATE payment_profiles SET status = 'conflict'
     WHERE business_id = ? AND vpa = ? AND status <> 'conflict'`,
    [businessId, vpa.toLowerCase()],
  );
}

export async function deletePaymentProfile(
  businessId: string,
  profileId: string,
  actor: string,
): Promise<boolean> {
  const existing = await one<{ id: string; vpa: string }>(
    `SELECT id, vpa FROM payment_profiles WHERE id = ? AND business_id = ?`,
    [profileId, businessId],
  );
  if (!existing) return false;
  await run(`DELETE FROM payment_profiles WHERE id = ? AND business_id = ?`, [
    profileId,
    businessId,
  ]);
  void insertAudit(
    businessId,
    "payment_profile",
    profileId,
    "deleted",
    actor,
    `Deleted saved payee ${existing.vpa}`,
    { vpa: existing.vpa },
  );
  return true;
}
