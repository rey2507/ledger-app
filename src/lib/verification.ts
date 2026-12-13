import "server-only";

import { all, newId, nowIso, one, run, transaction, type ReadQuery, type SqlParam } from "./db";
import { insertAudit, insertVerificationEvent } from "./db/events";
import {
  VERIFIED_STATUSES,
  type EvidenceAuthority,
  type VerificationSource,
  type VerificationStatus,
} from "./domain";

/**
 * Verification is five separate facts, and this module keeps them apart:
 *
 *   1. the entry was recorded (transactions.status)
 *   2. the payment's own state (pending / failed / refunded ...)
 *   3. what a person claims about it (verification_status)
 *   4. what evidence exists (verification_evidence)
 *   5. whether it agrees with an imported record (authority = authoritative)
 *
 * A dropdown selection is fact 3 only. It can never produce fact 5: the only
 * function that writes `matched` + `authoritative` is `recordReconciledEvidence`,
 * which requires a statement id, a unique statement line and an exact amount.
 */

export interface EvidenceRow {
  id: string;
  transaction_id: string;
  evidence_type: string;
  authority: EvidenceAuthority;
  reference: string | null;
  statement_id: string | null;
  statement_line_ref: string | null;
  amount_minor: number | null;
  captured_at: string;
  captured_by: string;
  note: string | null;
}

export type ClaimOutcome =
  | {
      ok: true;
      status: VerificationStatus;
      authority: EvidenceAuthority;
      downgraded: boolean;
    }
  | {
      ok: false;
      reason: "not_found" | "reversed" | "not_reconciled" | "invalid_amount" | "duplicate";
    };

/**
 * The strongest authority a hand-entered claim can carry.
 *
 * A typed UPI/NEFT reference is `declared`: it may be true, but no imported
 * statement has confirmed it. A screenshot or WhatsApp message is
 * `documentary`: evidence of a conversation, not of settlement.
 */
export function authorityForSource(
  source: VerificationSource,
  reference: string | null | undefined,
): EvidenceAuthority {
  const hasReference = !!reference?.trim();
  if (!hasReference) return "none";
  if (source === "upi_reference" || source === "bank_statement") return "declared";
  if (source === "payment_screenshot" || source === "whatsapp_message" || source === "bank_sms") {
    return "documentary";
  }
  return "none";
}

export async function getEvidence(businessId: string, transactionId: string): Promise<EvidenceRow[]> {
  return all<EvidenceRow>(
    `SELECT id, transaction_id, evidence_type, authority, reference, statement_id,
            statement_line_ref, amount_minor, captured_at, captured_by, note
     FROM verification_evidence
     WHERE business_id = ? AND transaction_id = ?
     ORDER BY captured_at ASC`,
    [businessId, transactionId],
  );
}

export async function hasAuthoritativeEvidence(businessId: string, transactionId: string): Promise<boolean> {
  return !!(await one(
    `SELECT id FROM verification_evidence
     WHERE business_id = ? AND transaction_id = ? AND authority = 'authoritative' LIMIT 1`,
    [businessId, transactionId],
  ));
}

/**
 * Record what a person says about a payment. `matched` and `successful` are
 * refused here: they become `needs_review` until a reconciliation record exists.
 */
export async function applyVerificationClaim(input: {
  businessId: string;
  transactionId: string;
  requestedStatus: VerificationStatus;
  source: VerificationSource;
  evidenceRef: string;
  note: string;
  actor: string;
}): Promise<ClaimOutcome> {
  const existing = await one<{
    verification_status: string;
    verification_authority: string;
    status: string;
  }>(
    `SELECT verification_status, verification_authority, status
     FROM transactions WHERE id = ? AND business_id = ?`,
    [input.transactionId, input.businessId],
  );
  if (!existing) return { ok: false, reason: "not_found" };

  const claimsSuccess = VERIFIED_STATUSES.includes(input.requestedStatus);
  if (existing.status === "reversed" && input.requestedStatus !== "reversed") {
    return { ok: false, reason: "reversed" };
  }

  const authority = authorityForSource(input.source, input.evidenceRef);
  // An edit clears verification_authority, so a reconciled evidence row that is
  // still present after an amount/party change cannot keep the entry matched.
  const reconciled =
    existing.verification_authority === "authoritative" &&
    (await hasAuthoritativeEvidence(input.businessId, input.transactionId));
  const downgraded = claimsSuccess && !reconciled;
  const stored: VerificationStatus = downgraded ? "needs_review" : input.requestedStatus;
  const storedAuthority: EvidenceAuthority = downgraded
    ? authority
    : input.requestedStatus === "unverified" || input.requestedStatus === "reversed"
      ? "none"
      : reconciled && claimsSuccess
        ? "authoritative"
        : authority;

  transaction(() => {
    run(
      `UPDATE transactions SET verification_status = ?, verification_source = ?, evidence_ref = ?,
         verification_authority = ?, verified_at = ?, verified_by = ?, updated_at = ?
       WHERE id = ? AND business_id = ?`,
      [
        stored,
        input.source,
        input.evidenceRef.trim() || null,
        storedAuthority,
        stored === "unverified" ? null : nowIso(),
        stored === "unverified" ? null : input.actor,
        nowIso(),
        input.transactionId,
        input.businessId,
      ],
    );

    if (input.evidenceRef.trim() && storedAuthority !== "none") {
      run(
        `INSERT INTO verification_evidence
           (id, business_id, transaction_id, evidence_type, authority, reference, statement_id,
            statement_line_ref, amount_minor, captured_at, captured_by, note)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
        [
          newId(),
          input.businessId,
          input.transactionId,
          input.source,
          storedAuthority,
          input.evidenceRef.trim(),
          nowIso(),
          input.actor,
          input.note.trim() || null,
        ],
      );
    }

    void insertVerificationEvent(
      input.businessId,
      input.transactionId,
      existing.verification_status,
      stored,
      input.source,
      downgraded
        ? "Claimed as successful without a reconciled statement; recorded for review instead."
        : input.note.trim() || null,
      input.actor,
    );

    void insertAudit(
      input.businessId,
      "transaction",
      input.transactionId,
      "verification_changed",
      input.actor,
      downgraded
        ? `Verification claimed as ${input.requestedStatus}; flagged for review (no reconciled evidence)`
        : `Verification set to ${stored}`,
      {
        from: existing.verification_status,
        to: stored,
        requested: input.requestedStatus,
        source: input.source,
        authority: storedAuthority,
        downgraded,
      },
    );
  });

  return { ok: true, status: stored, authority: storedAuthority, downgraded };
}

/**
 * The only path to `matched`. Intended for a bank/UPI statement importer: it
 * insists on the import's own identifiers and on the exact amount, refuses a
 * second use of the same statement line, and records who reconciled it.
 */
export async function recordReconciledEvidence(input: {
  businessId: string;
  transactionId: string;
  evidenceType: "bank_statement" | "upi_reference";
  statementId: string;
  statementLineRef: string;
  amountMinor: number;
  actor: string;
  note?: string;
}): Promise<
  | { ok: true; status: "matched"; authority: "authoritative" }
  | { ok: false; reason: "not_found" | "not_posted" | "amount_mismatch" | "missing_reference" | "duplicate" }
> {
  const tx = await one<{
    amount_minor: number;
    status: string;
    type: string;
    verification_status: string;
  }>(
    `SELECT amount_minor, status, type, verification_status FROM transactions
     WHERE id = ? AND business_id = ?`,
    [input.transactionId, input.businessId],
  );
  if (!tx) return { ok: false, reason: "not_found" };
  if (tx.status !== "posted" || tx.type === "reversal") return { ok: false, reason: "not_posted" };
  if (!input.statementId.trim() || !input.statementLineRef.trim()) {
    return { ok: false, reason: "missing_reference" };
  }
  if (!Number.isInteger(input.amountMinor) || input.amountMinor !== Number(tx.amount_minor)) {
    return { ok: false, reason: "amount_mismatch" };
  }
  const duplicate = await one(
    `SELECT id FROM verification_evidence
     WHERE business_id = ? AND evidence_type = ? AND statement_line_ref = ?`,
    [input.businessId, input.evidenceType, input.statementLineRef.trim()],
  );
  if (duplicate) return { ok: false, reason: "duplicate" };

  transaction(() => {
    run(
      `INSERT INTO verification_evidence
         (id, business_id, transaction_id, evidence_type, authority, reference, statement_id,
          statement_line_ref, amount_minor, captured_at, captured_by, note)
       VALUES (?, ?, ?, ?, 'authoritative', ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId(),
        input.businessId,
        input.transactionId,
        input.evidenceType,
        input.statementLineRef.trim(),
        input.statementId.trim(),
        input.statementLineRef.trim(),
        input.amountMinor,
        nowIso(),
        input.actor,
        input.note?.trim() || null,
      ],
    );

    run(
      `UPDATE transactions SET verification_status = 'matched', verification_source = ?,
         verification_authority = 'authoritative', evidence_ref = ?, verified_at = ?, verified_by = ?,
         updated_at = ? WHERE id = ? AND business_id = ?`,
      [
        input.evidenceType,
        input.statementLineRef.trim(),
        nowIso(),
        input.actor,
        nowIso(),
        input.transactionId,
        input.businessId,
      ],
    );

    void insertVerificationEvent(
      input.businessId,
      input.transactionId,
      tx.verification_status,
      "matched",
      input.evidenceType,
      `Reconciled to ${input.statementId} line ${input.statementLineRef}.`,
      input.actor,
    );

    void insertAudit(
      input.businessId,
      "transaction",
      input.transactionId,
      "payment_reconciled",
      input.actor,
      `Matched to ${input.evidenceType} ${input.statementId} line ${input.statementLineRef}`,
      {
        statementId: input.statementId,
        statementLineRef: input.statementLineRef,
        amountMinor: input.amountMinor,
        evidenceType: input.evidenceType,
      },
    );
  });

  return { ok: true, status: "matched", authority: "authoritative" };
}

export interface TrustBreakdown {
  authoritative: { count: number; valueMinor: number };
  declared: { count: number; valueMinor: number };
  unverified: { count: number; valueMinor: number };
  failed: { count: number; valueMinor: number };
}

/**
 * The evidence query on its own, so a screen can send it in the same database
 * batch as its other reads instead of waiting for its own round trip.
 */
export function trustBreakdownQuery(businessId: string, from?: string, to?: string): ReadQuery {
  const range = from && to ? "AND t.business_date BETWEEN ? AND ?" : "";
  const params: SqlParam[] = [businessId, ...(from && to ? [from, to] : [])];
  return {
    params,
    sql: `SELECT
        COALESCE(SUM(CASE WHEN t.verification_authority = 'authoritative' AND t.verification_status IN ('matched','successful') THEN 1 ELSE 0 END), 0) AS auth_count,
        COALESCE(SUM(CASE WHEN t.verification_authority = 'authoritative' AND t.verification_status IN ('matched','successful') THEN t.amount_minor ELSE 0 END), 0) AS auth_value,
        COALESCE(SUM(CASE WHEN t.verification_status IN ('pending','needs_review','unmatched') OR t.verification_authority IN ('declared','documentary') THEN 1 ELSE 0 END), 0) AS declared_count,
        COALESCE(SUM(CASE WHEN t.verification_status IN ('pending','needs_review','unmatched') OR t.verification_authority IN ('declared','documentary') THEN t.amount_minor ELSE 0 END), 0) AS declared_value,
        COALESCE(SUM(CASE WHEN t.verification_status IN ('failed','refunded') THEN 1 ELSE 0 END), 0) AS failed_count,
        COALESCE(SUM(CASE WHEN t.verification_status IN ('failed','refunded') THEN t.amount_minor ELSE 0 END), 0) AS failed_value,
        COALESCE(SUM(CASE WHEN t.verification_status = 'unverified' AND t.verification_authority = 'none' THEN 1 ELSE 0 END), 0) AS unverified_count,
        COALESCE(SUM(CASE WHEN t.verification_status = 'unverified' AND t.verification_authority = 'none' THEN t.amount_minor ELSE 0 END), 0) AS unverified_value
       FROM transactions t
       WHERE t.business_id = ? AND t.status <> 'draft' ${range}`,
  };
}

/** Turns the one aggregate row into the same breakdown `trustBreakdown()` returns. */
export function trustBreakdownFromRow(row: Record<string, unknown> | undefined): TrustBreakdown {
  const value = (key: string) => Number(row?.[key] ?? 0);
  return {
    authoritative: { count: value("auth_count"), valueMinor: value("auth_value") },
    declared: { count: value("declared_count"), valueMinor: value("declared_value") },
    unverified: { count: value("unverified_count"), valueMinor: value("unverified_value") },
    failed: { count: value("failed_count"), valueMinor: value("failed_value") },
  };
}

/** What the evidence actually supports, for a period of business dates. */
export async function trustBreakdown(businessId: string, from?: string, to?: string): Promise<TrustBreakdown> {
  const fromClause = from && to ? "AND t.business_date BETWEEN ? AND ?" : "";
  const params: SqlParam[] = [businessId, ...(from && to ? [from, to] : [])];
  const row =
    (await one<{
      auth_count: number;
      auth_value: number;
      declared_count: number;
      declared_value: number;
      unverified_count: number;
      unverified_value: number;
      failed_count: number;
      failed_value: number;
    }>(
      `SELECT
        COALESCE(SUM(CASE WHEN t.verification_authority = 'authoritative' AND t.verification_status IN ('matched','successful') THEN 1 ELSE 0 END), 0) AS auth_count,
        COALESCE(SUM(CASE WHEN t.verification_authority = 'authoritative' AND t.verification_status IN ('matched','successful') THEN t.amount_minor ELSE 0 END), 0) AS auth_value,
        COALESCE(SUM(CASE WHEN t.verification_status IN ('pending','needs_review','unmatched') OR t.verification_authority IN ('declared','documentary') THEN 1 ELSE 0 END), 0) AS declared_count,
        COALESCE(SUM(CASE WHEN t.verification_status IN ('pending','needs_review','unmatched') OR t.verification_authority IN ('declared','documentary') THEN t.amount_minor ELSE 0 END), 0) AS declared_value,
        COALESCE(SUM(CASE WHEN t.verification_status IN ('failed','refunded') THEN 1 ELSE 0 END), 0) AS failed_count,
        COALESCE(SUM(CASE WHEN t.verification_status IN ('failed','refunded') THEN t.amount_minor ELSE 0 END), 0) AS failed_value,
        COALESCE(SUM(CASE WHEN t.verification_status = 'unverified' AND t.verification_authority = 'none' THEN 1 ELSE 0 END), 0) AS unverified_count,
        COALESCE(SUM(CASE WHEN t.verification_status = 'unverified' AND t.verification_authority = 'none' THEN t.amount_minor ELSE 0 END), 0) AS unverified_value
       FROM transactions t
       WHERE t.business_id = ? AND t.status <> 'draft' ${fromClause}`,
      params,
    )) ?? {
      auth_count: 0,
      auth_value: 0,
      declared_count: 0,
      declared_value: 0,
      unverified_count: 0,
      unverified_value: 0,
      failed_count: 0,
      failed_value: 0,
    };

  return {
    authoritative: { count: Number(row.auth_count), valueMinor: Number(row.auth_value) },
    declared: { count: Number(row.declared_count), valueMinor: Number(row.declared_value) },
    unverified: { count: Number(row.unverified_count), valueMinor: Number(row.unverified_value) },
    failed: { count: Number(row.failed_count), valueMinor: Number(row.failed_value) },
  };
}
