import "server-only";

import { all } from "../db";
import {
  EMPTY_EVIDENCE,
  type EntrySide,
  type EvidenceBankLine,
  type EvidenceEntry,
  type EvidenceIndex,
  type EvidenceMessage,
} from "./types";

/**
 * The evidence one business already holds, read once per request.
 *
 * Duplicate awareness, reference reuse and bank-line offers all read this one
 * index, so adding them does not add a query per candidate. Every query starts
 * with the business id: a pasted message can only ever be compared with records
 * of the session's own business.
 *
 * The window is bounded on purpose. Duplicate awareness is about what is recent
 * enough to be the same payment; entries that carry a reference are always
 * included, however old, because a reused reference is a real signal. The limits
 * keep a large ledger from turning one Add screen into a full table scan.
 *
 * A failed read returns an empty index. Matching is advice, not a requirement:
 * if it cannot run, the person still gets the ordinary Add screen and can enter
 * the entry by hand.
 */
const WINDOW_DAYS = 180;
const MAX_ENTRIES = 500;
const MAX_LINES = 500;
const MAX_MESSAGES = 300;

const IN_TYPES = ["money_in", "credit_sale", "income"];
const OUT_TYPES = ["money_out", "credit_purchase", "expense"];

function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function sideOf(type: string): EntrySide | null {
  if (IN_TYPES.includes(type)) return "in";
  if (OUT_TYPES.includes(type)) return "out";
  return null;
}

export async function loadEvidenceIndex(
  businessId: string,
  today: string,
): Promise<EvidenceIndex> {
  try {
    const since = shiftDate(today, -WINDOW_DAYS);

    const [entries, bankLines, messages] = await Promise.all([
      all<{
        id: string;
        ref: string;
        amount_minor: number;
        business_date: string;
        type: string;
        party_id: string | null;
        party_name: string | null;
        reference_no: string | null;
      }>(
        `SELECT t.id, t.ref, t.amount_minor, t.business_date, t.type,
                t.party_id, p.name AS party_name, t.reference_no
         FROM transactions t
         LEFT JOIN parties p ON p.id = t.party_id AND p.business_id = t.business_id
         WHERE t.business_id = ? AND t.status = 'posted' AND t.type <> 'reversal'
           AND (t.business_date >= ? OR (t.reference_no IS NOT NULL AND t.reference_no <> ''))
         ORDER BY t.business_date DESC, t.created_at DESC
         LIMIT ?`,
        [businessId, since, MAX_ENTRIES],
      ),
      all<{
        id: string;
        statement_id: string;
        amount_minor: number;
        value_date: string;
        direction: "credit" | "debit";
        upi_reference: string | null;
        bank_reference: string | null;
        counterparty_name: string | null;
        narration: string;
      }>(
        `SELECT id, statement_id, amount_minor, value_date, direction,
                upi_reference, bank_reference, counterparty_name, narration
         FROM statement_lines
         WHERE business_id = ? AND status = 'unmatched' AND value_date >= ?
         ORDER BY value_date DESC
         LIMIT ?`,
        [businessId, since, MAX_LINES],
      ),
      all<{
        id: string;
        amount_minor: number | null;
        business_date: string | null;
        direction: "credit" | "debit" | null;
        upi_reference: string | null;
        bank_reference: string | null;
        counterparty_name: string | null;
      }>(
        `SELECT id, amount_minor, business_date, direction, upi_reference, bank_reference,
                counterparty_name
         FROM sms_events
         WHERE business_id = ? AND status IN ('recorded','reconciled')
           AND business_date IS NOT NULL AND business_date >= ?
         ORDER BY business_date DESC
         LIMIT ?`,
        [businessId, since, MAX_MESSAGES],
      ),
    ]);

    return {
      entries: entries.map(
        (row): EvidenceEntry => ({
          id: row.id,
          ref: row.ref,
          amountMinor: Number(row.amount_minor),
          date: row.business_date,
          side: sideOf(row.type),
          partyId: row.party_id,
          partyName: row.party_name,
          reference: row.reference_no,
        }),
      ),
      bankLines: bankLines.map(
        (row): EvidenceBankLine => ({
          id: row.id,
          statementId: row.statement_id,
          amountMinor: Number(row.amount_minor),
          date: row.value_date,
          side: row.direction === "credit" ? "in" : "out",
          reference: row.upi_reference ?? row.bank_reference,
          counterpartyName: row.counterparty_name,
          narration: row.narration,
        }),
      ),
      messages: messages.map(
        (row): EvidenceMessage => ({
          id: row.id,
          amountMinor: row.amount_minor === null ? null : Number(row.amount_minor),
          date: row.business_date,
          side: row.direction === "credit" ? "in" : row.direction === "debit" ? "out" : null,
          reference: row.upi_reference ?? row.bank_reference,
          counterpartyName: row.counterparty_name,
        }),
      ),
    };
  } catch (error) {
    console.error("discovery evidence lookup failed", error);
    return EMPTY_EVIDENCE;
  }
}
