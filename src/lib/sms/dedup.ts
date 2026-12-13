/**
 * Duplicate guards for bank-SMS confirmation and statement linking.
 *
 * Two separate holes used to exist in the same seam:
 *
 *   1. `confirmSmsEvent` decided whether a message was a duplicate when the
 *      message arrived. If a statement (or a person) posted the same payment
 *      after that, confirming the message posted it a second time.
 *   2. Statement reconciliation only looked at SMS events that already had a
 *      ledger entry. A message still waiting for review was invisible, so the
 *      statement posted a second entry for the same money.
 *
 * This module holds the rules both paths share. It reads and writes only; it
 * never posts. A match is accepted only on an exact identifier, or on an exact
 * amount with a single candidate and no contradicting reference. An amount on
 * its own is never enough to merge two records.
 */
import "server-only";

import { all, nowIso, one, run } from "../db";
import { insertAudit } from "../db/events";

/** A claim older than this is treated as abandoned and may be retried. */
const CLAIM_MINUTES = 5;
/** The same tolerance the recorded-event matcher uses. */
const WINDOW_DAYS = 3;

export interface SmsReuse {
  eventId: string;
  transactionId: string;
  transactionRef: string;
}

export interface ConfirmDuplicate extends SmsReuse {
  /**
   * `evidence` is the entry this very message produced (crash recovery),
   * `reference` is an entry with the same bank/UPI reference, and
   * `statement_line` is an imported line that confirms the payment.
   */
  basis: "evidence" | "reference" | "statement_line";
  statementLineId: string | null;
}

export interface PendingSmsMatch {
  eventId: string;
  basis: "reference" | "single_candidate";
}

export type SmsDirection = "credit" | "debit";

function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function typeFor(direction: SmsDirection): "money_in" | "money_out" {
  return direction === "credit" ? "money_in" : "money_out";
}

function referencesOf(row: {
  upi_reference: string | null;
  bank_reference: string | null;
}): string[] {
  return [row.upi_reference, row.bank_reference].filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
}

/* -------------------------------------------------------------------------- */
/* Claim                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Reserves one SMS event for the single code path that may write its ledger
 * entry.
 *
 * This is a compare-and-set, not a read: two concurrent confirmations both saw
 * `transaction_id = NULL`, so the decision to post must be serialised in the
 * database. The insert of the claim row is that decision — exactly one caller
 * receives `changes = 1`. A claim left behind by a crash is stolen after
 * `CLAIM_MINUTES`, and the fresh duplicate check then finds the entry that the
 * crashed attempt had already posted.
 */
export async function claimSmsEvent(input: {
  businessId: string;
  eventId: string;
}): Promise<boolean> {
  const now = nowIso();
  const stale = new Date(Date.now() - CLAIM_MINUTES * 60_000).toISOString();
  // A claim can only be refreshed for its own business: a stale row left by a
  // crash is stolen, another tenant's row is never touched.
  const result = await run(
    `INSERT INTO sms_event_claims (event_id, business_id, claimed_at)
     VALUES (?, ?, ?)
     ON CONFLICT (event_id) DO UPDATE SET
       claimed_at = excluded.claimed_at
     WHERE sms_event_claims.business_id = excluded.business_id
       AND sms_event_claims.claimed_at < ?`,
    [input.eventId, input.businessId, now, stale],
  );
  return Number(result.changes) > 0;
}

export async function releaseSmsEventClaim(input: {
  businessId: string;
  eventId: string;
}): Promise<void> {
  await run(`DELETE FROM sms_event_claims WHERE event_id = ? AND business_id = ?`, [
    input.eventId,
    input.businessId,
  ]);
}

/* -------------------------------------------------------------------------- */
/* Reading an existing link                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The ledger entry that already belongs to this message, if any.
 *
 * The event row is the first source. The second covers a crash between
 * `createTransaction` and the event update: the entry carries this build's
 * bank-SMS evidence reference, which is unique to one message.
 */
export async function findLinkedSmsTransaction(input: {
  businessId: string;
  eventId: string;
}): Promise<SmsReuse | null> {
  const linked = await one<{ event_id: string; transaction_id: string; ref: string }>(
    `SELECT e.id AS event_id, e.transaction_id, t.ref
     FROM sms_events e
     JOIN transactions t ON t.id = e.transaction_id AND t.business_id = e.business_id
     WHERE e.id = ? AND e.business_id = ? AND e.transaction_id IS NOT NULL
       AND t.status = 'posted'
     LIMIT 1`,
    [input.eventId, input.businessId],
  );
  if (linked) {
    return {
      eventId: linked.event_id,
      transactionId: linked.transaction_id,
      transactionRef: linked.ref,
    };
  }

  const orphan = await one<{ id: string; ref: string }>(
    `SELECT id, ref FROM transactions
     WHERE business_id = ? AND status = 'posted'
       AND verification_source = 'bank_sms' AND evidence_ref = ?
     ORDER BY created_at ASC LIMIT 1`,
    [input.businessId, input.eventId],
  );
  return orphan
    ? { eventId: input.eventId, transactionId: orphan.id, transactionRef: orphan.ref }
    : null;
}

/* -------------------------------------------------------------------------- */
/* Fresh duplicate check at confirmation                                      */
/* -------------------------------------------------------------------------- */

/**
 * Finds an entry that already is this message's payment.
 *
 * Order matters: the message's own posting first, then an exact reference, then
 * an imported statement line. There is deliberately no amount-only rule here.
 * Two genuine payments of the same amount must stay two payments.
 */
export async function findEquivalentForConfirm(input: {
  businessId: string;
  eventId: string;
  direction: SmsDirection;
  amountMinor: number;
  businessDate: string;
  reference: string | null;
}): Promise<ConfirmDuplicate | null> {
  const type = typeFor(input.direction);

  const own = await one<{ id: string; ref: string }>(
    `SELECT id, ref FROM transactions
     WHERE business_id = ? AND status = 'posted' AND type = ?
       AND verification_source = 'bank_sms' AND evidence_ref = ?
     ORDER BY created_at ASC LIMIT 1`,
    [input.businessId, type, input.eventId],
  );
  if (own) {
    return {
      eventId: input.eventId,
      transactionId: own.id,
      transactionRef: own.ref,
      basis: "evidence",
      statementLineId: null,
    };
  }

  const reference = input.reference?.trim() || null;
  if (reference) {
    const byReference = await one<{ id: string; ref: string }>(
      `SELECT id, ref FROM transactions
       WHERE business_id = ? AND status = 'posted' AND type = ? AND reference_no = ?
       ORDER BY created_at ASC LIMIT 1`,
      [input.businessId, type, reference],
    );
    if (byReference) {
      return {
        eventId: input.eventId,
        transactionId: byReference.id,
        transactionRef: byReference.ref,
        basis: "reference",
        statementLineId: null,
      };
    }
  }

  // An imported line confirms the money. `reference` is compared on both sides:
  // a line with a different reference is a different payment, whatever the
  // amount says. Without a reference on either side, only a single candidate in
  // the window is accepted, so a pair of equal amounts is left alone.
  const params: (string | number | null)[] = [
    input.businessId,
    input.direction,
    input.amountMinor,
    shiftDate(input.businessDate, -WINDOW_DAYS),
    shiftDate(input.businessDate, WINDOW_DAYS),
    reference,
    reference,
    reference,
    reference,
    type,
  ];
  const lines = await all<{ line_id: string; transaction_id: string; ref: string }>(
    `SELECT l.id AS line_id, l.matched_transaction_id AS transaction_id, t.ref
     FROM statement_lines l
     JOIN transactions t ON t.id = l.matched_transaction_id AND t.business_id = l.business_id
     WHERE l.business_id = ? AND l.status = 'matched'
       AND l.matched_transaction_id IS NOT NULL
       AND l.direction = ? AND l.amount_minor = ?
       AND l.value_date BETWEEN ? AND ?
       AND (
         (? IS NULL AND l.upi_reference IS NULL AND l.bank_reference IS NULL)
         OR (? IS NOT NULL AND (l.upi_reference = ? OR l.bank_reference = ?))
       )
       AND t.status = 'posted' AND t.type = ?
     LIMIT 2`,
    params,
  );
  if (lines.length !== 1) return null;
  return {
    eventId: input.eventId,
    transactionId: lines[0].transaction_id,
    transactionRef: lines[0].ref,
    basis: "statement_line",
    statementLineId: lines[0].line_id,
  };
}

/**
 * Links a message to the entry that already holds its payment.
 *
 * Conditional on `transaction_id IS NULL`, so a second confirmation cannot
 * repoint an event, and a re-run is a no-op. A statement basis becomes
 * `reconciled`: an imported line is the authoritative record. A reference basis
 * stays `recorded`: the entry exists but only an SMS says so.
 */
export async function adoptSmsEventTransaction(input: {
  businessId: string;
  actor: string;
  eventId: string;
  transactionId: string;
  basis: ConfirmDuplicate["basis"];
  statementLineId: string | null;
}): Promise<boolean> {
  const at = nowIso();
  const statement = input.basis === "statement_line";
  const result = await run(
    `UPDATE sms_events
     SET status = ?, transaction_id = ?,
         recorded_at = COALESCE(recorded_at, ?),
         reconciled_at = ?,
         updated_at = ?
     WHERE id = ? AND business_id = ? AND transaction_id IS NULL
       AND status IN ('detected','needs_review','proposed')`,
    [
      statement ? "reconciled" : "recorded",
      input.transactionId,
      at,
      statement ? at : null,
      at,
      input.eventId,
      input.businessId,
    ],
  );
  if (Number(result.changes) === 0) return false;

  await insertAudit(
    input.businessId,
    "sms_event",
    input.eventId,
    "sms_confirmation_reused_existing",
    input.actor,
    `The payment was already in the ledger (${input.basis}); no second entry was posted`,
    {
      transactionId: input.transactionId,
      basis: input.basis,
      statementLineId: input.statementLineId,
    },
  );
  return true;
}

/* -------------------------------------------------------------------------- */
/* Pending events seen from an imported statement line                        */
/* -------------------------------------------------------------------------- */

/**
 * Finds a message still waiting for review that is the same payment as a
 * statement line.
 *
 * A reference that agrees on both sides is definite. Otherwise the line's own
 * reference must be absent on both sides and there must be exactly one pending
 * candidate in the window; two candidates are left for a person, because
 * choosing between them would be a guess. A candidate whose reference
 * contradicts the line is never chosen.
 */
export async function findPendingSmsForStatementLine(input: {
  businessId: string;
  amountMinor: number;
  direction: SmsDirection;
  reference: string | null;
  valueDate: string;
}): Promise<PendingSmsMatch | null> {
  const reference = input.reference?.trim() || null;
  const rows = await all<{
    id: string;
    upi_reference: string | null;
    bank_reference: string | null;
  }>(
    `SELECT id, upi_reference, bank_reference
     FROM sms_events
     WHERE business_id = ? AND transaction_id IS NULL
       AND status IN ('detected','needs_review','proposed')
       AND direction = ? AND amount_minor = ?
       AND business_date BETWEEN ? AND ?
     ORDER BY received_at ASC
     LIMIT 6`,
    [
      input.businessId,
      input.direction,
      input.amountMinor,
      shiftDate(input.valueDate, -WINDOW_DAYS),
      shiftDate(input.valueDate, WINDOW_DAYS),
    ],
  );
  if (rows.length === 0) return null;

  for (const row of rows) {
    if (reference && referencesOf(row).includes(reference)) {
      return { eventId: row.id, basis: "reference" };
    }
  }

  // Only a message with no reference of its own can be chosen this way: a
  // different reference is a different payment.
  const compatible = rows.filter((row) => referencesOf(row).length === 0);
  if (compatible.length !== 1) return null;
  return { eventId: compatible[0].id, basis: "single_candidate" };
}

/**
 * Marks a message that already has an entry as confirmed by a statement.
 * The existing link is kept; only the status and the time move.
 */
export async function markRecordedSmsReconciled(input: {
  businessId: string;
  actor: string;
  eventId: string;
  transactionId: string;
  statementLineId: string;
}): Promise<boolean> {
  const at = nowIso();
  const result = await run(
    `UPDATE sms_events SET status = 'reconciled', reconciled_at = ?, updated_at = ?
     WHERE id = ? AND business_id = ? AND status = 'recorded' AND transaction_id = ?`,
    [at, at, input.eventId, input.businessId, input.transactionId],
  );
  if (Number(result.changes) === 0) return false;

  await insertAudit(
    input.businessId,
    "sms_event",
    input.eventId,
    "sms_reconciled_to_statement",
    input.actor,
    "A bank statement confirmed the payment first detected by SMS",
    { transactionId: input.transactionId, statementLineId: input.statementLineId },
  );
  return true;
}

/**
 * Attaches a pending message to the entry a statement line produced.
 *
 * Only a message with no entry can be linked, and only from a waiting status,
 * so a confirmed or dismissed message is never rewritten.
 */
export async function linkPendingSmsEvent(input: {
  businessId: string;
  actor: string;
  eventId: string;
  transactionId: string;
  statementLineId: string;
}): Promise<boolean> {
  const at = nowIso();
  const result = await run(
    `UPDATE sms_events
     SET status = 'reconciled', transaction_id = ?, reconciled_at = ?, updated_at = ?
     WHERE id = ? AND business_id = ? AND transaction_id IS NULL
       AND status IN ('detected','needs_review','proposed')`,
    [input.transactionId, at, at, input.eventId, input.businessId],
  );
  if (Number(result.changes) === 0) return false;

  await insertAudit(
    input.businessId,
    "sms_event",
    input.eventId,
    "sms_reconciled_to_statement",
    input.actor,
    "A bank statement confirmed the payment first detected by SMS",
    { transactionId: input.transactionId, statementLineId: input.statementLineId },
  );
  return true;
}
