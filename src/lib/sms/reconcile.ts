/**
 * Linking a recorded SMS payment to an imported bank statement line.
 *
 * This is the anti-duplication seam. When a statement later contains the payment
 * that a bank SMS already produced, the statement flow must reconcile that entry
 * instead of posting a second one. The linkage is only possible for an event that
 * was actually recorded from the SMS, for the same direction and amount, and it
 * never promotes SMS evidence on its own — the statement's own
 * `recordReconciledEvidence` call does that.
 *
 * A message that is still waiting for review is handled by `dedup.ts`: it has no
 * entry yet, so a statement line that matches it becomes the entry and the
 * message is linked to that entry.
 */

import "server-only";

import { all } from "../db";
import { linkPendingSmsEvent, markRecordedSmsReconciled } from "./dedup";

function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export interface SmsReuse {
  eventId: string;
  transactionId: string;
  transactionRef: string;
}

/**
 * Finds at most one recorded SMS payment for a statement line.
 *
 * A reference match wins. Without one, an exact amount and direction on the same
 * business date is accepted only when it is the single candidate in a three-day
 * window; two possible matches are left for a person rather than guessed.
 */
export async function findSmsTransactionForStatement(input: {
  businessId: string;
  amountMinor: number;
  direction: "credit" | "debit";
  reference?: string | null;
  valueDate: string;
}): Promise<SmsReuse | null> {
  const reference = input.reference?.trim() || null;
  const rows = await all<{
    event_id: string;
    transaction_id: string;
    ref: string;
    upi_reference: string | null;
  }>(
    `SELECT e.id AS event_id, e.transaction_id, t.ref, e.upi_reference
     FROM sms_events e
     JOIN transactions t ON t.id = e.transaction_id
     WHERE e.business_id = ?
       AND e.status = 'recorded'
       AND e.transaction_id IS NOT NULL
       AND e.direction = ?
       AND e.amount_minor = ?
       AND t.status = 'posted'
       AND e.business_date BETWEEN ? AND ?
     ORDER BY (e.upi_reference IS NOT NULL AND e.upi_reference = ?) DESC, e.received_at ASC
     LIMIT 5`,
    [
      input.businessId,
      input.direction,
      input.amountMinor,
      shiftDate(input.valueDate, -3),
      shiftDate(input.valueDate, 3),
      reference ?? "",
    ],
  );

  if (rows.length === 0) return null;
  const exact = reference ? rows.find((row) => row.upi_reference === reference) : null;
  if (exact) {
    return { eventId: exact.event_id, transactionId: exact.transaction_id, transactionRef: exact.ref };
  }
  if (rows.length === 1) {
    return { eventId: rows[0].event_id, transactionId: rows[0].transaction_id, transactionRef: rows[0].ref };
  }
  return null;
}

/**
 * Links an SMS event to the entry an imported line just confirmed.
 *
 * A message that is still waiting for review is linked too: the line already
 * posted the payment, so the message must never be able to post it again. The
 * update is conditional on the message having no entry and a waiting status, so
 * a confirmed or dismissed message is never rewritten.
 */
export async function markSmsEventReconciled(input: {
  businessId: string;
  eventId: string;
  transactionId: string;
  statementLineId: string;
  actor: string;
}): Promise<void> {
  // A message that already posted its own entry is only marked confirmed. A
  // message still waiting for review takes the entry this line produced.
  if (
    await markRecordedSmsReconciled({
      businessId: input.businessId,
      actor: input.actor,
      eventId: input.eventId,
      transactionId: input.transactionId,
      statementLineId: input.statementLineId,
    })
  ) {
    return;
  }
  await linkPendingSmsEvent({
    businessId: input.businessId,
    actor: input.actor,
    eventId: input.eventId,
    transactionId: input.transactionId,
    statementLineId: input.statementLineId,
  });
}
