/**
 * The UPI workflow service.
 *
 * Everything a merchant can do without a payment provider lives here:
 *
 *   - store their own UPI ID (no gateway credentials involved)
 *   - ask a customer for money with a link and a QR built from that UPI ID
 *   - import a bank statement they exported themselves
 *   - normalise UPI lines, suggest a match, and post the resulting payment
 *     through the existing ledger engine, including partial allocation
 *
 * A recorded payment is never called verified on the strength of the customer's
 * word. `verified` in this module always means: an imported statement line is
 * attached as authoritative evidence by `recordReconciledEvidence`.
 */

import "server-only";

import { all, newId, nowIso, one, run, transaction } from "../db";
import { insertAudit } from "../db/events";
import { createTransaction } from "../ledger";
import { minorToInput } from "../money";
import { allocatePayment, listOpenItems, type OpenItem } from "../queries/outstanding";
import { recordReconciledEvidence } from "../verification";
import { findSmsTransactionForStatement, markSmsEventReconciled } from "../sms/reconcile";
import {
  claimSmsEvent,
  findLinkedSmsTransaction,
  findPendingSmsForStatementLine,
  linkPendingSmsEvent,
  releaseSmsEventClaim,
} from "../sms/dedup";
import { DEFAULT_TIMEZONE, businessDate } from "../timezone";
import { suggestMatches } from "./matching";
import {
  detectFormat,
  findHeaderRow,
  lineFingerprint,
  mapColumns,
  normaliseStatementRow,
  readStatementRows,
  sha256Hex,
  type NormalisedStatementLine,
  type StatementFormat,
} from "./statements";
import {
  clampRequestDays,
  expiryFrom,
  normaliseVpa,
  shareToken,
} from "./upi";
import {
  effectiveRequestStatus,
  PAYMENT_REQUEST_STATUSES,
  type MatchCandidate,
  type PaymentRequestRow,
  type PaymentRequestStatus,
  type RequestPaymentRow,
  type StatementImportRow,
  type StatementLineRow,
  type UpiProfile,
} from "./types";

export type Failure = { ok: false; reason: string };
export type Success<T> = { ok: true } & T;
export type Result<T> = Success<T> | Failure;

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_LINES_PER_IMPORT = 5000;

/* -------------------------------------------------------------------------- */
/* Merchant UPI profiles                                                      */
/* -------------------------------------------------------------------------- */

export async function listUpiProfiles(businessId: string): Promise<UpiProfile[]> {
  return all<UpiProfile>(
    `SELECT id, label, upi_id, payee_name, merchant_code, account_id, is_default, is_active,
            created_at, updated_at
     FROM upi_profiles
     WHERE business_id = ? AND is_active = 1
     ORDER BY is_default DESC, created_at ASC`,
    [businessId],
  );
}

export async function getDefaultUpiProfile(businessId: string): Promise<UpiProfile | null> {
  return one<UpiProfile>(
    `SELECT id, label, upi_id, payee_name, merchant_code, account_id, is_default, is_active,
            created_at, updated_at
     FROM upi_profiles
     WHERE business_id = ? AND is_active = 1
     ORDER BY is_default DESC, created_at ASC LIMIT 1`,
    [businessId],
  );
}

/* -------------------------------------------------------------------------- */
/* Tracking scope and discovery consent                                       */
/* -------------------------------------------------------------------------- */

export interface UpiTrackingSettings {
  default_only: number;
  discovery_consent_at: string | null;
  updated_at: string | null;
}

const DEFAULT_TRACKING: UpiTrackingSettings = {
  default_only: 0,
  discovery_consent_at: null,
  updated_at: null,
};

/** A display preference for new workspaces: follow every saved ID. */
export async function getUpiTrackingSettings(businessId: string): Promise<UpiTrackingSettings> {
  const row = await one<UpiTrackingSettings>(
    `SELECT default_only, discovery_consent_at, updated_at
     FROM upi_tracking_settings WHERE business_id = ?`,
    [businessId],
  );
  return row ?? DEFAULT_TRACKING;
}

/**
 * Turns "track only my default UPI ID" on or off.
 *
 * Enabling it does not delete or deactivate anything: the other IDs stay on
 * record as references and can be made default at any time. The setting is
 * enforced where requests are created, not merely shown.
 */
export async function setTrackOnlyDefault(input: {
  businessId: string;
  actor: string;
  defaultOnly: boolean;
}): Promise<Result<{ defaultOnly: boolean }>> {
  const at = nowIso();
  await run(
    `INSERT INTO upi_tracking_settings (business_id, default_only, updated_at, updated_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (business_id) DO UPDATE SET
       default_only = excluded.default_only,
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
    [input.businessId, input.defaultOnly ? 1 : 0, at, input.actor],
  );
  await insertAudit(
    input.businessId,
    "upi_tracking",
    input.businessId,
    input.defaultOnly ? "default_only_enabled" : "default_only_disabled",
    input.actor,
    input.defaultOnly
      ? "Only the default UPI ID is tracked"
      : "Every saved UPI ID is tracked",
    { defaultOnly: input.defaultOnly },
  );
  return { ok: true, defaultOnly: input.defaultOnly };
}

/**
 * Records or withdraws permission to read the merchant's own imported statements.
 *
 * Timestamped rather than a boolean so the audit trail can answer "when was this
 * allowed?" and so withdrawing consent is visible as a later fact.
 */
export async function setDiscoveryConsent(input: {
  businessId: string;
  actor: string;
  consent: boolean;
}): Promise<Result<{ consent: boolean }>> {
  const at = nowIso();
  await run(
    `INSERT INTO upi_tracking_settings (business_id, default_only, discovery_consent_at, updated_at, updated_by)
     VALUES (?, 0, ?, ?, ?)
     ON CONFLICT (business_id) DO UPDATE SET
       discovery_consent_at = excluded.discovery_consent_at,
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
    [input.businessId, input.consent ? at : null, at, input.actor],
  );
  await insertAudit(
    input.businessId,
    "upi_discovery",
    input.businessId,
    input.consent ? "consent_granted" : "consent_withdrawn",
    input.actor,
    input.consent
      ? "Allowed UPI discovery from imported statements"
      : "Withdrew UPI discovery consent",
    { consent: input.consent },
  );
  return { ok: true, consent: input.consent };
}

export interface UpiDiscoveryCandidate {
  upiId: string;
  seenIn: number;
  lastSeen: string | null;
  /** The only sources that may produce a candidate. */
  source: "statement";
}

export interface UpiDiscoveryResult {
  consented: boolean;
  candidates: UpiDiscoveryCandidate[];
  /** How many statement lines were considered, so the screen can say so. */
  scannedLines: number;
}

/**
 * Suggests UPI IDs already present in the merchant's own imported statements.
 *
 * Nothing is read until consent exists. The result is labelled as observed, not
 * as owned: a statement line names the counterparty, so the merchant decides
 * which of these is actually theirs.
 */
export async function discoverUpiCandidates(businessId: string): Promise<UpiDiscoveryResult> {
  const settings = await getUpiTrackingSettings(businessId);
  if (!settings.discovery_consent_at) {
    return { consented: false, candidates: [], scannedLines: 0 };
  }

  const rows = await all<{ upi_id: string; seen_in: number; last_seen: string | null }>(
    `SELECT counterparty_vpa AS upi_id, COUNT(*) AS seen_in, MAX(value_date) AS last_seen
     FROM statement_lines
     WHERE business_id = ? AND counterparty_vpa IS NOT NULL AND counterparty_vpa <> ''
     GROUP BY counterparty_vpa
     ORDER BY seen_in DESC, last_seen DESC
     LIMIT 40`,
    [businessId],
  );
  const scannedLines = rows.reduce((sum, row) => sum + Number(row.seen_in), 0);

  const saved = new Set(
    (
      await all<{ upi_id: string }>(
        `SELECT upi_id FROM upi_profiles WHERE business_id = ?`,
        [businessId],
      )
    ).map((row) => row.upi_id),
  );

  const candidates: UpiDiscoveryCandidate[] = [];
  for (const row of rows) {
    const checked = normaliseVpa(row.upi_id);
    if (!checked.ok || saved.has(checked.vpa)) continue;
    candidates.push({
      upiId: checked.vpa,
      seenIn: Number(row.seen_in),
      lastSeen: row.last_seen,
      source: "statement",
    });
  }

  return { consented: true, candidates: candidates.slice(0, 12), scannedLines };
}

export async function createUpiProfile(input: {
  businessId: string;
  actor: string;
  label: string;
  upiId: string;
  payeeName: string;
  merchantCode?: string;
  accountId?: string;
  makeDefault?: boolean;
}): Promise<Result<{ id: string; upiId: string }>> {
  const checked = normaliseVpa(input.upiId);
  if (!checked.ok) {
    return { ok: false, reason: checked.reason === "empty" ? "upiIdRequired" : "upiIdInvalid" };
  }
  const payeeName = input.payeeName.trim();
  if (!payeeName) return { ok: false, reason: "payeeRequired" };
  if (payeeName.length > 80) return { ok: false, reason: "payeeTooLong" };

  const label = input.label.trim() || "Primary UPI";
  if (label.length > 60) return { ok: false, reason: "labelTooLong" };

  const merchantCode = input.merchantCode?.trim() ?? "";
  if (merchantCode && !/^[A-Za-z0-9]{3,8}$/.test(merchantCode)) {
    return { ok: false, reason: "merchantCodeInvalid" };
  }

  let accountId: string | null = null;
  if (input.accountId) {
    const account = await one<{ id: string }>(
      `SELECT id FROM financial_accounts
       WHERE id = ? AND business_id = ? AND is_archived = 0`,
      [input.accountId, input.businessId],
    );
    if (!account) return { ok: false, reason: "accountRequired" };
    accountId = account.id;
  }

  const duplicate = await one<{ id: string }>(
    `SELECT id FROM upi_profiles WHERE business_id = ? AND upi_id = ?`,
    [input.businessId, checked.vpa],
  );
  if (duplicate) return { ok: false, reason: "duplicateUpiId" };

  const existing = Number(
    (
      await one<{ n: number }>(
        `SELECT COUNT(*) AS n FROM upi_profiles WHERE business_id = ? AND is_active = 1`,
        [input.businessId],
      )
    )?.n ?? 0,
  );
  const makeDefault = input.makeDefault === true || existing === 0;
  const id = newId();
  const at = nowIso();

  await transaction(() => {
    if (makeDefault) {
      run(`UPDATE upi_profiles SET is_default = 0, updated_at = ? WHERE business_id = ?`, [
        at,
        input.businessId,
      ]);
    }
    run(
      `INSERT INTO upi_profiles
         (id, business_id, label, upi_id, payee_name, merchant_code, account_id,
          is_default, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        id,
        input.businessId,
        label,
        checked.vpa,
        payeeName,
        merchantCode || null,
        accountId,
        makeDefault ? 1 : 0,
        at,
        at,
      ],
    );
    void insertAudit(
      input.businessId,
      "upi_profile",
      id,
      "created",
      input.actor,
      "Added a merchant UPI ID",
      { upiId: checked.vpa, label, accountId, makeDefault },
    );
  });

  return { ok: true, id, upiId: checked.vpa };
}

export async function setDefaultUpiProfile(input: {
  businessId: string;
  actor: string;
  id: string;
}): Promise<Result<{ id: string }>> {
  const profile = await one<{ id: string; upi_id: string }>(
    `SELECT id, upi_id FROM upi_profiles
     WHERE id = ? AND business_id = ? AND is_active = 1`,
    [input.id, input.businessId],
  );
  if (!profile) return { ok: false, reason: "notFound" };

  const at = nowIso();
  await transaction(() => {
    run(`UPDATE upi_profiles SET is_default = 0, updated_at = ? WHERE business_id = ?`, [
      at,
      input.businessId,
    ]);
    run(`UPDATE upi_profiles SET is_default = 1, updated_at = ? WHERE id = ? AND business_id = ?`, [
      at,
      input.id,
      input.businessId,
    ]);
    void insertAudit(
      input.businessId,
      "upi_profile",
      input.id,
      "default_changed",
      input.actor,
      "Changed the default receiving UPI ID",
      { upiId: profile.upi_id },
    );
  });
  return { ok: true, id: profile.id };
}

/* -------------------------------------------------------------------------- */
/* Customer UPI handles (match hints only)                                    */
/* -------------------------------------------------------------------------- */

export interface PartyUpiRow {
  id: string;
  party_id: string;
  party_name: string;
  upi_id: string;
  label: string | null;
}

export async function listPartyUpiIds(businessId: string, limit = 20): Promise<PartyUpiRow[]> {
  return all<PartyUpiRow>(
    `SELECT h.id, h.party_id, p.name AS party_name, h.upi_id, h.label
     FROM party_upi_ids h
     JOIN parties p ON p.id = h.party_id
     WHERE h.business_id = ?
     ORDER BY h.created_at DESC LIMIT ?`,
    [businessId, limit],
  );
}

export async function addPartyUpiId(input: {
  businessId: string;
  actor: string;
  partyId: string;
  upiId: string;
  label?: string;
}): Promise<Result<{ id: string }>> {
  const checked = normaliseVpa(input.upiId);
  if (!checked.ok) {
    return { ok: false, reason: checked.reason === "empty" ? "upiIdRequired" : "upiIdInvalid" };
  }
  const party = await one<{ id: string; kind: string }>(
    `SELECT id, kind FROM parties WHERE id = ? AND business_id = ? AND is_archived = 0`,
    [input.partyId, input.businessId],
  );
  if (!party) return { ok: false, reason: "partyRequired" };

  const existing = await one<{ id: string; party_id: string }>(
    `SELECT id, party_id FROM party_upi_ids WHERE business_id = ? AND upi_id = ?`,
    [input.businessId, checked.vpa],
  );
  if (existing) {
    return existing.party_id === input.partyId
      ? { ok: true, id: existing.id }
      : { ok: false, reason: "duplicateUpiId" };
  }

  const id = newId();
  await transaction(() => {
    run(
      `INSERT INTO party_upi_ids (id, business_id, party_id, upi_id, label, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, input.businessId, input.partyId, checked.vpa, input.label?.trim() || null, nowIso(), input.actor],
    );
    void insertAudit(
      input.businessId,
      "party",
      input.partyId,
      "upi_id_added",
      input.actor,
      "Saved a customer UPI ID for matching",
      { upiId: checked.vpa },
    );
  });
  return { ok: true, id };
}

/* -------------------------------------------------------------------------- */
/* Payment requests                                                           */
/* -------------------------------------------------------------------------- */

const REQUEST_SELECT = `
  SELECT r.id, r.ref, r.share_token, r.status, r.amount_minor, r.description, r.note,
         r.issued_on, r.expires_at, r.created_at, r.paid_at, r.cancelled_at,
         r.party_id, p.name AS party_name, p.kind AS party_kind,
         r.invoice_transaction_id, t.ref AS invoice_ref,
         r.upi_profile_id, u.upi_id, u.payee_name, u.label AS profile_label,
         COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
                   WHERE x.request_id = r.id AND x.reversed_at IS NULL), 0) AS settled_minor,
         COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
                   JOIN transactions tx ON tx.id = x.transaction_id
                   WHERE x.request_id = r.id AND x.reversed_at IS NULL
                     AND tx.verification_authority = 'authoritative'
                     AND tx.verification_status = 'matched'), 0) AS verified_minor,
         (SELECT COUNT(*) FROM payment_request_payments x
          WHERE x.request_id = r.id AND x.reversed_at IS NULL) AS payment_count
  FROM payment_requests r
  JOIN upi_profiles u ON u.id = r.upi_profile_id
  LEFT JOIN parties p ON p.id = r.party_id
  LEFT JOIN transactions t ON t.id = r.invoice_transaction_id
`;

export async function listPaymentRequests(
  businessId: string,
  options: { limit?: number; status?: PaymentRequestStatus | "all" } = {},
): Promise<PaymentRequestRow[]> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 200);
  const status = options.status ?? "all";
  if (status !== "all") {
    return all<PaymentRequestRow>(
      `${REQUEST_SELECT} WHERE r.business_id = ? AND r.status = ?
       ORDER BY r.created_at DESC LIMIT ?`,
      [businessId, status, limit],
    );
  }
  return all<PaymentRequestRow>(
    `${REQUEST_SELECT} WHERE r.business_id = ? ORDER BY r.created_at DESC LIMIT ?`,
    [businessId, limit],
  );
}

export async function getPaymentRequest(
  businessId: string,
  id: string,
): Promise<PaymentRequestRow | null> {
  return one<PaymentRequestRow>(
    `${REQUEST_SELECT} WHERE r.business_id = ? AND r.id = ? LIMIT 1`,
    [businessId, id],
  );
}

export async function requestPayments(
  businessId: string,
  requestId: string,
): Promise<RequestPaymentRow[]> {
  return all<RequestPaymentRow>(
    `SELECT x.id, x.transaction_id, t.ref AS transaction_ref, x.amount_minor, x.created_at,
            x.created_by, x.reversed_at, x.statement_line_id,
            t.verification_status, t.verification_authority, t.method, t.reference_no
     FROM payment_request_payments x
     JOIN transactions t ON t.id = x.transaction_id
     WHERE x.business_id = ? AND x.request_id = ?
     ORDER BY x.created_at ASC`,
    [businessId, requestId],
  );
}

export interface PublicPaymentRequest {
  ref: string;
  description: string;
  note: string | null;
  amount_minor: number;
  settled_minor: number;
  status: PaymentRequestStatus;
  expires_at: string;
  upi_id: string;
  payee_name: string;
  business_name: string;
}

/**
 * The only unauthenticated read in the UPI feature.
 *
 * It is keyed by a 24-byte random token, never an id, and returns exactly what
 * a payer needs: who is asking, how much, what for, and the payee's own UPI ID.
 * It does not reveal the customer's name, the ledger, or any other request.
 */
export async function publicPaymentRequest(token: string): Promise<PublicPaymentRequest | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const row = await one<{
    ref: string;
    description: string;
    note: string | null;
    amount_minor: number;
    settled_minor: number;
    status: PaymentRequestStatus;
    expires_at: string;
    upi_id: string;
    payee_name: string;
    business_name: string;
  }>(
    `SELECT r.ref, r.description, r.note, r.amount_minor, r.status, r.expires_at,
            u.upi_id, u.payee_name, b.name AS business_name,
            COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
                      WHERE x.request_id = r.id AND x.reversed_at IS NULL), 0) AS settled_minor
     FROM payment_requests r
     JOIN upi_profiles u ON u.id = r.upi_profile_id
     JOIN business b ON b.id = r.business_id
     WHERE r.share_token = ? LIMIT 1`,
    [token],
  );
  if (!row) return null;
  return {
    ...row,
    amount_minor: Number(row.amount_minor),
    settled_minor: Number(row.settled_minor),
    status: effectiveRequestStatus({
      status: row.status,
      expires_at: row.expires_at,
      settled_minor: Number(row.settled_minor),
    }),
  };
}

async function nextRequestRef(businessId: string, period: string): Promise<string> {
  const row = await one<{ value: number }>(
    `INSERT INTO counters (business_id, scope, period, value) VALUES (?, 'payment_request', ?, 1)
     ON CONFLICT (business_id, scope, period) DO UPDATE SET value = value + 1
     RETURNING value`,
    [businessId, period],
  );
  return `PR-${period}-${String(Number(row?.value ?? 1)).padStart(4, "0")}`;
}

export async function createPaymentRequest(input: {
  businessId: string;
  actor: string;
  upiProfileId: string;
  partyId?: string;
  invoiceId?: string;
  amountMinor: number;
  description: string;
  note?: string;
  days: number;
  timeZone?: string;
}): Promise<Result<{ id: string; ref: string; token: string; expiresAt: string }>> {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    return { ok: false, reason: "amountNotPositive" };
  }
  const description = input.description.trim();
  if (!description) return { ok: false, reason: "descriptionRequired" };
  if (description.length > 120) return { ok: false, reason: "descriptionTooLong" };
  const note = input.note?.trim() ?? "";
  if (note.length > 500) return { ok: false, reason: "notesTooLong" };

  const profile = await one<{ id: string; is_default: number }>(
    `SELECT id, is_default FROM upi_profiles
     WHERE id = ? AND business_id = ? AND is_active = 1`,
    [input.upiProfileId, input.businessId],
  );
  if (!profile) return { ok: false, reason: "profileRequired" };

  // "Track only my default UPI ID" is enforced here, not just displayed: a
  // request cannot be issued against an ID the person asked us not to track.
  const tracking = await getUpiTrackingSettings(input.businessId);
  if (Number(tracking.default_only) === 1 && Number(profile.is_default) !== 1) {
    return { ok: false, reason: "profileNotTracked" };
  }

  let partyId = input.partyId?.trim() || null;
  if (partyId) {
    const party = await one<{ id: string; kind: string }>(
      `SELECT id, kind FROM parties
       WHERE id = ? AND business_id = ? AND is_archived = 0`,
      [partyId, input.businessId],
    );
    if (!party || party.kind !== "customer") return { ok: false, reason: "partyRequired" };
    partyId = party.id;
  }

  let invoiceId: string | null = null;
  if (input.invoiceId) {
    const invoice = await one<{
      id: string;
      ref: string;
      type: string;
      status: string;
      party_id: string | null;
    }>(
      `SELECT id, ref, type, status, party_id FROM transactions
       WHERE id = ? AND business_id = ?`,
      [input.invoiceId, input.businessId],
    );
    if (!invoice || invoice.type !== "credit_sale" || invoice.status !== "posted") {
      return { ok: false, reason: "invoiceRequired" };
    }
    if (partyId && invoice.party_id && invoice.party_id !== partyId) {
      return { ok: false, reason: "invoicePartyMismatch" };
    }
    partyId = partyId ?? invoice.party_id;
    invoiceId = invoice.id;
  }

  const now = new Date();
  const issuedOn = businessDate(now, input.timeZone ?? DEFAULT_TIMEZONE);
  const expiresAt = expiryFrom(now, clampRequestDays(input.days));
  const ref = await nextRequestRef(input.businessId, issuedOn.slice(0, 4));
  const token = shareToken();
  const id = newId();
  const at = nowIso();

  await transaction(() => {
    run(
      `INSERT INTO payment_requests
         (id, business_id, ref, share_token, upi_profile_id, party_id, invoice_transaction_id,
          amount_minor, description, note, status, issued_on, expires_at, created_at,
          created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting', ?, ?, ?, ?, ?)`,
      [
        id,
        input.businessId,
        ref,
        token,
        input.upiProfileId,
        partyId,
        invoiceId,
        input.amountMinor,
        description,
        note || null,
        issuedOn,
        expiresAt,
        at,
        input.actor,
        at,
      ],
    );
    void insertAudit(
      input.businessId,
      "payment_request",
      id,
      "created",
      input.actor,
      `Created payment request ${ref}`,
      { ref, amountMinor: input.amountMinor, partyId, invoiceId, expiresAt },
    );
  });

  return { ok: true, id, ref, token, expiresAt };
}

export async function cancelPaymentRequest(input: {
  businessId: string;
  actor: string;
  id: string;
}): Promise<Result<{ id: string }>> {
  const request = await one<{ id: string; ref: string; status: string; settled_minor: number }>(
    `SELECT r.id, r.ref, r.status,
            COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
                      WHERE x.request_id = r.id AND x.reversed_at IS NULL), 0) AS settled_minor
     FROM payment_requests r WHERE r.id = ? AND r.business_id = ?`,
    [input.id, input.businessId],
  );
  if (!request) return { ok: false, reason: "notFound" };
  if (request.status === "paid") return { ok: false, reason: "requestPaid" };
  if (request.status === "cancelled") return { ok: true, id: request.id };

  const at = nowIso();
  await transaction(() => {
    run(
      `UPDATE payment_requests SET status = 'cancelled', cancelled_at = ?, updated_at = ?
       WHERE id = ? AND business_id = ? AND status <> 'paid'`,
      [at, at, input.id, input.businessId],
    );
    void insertAudit(
      input.businessId,
      "payment_request",
      input.id,
      "cancelled",
      input.actor,
      `Cancelled payment request ${request.ref}`,
      { ref: request.ref, settledMinor: Number(request.settled_minor) },
    );
  });
  return { ok: true, id: request.id };
}

/** Marks requests past their expiry. A derived fact, not a financial change. */
export async function expirePaymentRequests(businessId: string): Promise<number> {
  const now = nowIso();
  const rows = await all<{ id: string; ref: string }>(
    `SELECT id, ref FROM payment_requests
     WHERE business_id = ? AND status = 'awaiting' AND expires_at <= ?`,
    [businessId, now],
  );
  if (rows.length === 0) return 0;

  await transaction(() => {
    for (const row of rows) {
      run(
        `UPDATE payment_requests SET status = 'expired', updated_at = ?
         WHERE id = ? AND business_id = ? AND status = 'awaiting'`,
        [now, row.id, businessId],
      );
      void insertAudit(
        businessId,
        "payment_request",
        row.id,
        "expired",
        "system:expiry",
        `Payment request ${row.ref} passed its expiry`,
        { ref: row.ref, expiresAt: now },
      );
    }
  });
  return rows.length;
}

async function refreshRequestStatus(
  businessId: string,
  requestId: string,
  actor: string,
): Promise<PaymentRequestStatus | null> {
  const row = await one<{ status: string; amount_minor: number; ref: string; settled: number }>(
    `SELECT r.status, r.amount_minor, r.ref,
            COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
                      WHERE x.request_id = r.id AND x.reversed_at IS NULL), 0) AS settled
     FROM payment_requests r WHERE r.id = ? AND r.business_id = ?`,
    [requestId, businessId],
  );
  if (!row) return null;

  const settled = Number(row.settled);
  const amount = Number(row.amount_minor);
  const next: PaymentRequestStatus =
    settled >= amount ? "paid" : settled > 0 ? "partially_paid" : (row.status as PaymentRequestStatus);
  if (next === row.status) return next;

  const at = nowIso();
  await transaction(() => {
    run(
      `UPDATE payment_requests
       SET status = ?, paid_at = CASE WHEN ? = 'paid' THEN COALESCE(paid_at, ?) ELSE paid_at END,
           updated_at = ?
       WHERE id = ? AND business_id = ?`,
      [next, next, at, at, requestId, businessId],
    );
    void insertAudit(
      businessId,
      "payment_request",
      requestId,
      "status_changed",
      actor,
      `Payment request ${row.ref} is now ${next}`,
      { from: row.status, to: next, settledMinor: settled, amountMinor: amount },
    );
  });
  return next;
}

async function rememberPartyUpi(input: {
  businessId: string;
  actor: string;
  partyId: string;
  upiId: string | null;
}): Promise<void> {
  if (!input.upiId) return;
  await addPartyUpiId({
    businessId: input.businessId,
    actor: input.actor,
    partyId: input.partyId,
    upiId: input.upiId,
  });
}

/**
 * Records a payment the merchant knows about but has no statement for yet.
 *
 * This deliberately produces `unverified` evidence: the request turns into
 * "recorded, not yet confirmed" and stays that way until an imported line is
 * reconciled against the same payment.
 */
export async function recordManualRequestPayment(input: {
  businessId: string;
  actor: string;
  requestId: string;
  partyId?: string;
  accountId?: string;
  amountMinor: number;
  date?: string;
  note?: string;
  /** The UPI reference the merchant can see; makes a later import easier to match. */
  reference?: string;
  timeZone?: string;
}): Promise<Result<{ transactionId: string; transactionRef: string; status: PaymentRequestStatus }>> {
  const request = await getPaymentRequest(input.businessId, input.requestId);
  if (!request) return { ok: false, reason: "notFound" };
  if (request.status === "cancelled") return { ok: false, reason: "requestCancelled" };
  if (request.status === "paid") return { ok: false, reason: "requestPaid" };

  const outstanding = Number(request.amount_minor) - Number(request.settled_minor);
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    return { ok: false, reason: "amountNotPositive" };
  }
  if (input.amountMinor > outstanding) return { ok: false, reason: "amountExceedsRequest" };

  const partyId = input.partyId?.trim() || request.party_id;
  if (!partyId) return { ok: false, reason: "partyRequired" };
  const party = await one<{ id: string; name: string; kind: string }>(
    `SELECT id, name, kind FROM parties WHERE id = ? AND business_id = ? AND is_archived = 0`,
    [partyId, input.businessId],
  );
  if (!party || party.kind !== "customer") return { ok: false, reason: "partyRequired" };

  const profile = await one<{ account_id: string | null }>(
    `SELECT account_id FROM upi_profiles WHERE id = ? AND business_id = ?`,
    [request.upi_profile_id, input.businessId],
  );

  let accountId = input.accountId?.trim() || profile?.account_id || null;
  if (accountId) {
    const account = await one<{ id: string }>(
      `SELECT id FROM financial_accounts WHERE id = ? AND business_id = ? AND is_archived = 0`,
      [accountId, input.businessId],
    );
    if (!account) return { ok: false, reason: "accountRequired" };
  } else {
    const account = await one<{ id: string }>(
      `SELECT id FROM financial_accounts
       WHERE business_id = ? AND is_archived = 0
       ORDER BY CASE kind WHEN 'upi' THEN 0 WHEN 'bank' THEN 1 WHEN 'cash' THEN 2 ELSE 3 END,
                sort_order, name
       LIMIT 1`,
      [input.businessId],
    );
    if (!account) return { ok: false, reason: "accountRequired" };
    accountId = account.id;
  }

  const date = /^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "")
    ? input.date!
    : businessDate(new Date(), input.timeZone ?? DEFAULT_TIMEZONE);

  const created = await createTransaction(
    {
      type: "money_in",
      amount: minorToInput(input.amountMinor),
      date,
      time: "12:00",
      description: `Payment for ${request.ref}`,
      notes: input.note?.trim() || "",
      partyId: party.id,
      categoryId: "",
      accountId,
      counterAccountId: "",
      method: "upi",
      referenceNo: input.reference?.trim().slice(0, 80) || request.ref,
      dueDate: "",
      verificationStatus: "unverified",
      verificationSource: "manual_entry",
      evidenceRef: "",
    },
    { businessId: input.businessId, actor: input.actor, timeZone: input.timeZone },
  );
  if (!created.ok) return { ok: false, reason: "generic" };

  const at = nowIso();
  await transaction(() => {
    run(
      `INSERT INTO payment_request_payments
         (id, business_id, request_id, transaction_id, statement_line_id, amount_minor,
          created_at, created_by)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
      [
        newId(),
        input.businessId,
        request.id,
        created.id,
        input.amountMinor,
        at,
        input.actor,
      ],
    );
    void insertAudit(
      input.businessId,
      "payment_request",
      request.id,
      "payment_recorded",
      input.actor,
      `Recorded ${minorToInput(input.amountMinor)} against ${request.ref}`,
      {
        ref: request.ref,
        transactionId: created.id,
        transactionRef: created.ref,
        amountMinor: input.amountMinor,
        evidence: "unverified",
      },
    );
  });

  const status =
    (await refreshRequestStatus(input.businessId, request.id, input.actor)) ??
    (request.status as PaymentRequestStatus);
  return { ok: true, transactionId: created.id, transactionRef: created.ref, status };
}

async function linkRequestPayment(input: {
  businessId: string;
  actor: string;
  requestId: string;
  transactionId: string;
  statementLineId: string | null;
  amountMinor: number;
}): Promise<Result<{ amountMinor: number }>> {
  const request = await one<{ id: string; ref: string; amount_minor: number; settled: number }>(
    `SELECT r.id, r.ref, r.amount_minor,
            COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
                      WHERE x.request_id = r.id AND x.reversed_at IS NULL), 0) AS settled
     FROM payment_requests r
     WHERE r.id = ? AND r.business_id = ? AND r.status <> 'cancelled'`,
    [input.requestId, input.businessId],
  );
  if (!request) return { ok: false, reason: "notFound" };
  const remaining = Number(request.amount_minor) - Number(request.settled);
  if (remaining <= 0) return { ok: false, reason: "requestPaid" };
  const amount = Math.min(input.amountMinor, remaining);
  if (amount <= 0) return { ok: false, reason: "amountNotPositive" };

  const at = nowIso();
  await transaction(() => {
    run(
      `INSERT INTO payment_request_payments
         (id, business_id, request_id, transaction_id, statement_line_id, amount_minor,
          created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId(),
        input.businessId,
        request.id,
        input.transactionId,
        input.statementLineId,
        amount,
        at,
        input.actor,
      ],
    );
    void insertAudit(
      input.businessId,
      "payment_request",
      request.id,
      "payment_linked",
      input.actor,
      `Linked ${minorToInput(amount)} to ${request.ref}`,
      {
        ref: request.ref,
        transactionId: input.transactionId,
        statementLineId: input.statementLineId,
        amountMinor: amount,
      },
    );
  });
  await refreshRequestStatus(input.businessId, request.id, input.actor);
  return { ok: true, amountMinor: amount };
}

/* -------------------------------------------------------------------------- */
/* Statement imports                                                          */
/* -------------------------------------------------------------------------- */

async function existingLineHashes(businessId: string, hashes: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let index = 0; index < hashes.length; index += 200) {
    const chunk = hashes.slice(index, index + 200);
    const placeholders = chunk.map(() => "?").join(",");
    const rows =
      chunk.length === 0
        ? []
        : await all<{ line_hash: string }>(
            `SELECT line_hash FROM statement_lines
             WHERE business_id = ? AND line_hash IN (${placeholders})`,
            [businessId, ...chunk],
          );
    for (const row of rows) found.add(row.line_hash);
  }
  return found;
}

export async function importStatement(input: {
  businessId: string;
  actor: string;
  accountId: string;
  filename: string;
  bytes: Uint8Array;
}): Promise<
  Result<{
    importId: string;
    format: StatementFormat;
    rowCount: number;
    imported: number;
    duplicates: number;
    skipped: number;
    periodFrom: string | null;
    periodTo: string | null;
  }>
> {
  if (input.bytes.length === 0) return { ok: false, reason: "fileRequired" };
  if (input.bytes.length > MAX_FILE_BYTES) return { ok: false, reason: "fileTooLarge" };

  const account = await one<{ id: string }>(
    `SELECT id FROM financial_accounts
     WHERE id = ? AND business_id = ? AND is_archived = 0`,
    [input.accountId, input.businessId],
  );
  if (!account) return { ok: false, reason: "accountRequired" };

  const format = detectFormat(input.filename, input.bytes);
  let rows: string[][];
  try {
    rows = await readStatementRows(format, input.bytes);
  } catch {
    return { ok: false, reason: "fileUnreadable" };
  }
  if (rows.length === 0) return { ok: false, reason: "noStatementRows" };

  const headerIndex = findHeaderRow(rows);
  if (headerIndex < 0) return { ok: false, reason: "headerNotFound" };
  const map = mapColumns(rows[headerIndex]);
  if (!map) return { ok: false, reason: "headerNotFound" };

  const contentHash = await sha256Hex(input.bytes);
  const previous = await one<{ id: string }>(
    `SELECT id FROM statement_imports
     WHERE business_id = ? AND account_id = ? AND content_sha256 = ?`,
    [input.businessId, input.accountId, contentHash],
  );
  if (previous) return { ok: false, reason: "fileAlreadyImported" };

  const occurrences = new Map<string, number>();
  const candidates: { line: NormalisedStatementLine; hash: string; lineNo: number }[] = [];
  let skipped = 0;

  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || row.every((cell) => !String(cell ?? "").trim())) continue;
    if (candidates.length + skipped >= MAX_LINES_PER_IMPORT) break;

    const normalised = normaliseStatementRow(row, map);
    if (!normalised.ok) {
      skipped += 1;
      continue;
    }

    const base = lineFingerprint(normalised.line, 0);
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    const fingerprint = lineFingerprint(normalised.line, occurrence);
    const hash = await sha256Hex(`v1|${input.accountId}|${fingerprint}`);
    candidates.push({ line: normalised.line, hash, lineNo: index + 1 });
  }

  if (candidates.length === 0) return { ok: false, reason: "noStatementRows" };

  const known = await existingLineHashes(
    input.businessId,
    candidates.map((candidate) => candidate.hash),
  );

  const importId = newId();
  const at = nowIso();
  const dates = candidates.map((candidate) => candidate.line.valueDate).sort();
  const periodFrom = dates[0] ?? null;
  const periodTo = dates[dates.length - 1] ?? null;
  const insertable = candidates.filter((candidate) => !known.has(candidate.hash));
  const duplicates = candidates.length - insertable.length;

  try {
    await transaction(() => {
      run(
        `INSERT INTO statement_imports
           (id, business_id, account_id, filename, format, content_sha256, row_count,
            imported_count, duplicate_count, skipped_count, period_from, period_to,
            created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          importId,
          input.businessId,
          input.accountId,
          input.filename.slice(0, 200) || "statement",
          format,
          contentHash,
          candidates.length + skipped,
          insertable.length,
          duplicates,
          skipped,
          periodFrom,
          periodTo,
          at,
          input.actor,
        ],
      );

      for (const candidate of insertable) {
        run(
          `INSERT INTO statement_lines
             (id, business_id, statement_id, line_no, value_date, narration, amount_minor,
              direction, method, counterparty_name, counterparty_vpa, upi_reference,
              bank_reference, balance_minor, line_hash, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmatched', ?)`,
          [
            newId(),
            input.businessId,
            importId,
            candidate.lineNo,
            candidate.line.valueDate,
            candidate.line.narration,
            candidate.line.amountMinor,
            candidate.line.direction,
            candidate.line.method,
            candidate.line.counterpartyName,
            candidate.line.counterpartyVpa,
            candidate.line.upiReference,
            candidate.line.bankReference,
            candidate.line.balanceMinor,
            candidate.hash,
            at,
          ],
        );
      }

      void insertAudit(
        input.businessId,
        "statement_import",
        importId,
        "imported",
        input.actor,
        `Imported ${insertable.length} statement lines from ${input.filename}`,
        {
          filename: input.filename,
          format,
          imported: insertable.length,
          duplicates,
          skipped,
          periodFrom,
          periodTo,
        },
      );
    });
  } catch {
    // The unique import hash is the backstop when two uploads race.
    return { ok: false, reason: "fileAlreadyImported" };
  }

  return {
    ok: true,
    importId,
    format,
    rowCount: candidates.length + skipped,
    imported: insertable.length,
    duplicates,
    skipped,
    periodFrom,
    periodTo,
  };
}

export async function listStatementImports(
  businessId: string,
  limit = 8,
): Promise<StatementImportRow[]> {
  return all<StatementImportRow>(
    `SELECT s.id, s.account_id, a.name AS account_name, s.filename, s.format,
            s.row_count, s.imported_count, s.duplicate_count, s.skipped_count,
            s.period_from, s.period_to, s.created_at, s.created_by
     FROM statement_imports s
     JOIN financial_accounts a ON a.id = s.account_id
     WHERE s.business_id = ?
     ORDER BY s.created_at DESC LIMIT ?`,
    [businessId, limit],
  );
}

export type StatementLineWithSuggestions = StatementLineRow & {
  suggestions: MatchCandidate[];
};

export async function listStatementLines(
  businessId: string,
  options: {
    status?: "unmatched" | "matched" | "ignored" | "all";
    limit?: number;
    today: string;
    withSuggestions?: boolean;
  },
): Promise<StatementLineWithSuggestions[]> {
  const status = options.status ?? "unmatched";
  const limit = Math.min(Math.max(options.limit ?? 40, 1), 200);
  const clause = status === "all" ? "" : "AND l.status = ?";
  const params: (string | number)[] = [businessId];
  if (status !== "all") params.push(status);
  params.push(limit);

  const lines = await all<StatementLineRow>(
    `SELECT l.id, l.statement_id, l.line_no, l.value_date, l.narration, l.amount_minor,
            l.direction, l.method, l.counterparty_name, l.counterparty_vpa, l.upi_reference,
            l.bank_reference, l.status, l.matched_transaction_id, l.matched_party_id,
            l.matched_request_id, l.match_confidence, l.match_reason, l.created_at,
            s.filename, a.name AS account_name
     FROM statement_lines l
     JOIN statement_imports s ON s.id = l.statement_id
     JOIN financial_accounts a ON a.id = s.account_id
     WHERE l.business_id = ? ${clause}
     ORDER BY l.value_date DESC, l.line_no ASC LIMIT ?`,
    params,
  );

  if (!options.withSuggestions || lines.length === 0) {
    return lines.map((line) => ({ ...line, suggestions: [] }));
  }
  const suggestions = await suggestMatches(businessId, lines, options.today);
  return lines.map((line) => ({ ...line, suggestions: suggestions.get(line.id) ?? [] }));
}

export async function listUnverifiedPayments(
  businessId: string,
  limit = 40,
): Promise<{ id: string; ref: string; type: string; amount_minor: number; business_date: string; party_name: string | null }[]> {
  return all(
    `SELECT t.id, t.ref, t.type, t.amount_minor, t.business_date, p.name AS party_name
     FROM transactions t
     LEFT JOIN parties p ON p.id = t.party_id
     WHERE t.business_id = ? AND t.status = 'posted'
       AND t.type IN ('money_in','money_out')
       AND t.verification_authority <> 'authoritative'
     ORDER BY t.business_date DESC LIMIT ?`,
    [businessId, limit],
  );
}

export async function openBills(
  businessId: string,
  kind: "customer" | "supplier",
  today: string,
): Promise<OpenItem[]> {
  return (await listOpenItems(businessId, kind, today)).filter((bill) => !bill.settled);
}

/* -------------------------------------------------------------------------- */
/* Recording an imported line                                                 */
/* -------------------------------------------------------------------------- */

interface StatementContext {
  account_id: string;
  filename: string;
}

async function statementOf(
  businessId: string,
  statementId: string,
): Promise<StatementContext | null> {
  return one<StatementContext>(
    `SELECT s.account_id, s.filename FROM statement_imports s
     WHERE s.id = ? AND s.business_id = ?`,
    [statementId, businessId],
  );
}

function paymentMethodOf(method: string): "upi" | "card" | "cheque" | "bank_transfer" {
  if (method === "upi") return "upi";
  if (method === "card") return "card";
  if (method === "cheque") return "cheque";
  return "bank_transfer";
}

async function applyAllocation(input: {
  businessId: string;
  actor: string;
  transactionId: string;
  invoiceId: string;
  amountMinor: number;
}): Promise<string | null> {
  if (input.amountMinor <= 0) return null;
  const allocated = await allocatePayment({
    businessId: input.businessId,
    paymentTransactionId: input.transactionId,
    invoiceTransactionId: input.invoiceId,
    amountMinor: input.amountMinor,
    actor: input.actor,
    note: "Matched from an imported bank statement",
  });
  return allocated.ok ? null : allocated.reason;
}

async function markLineMatched(input: {
  businessId: string;
  actor: string;
  lineId: string;
  transactionId: string;
  partyId: string;
  requestId: string | null;
  confidence: string;
  reason: string;
}): Promise<void> {
  const at = nowIso();
  await run(
    `UPDATE statement_lines
     SET status = 'matched', matched_transaction_id = ?, matched_party_id = ?,
         matched_request_id = ?, match_confidence = ?, match_reason = ?,
         matched_at = ?, matched_by = ?
     WHERE id = ? AND business_id = ? AND status = 'unmatched'`,
    [
      input.transactionId,
      input.partyId,
      input.requestId,
      input.confidence,
      input.reason,
      at,
      input.actor,
      input.lineId,
      input.businessId,
    ],
  );
}

/**
 * Posts a payment for an imported line and reconciles it in one go.
 *
 * The posting goes through `createTransaction`, so every posting rule (party
 * direction, account, reference, double entry, audit) is the same one a manual
 * entry uses. The line is then attached as authoritative evidence, which is the
 * only way an entry becomes `matched`.
 */
export async function recordStatementLine(input: {
  businessId: string;
  actor: string;
  lineId: string;
  partyId: string;
  requestId?: string;
  invoiceId?: string;
  allocateMinor?: number;
  learnUpiId?: boolean;
  timeZone?: string;
}): Promise<
  Result<{ transactionId: string; transactionRef: string; warnings: string[] }>
> {
  const line = await one<StatementLineRow>(
    `SELECT * FROM statement_lines WHERE id = ? AND business_id = ?`,
    [input.lineId, input.businessId],
  );
  if (!line) return { ok: false, reason: "notFound" };
  if (line.status !== "unmatched") return { ok: false, reason: "lineAlreadyMatched" };

  const kind = line.direction === "credit" ? "customer" : "supplier";
  const party = await one<{ id: string; name: string; kind: string }>(
    `SELECT id, name, kind FROM parties
     WHERE id = ? AND business_id = ? AND is_archived = 0`,
    [input.partyId, input.businessId],
  );
  if (!party) return { ok: false, reason: "partyRequired" };
  if (party.kind !== kind) return { ok: false, reason: "partyKindMismatch" };

  const statement = await statementOf(input.businessId, line.statement_id);
  if (!statement) return { ok: false, reason: "notFound" };

  let requestId: string | null = null;
  if (input.requestId) {
    const request = await one<{ id: string; amount_minor: number; settled: number; status: string }>(
      `SELECT r.id, r.amount_minor, r.status,
              COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
                        WHERE x.request_id = r.id AND x.reversed_at IS NULL), 0) AS settled
       FROM payment_requests r WHERE r.id = ? AND r.business_id = ?`,
      [input.requestId, input.businessId],
    );
    if (!request) return { ok: false, reason: "notFound" };
    if (request.status === "cancelled") return { ok: false, reason: "requestCancelled" };
    if (Number(request.amount_minor) - Number(request.settled) <= 0) {
      return { ok: false, reason: "requestPaid" };
    }
    requestId = request.id;
  }

  let invoiceId: string | null = null;
  let allocateMinor = 0;
  if (input.invoiceId) {
    const invoice = await one<{
      id: string;
      type: string;
      status: string;
      party_id: string | null;
      amount_minor: number;
      allocated: number;
    }>(
      `SELECT t.id, t.type, t.status, t.party_id, t.amount_minor,
              COALESCE((SELECT SUM(pa.amount_minor) FROM payment_allocations pa
                        WHERE pa.invoice_transaction_id = t.id AND pa.reversed_at IS NULL), 0) AS allocated
       FROM transactions t WHERE t.id = ? AND t.business_id = ?`,
      [input.invoiceId, input.businessId],
    );
    if (!invoice) return { ok: false, reason: "notFound" };
    const expectedType = kind === "customer" ? "credit_sale" : "credit_purchase";
    if (invoice.type !== expectedType || invoice.status !== "posted") {
      return { ok: false, reason: "invoiceRequired" };
    }
    if (invoice.party_id !== party.id) return { ok: false, reason: "invoicePartyMismatch" };
    const remaining = Number(invoice.amount_minor) - Number(invoice.allocated);
    if (remaining <= 0) return { ok: false, reason: "invoiceSettled" };
    allocateMinor = Math.min(
      input.allocateMinor && input.allocateMinor > 0 ? input.allocateMinor : line.amount_minor,
      line.amount_minor,
      remaining,
    );
    invoiceId = invoice.id;
  }

  // If this payment was already detected by the Android SMS companion, the
  // statement must confirm that entry rather than post a second one. The SMS
  // entry keeps its number and gains authoritative statement evidence.
  let seenBySms = await findSmsTransactionForStatement({
    businessId: input.businessId,
    amountMinor: line.amount_minor,
    direction: line.direction,
    reference: line.upi_reference || line.bank_reference,
    valueDate: line.value_date,
  });

  // A message still waiting for review is invisible to that search: it has no
  // entry yet. Find it, and claim it so its own confirmation cannot post at the
  // same moment. The statement becomes the only writer, and the message is
  // linked to the entry below so it can never post a second one.
  let pendingSmsEventId: string | null = null;
  if (!seenBySms) {
    const pending = await findPendingSmsForStatementLine({
      businessId: input.businessId,
      amountMinor: line.amount_minor,
      direction: line.direction,
      reference: line.upi_reference || line.bank_reference,
      valueDate: line.value_date,
    });
    if (pending) {
      if (await claimSmsEvent({ businessId: input.businessId, eventId: pending.eventId })) {
        // A confirmation may have finished between the search and the claim.
        const linked = await findLinkedSmsTransaction({
          businessId: input.businessId,
          eventId: pending.eventId,
        });
        if (linked) {
          await releaseSmsEventClaim({ businessId: input.businessId, eventId: pending.eventId });
          seenBySms = linked;
        } else {
          pendingSmsEventId = pending.eventId;
        }
      } else {
        // Another confirmation holds the claim. Reuse its entry if it has one;
        // otherwise refuse rather than post the same money twice.
        const linked = await findLinkedSmsTransaction({
          businessId: input.businessId,
          eventId: pending.eventId,
        });
        if (!linked) return { ok: false, reason: "smsPostingInProgress" };
        seenBySms = linked;
      }
    }
  }

  const releasePendingSms = async () => {
    if (pendingSmsEventId) {
      await releaseSmsEventClaim({ businessId: input.businessId, eventId: pendingSmsEventId });
    }
  };

  if (seenBySms) {
    const evidence = await recordReconciledEvidence({
      businessId: input.businessId,
      transactionId: seenBySms.transactionId,
      evidenceType: "bank_statement",
      statementId: line.statement_id,
      statementLineRef: line.id,
      amountMinor: line.amount_minor,
      actor: input.actor,
      note: `Imported line ${line.line_no} of ${statement.filename}; payment was first detected by bank SMS`,
    });
    if (!evidence.ok) return { ok: false, reason: `reconcile_${evidence.reason}` };

    await markLineMatched({
      businessId: input.businessId,
      actor: input.actor,
      lineId: line.id,
      transactionId: seenBySms.transactionId,
      partyId: party.id,
      requestId,
      confidence: "confirmed",
      reason: "Reused the payment already recorded from a bank SMS",
    });
    await markSmsEventReconciled({
      businessId: input.businessId,
      eventId: seenBySms.eventId,
      transactionId: seenBySms.transactionId,
      statementLineId: line.id,
      actor: input.actor,
    });

    const warnings: string[] = ["reused_sms"];
    if (requestId) {
      const linked = await linkRequestPayment({
        businessId: input.businessId,
        actor: input.actor,
        requestId,
        transactionId: seenBySms.transactionId,
        statementLineId: line.id,
        amountMinor: line.amount_minor,
      });
      if (!linked.ok) warnings.push(`request_${linked.reason}`);
    }
    if (invoiceId) {
      const failure = await applyAllocation({
        businessId: input.businessId,
        actor: input.actor,
        transactionId: seenBySms.transactionId,
        invoiceId,
        amountMinor: allocateMinor,
      });
      if (failure) warnings.push(`allocation_${failure}`);
    }
    return {
      ok: true,
      transactionId: seenBySms.transactionId,
      transactionRef: seenBySms.transactionRef,
      warnings,
    };
  }

  const description =
    line.narration.trim().slice(0, 200) ||
    `${line.direction === "credit" ? "UPI receipt" : "UPI payment"}${line.upi_reference ? ` ${line.upi_reference}` : ""}`;

  const created = await createTransaction(
    {
      type: kind === "customer" ? "money_in" : "money_out",
      amount: minorToInput(line.amount_minor),
      date: line.value_date,
      time: "12:00",
      description,
      notes: `Imported from ${statement.filename}`,
      partyId: party.id,
      categoryId: "",
      accountId: statement.account_id,
      counterAccountId: "",
      method: paymentMethodOf(line.method),
      referenceNo: line.upi_reference || line.bank_reference || "",
      dueDate: "",
      verificationStatus: "unverified",
      verificationSource: "bank_statement",
      evidenceRef: "",
    },
    { businessId: input.businessId, actor: input.actor, timeZone: input.timeZone },
  );
  if (!created.ok) {
    await releasePendingSms();
    return { ok: false, reason: "generic" };
  }

  const evidence = await recordReconciledEvidence({
    businessId: input.businessId,
    transactionId: created.id,
    evidenceType: "bank_statement",
    statementId: line.statement_id,
    statementLineRef: line.id,
    amountMinor: line.amount_minor,
    actor: input.actor,
    note: `Imported line ${line.line_no} of ${statement.filename}`,
  });
  if (!evidence.ok) {
    await releasePendingSms();
    return { ok: false, reason: `reconcile_${evidence.reason}` };
  }

  const warnings: string[] = [];
  if (requestId) {
    const linked = await linkRequestPayment({
      businessId: input.businessId,
      actor: input.actor,
      requestId,
      transactionId: created.id,
      statementLineId: line.id,
      amountMinor: line.amount_minor,
    });
    if (!linked.ok) warnings.push(`request_${linked.reason}`);
  }
  if (invoiceId) {
    const failure = await applyAllocation({
      businessId: input.businessId,
      actor: input.actor,
      transactionId: created.id,
      invoiceId,
      amountMinor: allocateMinor,
    });
    if (failure) warnings.push(`allocation_${failure}`);
  }

  await markLineMatched({
    businessId: input.businessId,
    actor: input.actor,
    lineId: line.id,
    transactionId: created.id,
    partyId: party.id,
    requestId,
    confidence: "confirmed",
    reason: "Recorded from an imported statement line",
  });

  // The message that described this payment is now linked to the entry, so a
  // later confirmation returns this entry instead of posting another one.
  if (pendingSmsEventId) {
    await linkPendingSmsEvent({
      businessId: input.businessId,
      actor: input.actor,
      eventId: pendingSmsEventId,
      transactionId: created.id,
      statementLineId: line.id,
    });
    await releasePendingSms();
  }

  if (input.learnUpiId !== false && line.counterparty_vpa) {
    await rememberPartyUpi({
      businessId: input.businessId,
      actor: input.actor,
      partyId: party.id,
      upiId: line.counterparty_vpa,
    });
  }

  await insertAudit(
    input.businessId,
    "statement_line",
    line.id,
    "recorded",
    input.actor,
    `Posted ${created.ref} from statement line ${line.line_no}`,
    {
      transactionId: created.id,
      transactionRef: created.ref,
      amountMinor: line.amount_minor,
      partyId: party.id,
      requestId,
      invoiceId,
      allocateMinor,
      warnings,
    },
  );

  return { ok: true, transactionId: created.id, transactionRef: created.ref, warnings };
}

/**
 * Attaches an imported line to a payment that already exists but was only
 * recorded by hand. This is the path from "recorded, unverified" to "verified"
 * without posting the same money twice.
 */
export async function reconcileStatementLine(input: {
  businessId: string;
  actor: string;
  lineId: string;
  transactionId: string;
  requestId?: string;
  invoiceId?: string;
  allocateMinor?: number;
  timeZone?: string;
}): Promise<Result<{ transactionRef: string; warnings: string[] }>> {
  const line = await one<StatementLineRow>(
    `SELECT * FROM statement_lines WHERE id = ? AND business_id = ?`,
    [input.lineId, input.businessId],
  );
  if (!line) return { ok: false, reason: "notFound" };
  if (line.status !== "unmatched") return { ok: false, reason: "lineAlreadyMatched" };

  const tx = await one<{
    id: string;
    ref: string;
    type: string;
    status: string;
    amount_minor: number;
    party_id: string | null;
  }>(
    `SELECT id, ref, type, status, amount_minor, party_id FROM transactions
     WHERE id = ? AND business_id = ?`,
    [input.transactionId, input.businessId],
  );
  if (!tx) return { ok: false, reason: "notFound" };
  if (tx.status !== "posted") return { ok: false, reason: "notPosted" };
  const expectedType = line.direction === "credit" ? "money_in" : "money_out";
  if (tx.type !== expectedType) return { ok: false, reason: "directionMismatch" };
  if (Number(tx.amount_minor) !== line.amount_minor) return { ok: false, reason: "amountMismatch" };
  if (!tx.party_id) return { ok: false, reason: "partyRequired" };

  const already = await one<{ id: string }>(
    `SELECT id FROM verification_evidence
     WHERE business_id = ? AND transaction_id = ? AND authority = 'authoritative' LIMIT 1`,
    [input.businessId, tx.id],
  );
  if (already) return { ok: false, reason: "transactionAlreadyVerified" };

  const evidence = await recordReconciledEvidence({
    businessId: input.businessId,
    transactionId: tx.id,
    evidenceType: "bank_statement",
    statementId: line.statement_id,
    statementLineRef: line.id,
    amountMinor: line.amount_minor,
    actor: input.actor,
    note: `Reconciled to imported line ${line.line_no}`,
  });
  if (!evidence.ok) return { ok: false, reason: `reconcile_${evidence.reason}` };

  const warnings: string[] = [];
  if (input.requestId) {
    const linked = await linkRequestPayment({
      businessId: input.businessId,
      actor: input.actor,
      requestId: input.requestId,
      transactionId: tx.id,
      statementLineId: line.id,
      amountMinor: line.amount_minor,
    });
    if (!linked.ok) warnings.push(`request_${linked.reason}`);
  }
  if (input.invoiceId) {
    const failure = await applyAllocation({
      businessId: input.businessId,
      actor: input.actor,
      transactionId: tx.id,
      invoiceId: input.invoiceId,
      amountMinor:
        input.allocateMinor && input.allocateMinor > 0
          ? Math.min(input.allocateMinor, line.amount_minor)
          : line.amount_minor,
    });
    if (failure) warnings.push(`allocation_${failure}`);
  }

  await markLineMatched({
    businessId: input.businessId,
    actor: input.actor,
    lineId: line.id,
    transactionId: tx.id,
    partyId: tx.party_id,
    requestId: input.requestId ?? null,
    confidence: "confirmed",
    reason: `Reconciled to existing entry ${tx.ref}`,
  });

  // A message waiting for review describes the same payment. Link it to this
  // entry so confirming it later cannot post a second one. No claim is needed:
  // nothing is posted here.
  const pendingSms = await findPendingSmsForStatementLine({
    businessId: input.businessId,
    amountMinor: line.amount_minor,
    direction: line.direction,
    reference: line.upi_reference || line.bank_reference,
    valueDate: line.value_date,
  });
  if (pendingSms) {
    await linkPendingSmsEvent({
      businessId: input.businessId,
      actor: input.actor,
      eventId: pendingSms.eventId,
      transactionId: tx.id,
      statementLineId: line.id,
    });
  }

  await insertAudit(
    input.businessId,
    "statement_line",
    line.id,
    "reconciled",
    input.actor,
    `Reconciled statement line ${line.line_no} to ${tx.ref}`,
    { transactionId: tx.id, transactionRef: tx.ref, amountMinor: line.amount_minor, warnings },
  );

  return { ok: true, transactionRef: tx.ref, warnings };
}

export async function ignoreStatementLine(input: {
  businessId: string;
  actor: string;
  lineId: string;
}): Promise<Result<{ id: string }>> {
  const line = await one<{ id: string; status: string }>(
    `SELECT id, status FROM statement_lines WHERE id = ? AND business_id = ?`,
    [input.lineId, input.businessId],
  );
  if (!line) return { ok: false, reason: "notFound" };
  if (line.status !== "unmatched") return { ok: false, reason: "lineAlreadyMatched" };

  await transaction(() => {
    run(
      `UPDATE statement_lines SET status = 'ignored', matched_at = ?, matched_by = ?
       WHERE id = ? AND business_id = ? AND status = 'unmatched'`,
      [nowIso(), input.actor, line.id, input.businessId],
    );
    void insertAudit(
      input.businessId,
      "statement_line",
      line.id,
      "ignored",
      input.actor,
      "Ignored an imported statement line",
      {},
    );
  });
  return { ok: true, id: line.id };
}

/* -------------------------------------------------------------------------- */
/* Small aggregates for the UPI page                                          */
/* -------------------------------------------------------------------------- */

export interface UpiSummary {
  awaitingCount: number;
  awaitingMinor: number;
  settledMinor: number;
  verifiedMinor: number;
  unmatchedLines: number;
  requestCount: number;
}

export async function upiSummary(businessId: string): Promise<UpiSummary> {
  const requests = await all<{
    status: string;
    amount_minor: number;
    settled_minor: number;
    verified_minor: number;
  }>(
    `SELECT r.status, r.amount_minor,
            COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
                      WHERE x.request_id = r.id AND x.reversed_at IS NULL), 0) AS settled_minor,
            COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
                      JOIN transactions tx ON tx.id = x.transaction_id
                      WHERE x.request_id = r.id AND x.reversed_at IS NULL
                        AND tx.verification_authority = 'authoritative'
                        AND tx.verification_status = 'matched'), 0) AS verified_minor
     FROM payment_requests r WHERE r.business_id = ?`,
    [businessId],
  );
  const unmatched = await one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM statement_lines WHERE business_id = ? AND status = 'unmatched'`,
    [businessId],
  );

  return {
    requestCount: requests.length,
    awaitingCount: requests.filter((row) => row.status === "awaiting" || row.status === "partially_paid").length,
    awaitingMinor: requests.reduce(
      (sum, row) =>
        row.status === "awaiting" || row.status === "partially_paid"
          ? sum + Math.max(Number(row.amount_minor) - Number(row.settled_minor), 0)
          : sum,
      0,
    ),
    settledMinor: requests.reduce((sum, row) => sum + Number(row.settled_minor), 0),
    verifiedMinor: requests.reduce((sum, row) => sum + Number(row.verified_minor), 0),
    unmatchedLines: Number(unmatched?.n ?? 0),
  };
}

export { PAYMENT_REQUEST_STATUSES };
