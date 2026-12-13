/**
 * Matching a parsed bank message against the business's own records.
 *
 * This is suggest-only. It returns the candidates the review screen offers, and
 * whether the message looks like something already in the books. It never posts,
 * allocates or reconciles anything by itself.
 *
 * Two rules matter more than the scores:
 *   1. An unknown counterparty is never assumed to be a customer or supplier.
 *   2. A message that matches an existing payment is a duplicate, not a second
 *      receipt. That is what stops an SMS import and a later statement import
 *      from counting the same money twice.
 */

import "server-only";

import { all, one } from "../db";
import { listOpenItems } from "../queries/outstanding";
import type { ParsedSms } from "./parse";
import { normaliseMerchantName } from "./parse";

export interface SmsMatch {
  partyId: string | null;
  partyName: string | null;
  partyKind: "customer" | "supplier" | null;
  invoiceId: string | null;
  invoiceRef: string | null;
  requestId: string | null;
  duplicateTransactionId: string | null;
  duplicateEventId: string | null;
  statementLineId: string | null;
  score: number;
  reason: string;
}

const EMPTY: SmsMatch = {
  partyId: null,
  partyName: null,
  partyKind: null,
  invoiceId: null,
  invoiceRef: null,
  requestId: null,
  duplicateTransactionId: null,
  duplicateEventId: null,
  statementLineId: null,
  score: 0,
  reason: "no_match",
};

function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

interface PartyRow {
  id: string;
  name: string;
  kind: "customer" | "supplier";
}

export async function suggestSmsMatch(input: {
  businessId: string;
  parsed: ParsedSms;
  today: string;
}): Promise<SmsMatch> {
  const { businessId, parsed } = input;
  if (!parsed.direction || !parsed.amountMinor || !parsed.businessDate) return EMPTY;

  const kind: "customer" | "supplier" = parsed.direction === "credit" ? "customer" : "supplier";
  let party: PartyRow | null = null;
  let reason = "no_match";
  let score = 0;

  if (parsed.counterpartyVpa) {
    const byVpa = await one<PartyRow>(
      `SELECT p.id, p.name, p.kind FROM party_upi_ids u
       JOIN parties p ON p.id = u.party_id
       WHERE u.business_id = ? AND lower(u.upi_id) = ? AND p.kind = ? AND p.is_archived = 0
       LIMIT 1`,
      [businessId, parsed.counterpartyVpa.toLowerCase(), kind],
    );
    if (byVpa) {
      party = byVpa;
      score = 0.96;
      reason = "party_upi_id";
    }
  }

  if (!party && parsed.counterpartyName) {
    const normalised = normaliseMerchantName(parsed.counterpartyName);
    if (normalised) {
      const byAlias = await one<PartyRow>(
        `SELECT p.id, p.name, p.kind FROM party_aliases a
         JOIN parties p ON p.id = a.party_id
         WHERE a.business_id = ? AND a.normalized_alias = ? AND p.kind = ? AND p.is_archived = 0
         LIMIT 1`,
        [businessId, normalised, kind],
      );
      if (byAlias) {
        party = byAlias;
        score = 0.9;
        reason = "party_alias";
      } else {
        const candidates = await all<PartyRow>(
          `SELECT id, name, kind FROM parties
           WHERE business_id = ? AND kind = ? AND is_archived = 0 ORDER BY name`,
          [businessId, kind],
        );
        let best: { party: PartyRow; score: number } | null = null;
        for (const candidate of candidates) {
          const candidateName = normaliseMerchantName(candidate.name);
          if (candidateName.length < 3) continue;
          const matches =
            normalised === candidateName ||
            normalised.includes(candidateName) ||
            candidateName.includes(normalised) ||
            candidateName.split(" ").filter((word) => word.length > 3).every((word) => normalised.includes(word));
          if (!matches) continue;
          const candidateScore = normalised === candidateName ? 0.88 : 0.76;
          if (!best || candidateScore > best.score) best = { party: candidate, score: candidateScore };
        }
        if (best) {
          party = best.party;
          score = best.score;
          reason = "party_name";
        }
      }
    }
  }

  // A message that is already a payment is a duplicate, even if the party is
  // unknown. Reference beats amount-and-date, which beats amount-and-party.
  let duplicateTransactionId: string | null = null;
  let duplicateEventId: string | null = null;
  let statementLineId: string | null = null;

  if (parsed.upiReference || parsed.bankReference) {
    const reference = parsed.upiReference ?? parsed.bankReference;
    const byReference = await one<{ id: string; ref: string }>(
      `SELECT id, ref FROM transactions
       WHERE business_id = ? AND status = 'posted' AND reference_no = ? LIMIT 1`,
      [businessId, reference],
    );
    if (byReference) duplicateTransactionId = byReference.id;

    const eventByReference = await one<{ id: string }>(
      `SELECT id FROM sms_events
       WHERE business_id = ? AND upi_reference = ? AND status IN ('recorded','reconciled')
       LIMIT 1`,
      [businessId, reference],
    );
    if (eventByReference) duplicateEventId = eventByReference.id;

    const lineByReference = await one<{ id: string }>(
      `SELECT id FROM statement_lines
       WHERE business_id = ? AND (upi_reference = ? OR bank_reference = ?)
       LIMIT 1`,
      [businessId, reference, reference],
    );
    if (lineByReference) statementLineId = lineByReference.id;
  }

  if (!duplicateTransactionId) {
    const type = parsed.direction === "credit" ? "money_in" : "money_out";
    const rows = await all<{ id: string; ref: string; party_id: string | null }>(
      `SELECT id, ref, party_id FROM transactions
       WHERE business_id = ? AND status = 'posted' AND type = ? AND amount_minor = ?
         AND business_date BETWEEN ? AND ?
       ORDER BY created_at LIMIT 5`,
      [
        businessId,
        type,
        parsed.amountMinor,
        shiftDate(parsed.businessDate, -1),
        shiftDate(parsed.businessDate, 1),
      ],
    );
    const exact = party ? rows.find((row) => row.party_id === party?.id) : null;
    if (exact) duplicateTransactionId = exact.id;
    else if (rows.length === 1) duplicateTransactionId = rows[0].id;
  }

  if (!duplicateEventId) {
    const event = await one<{ id: string }>(
      `SELECT id FROM sms_events
       WHERE business_id = ? AND direction = ? AND amount_minor = ? AND business_date = ?
         AND status IN ('recorded','reconciled') LIMIT 1`,
      [businessId, parsed.direction, parsed.amountMinor, parsed.businessDate],
    );
    if (event) duplicateEventId = event.id;
  }

  if (!statementLineId) {
    const line = await one<{ id: string }>(
      `SELECT id FROM statement_lines
       WHERE business_id = ? AND direction = ? AND amount_minor = ? AND value_date = ?
         AND status = 'matched' LIMIT 1`,
      [businessId, parsed.direction, parsed.amountMinor, parsed.businessDate],
    );
    if (line) statementLineId = line.id;
  }

  let invoiceId: string | null = null;
  let invoiceRef: string | null = null;
  if (party && parsed.direction) {
    const open = await listOpenItems(businessId, kind, input.today);
    const candidate = open
      .filter((item) => item.party_id === party?.id && !item.settled)
      .sort((a, b) => b.overdue_days - a.overdue_days || a.business_date.localeCompare(b.business_date))[0];
    if (candidate) {
      invoiceId = candidate.id;
      invoiceRef = candidate.ref;
      score = Math.min(0.99, score + 0.03);
    }
  }

  let requestId: string | null = null;
  if (party) {
    const request = await one<{ id: string }>(
      `SELECT r.id FROM payment_requests r
       WHERE r.business_id = ? AND r.party_id = ?
         AND r.status IN ('awaiting','partially_paid')
         AND r.amount_minor - COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
             WHERE x.request_id = r.id AND x.reversed_at IS NULL), 0) > 0
       ORDER BY r.created_at DESC LIMIT 1`,
      [businessId, party.id],
    );
    if (request) requestId = request.id;
  }

  if (!party && !duplicateTransactionId && !duplicateEventId) {
    return { ...EMPTY, duplicateEventId, statementLineId, score: 0, reason: "no_match" };
  }

  return {
    partyId: party?.id ?? null,
    partyName: party?.name ?? null,
    partyKind: party?.kind ?? null,
    invoiceId,
    invoiceRef,
    requestId,
    duplicateTransactionId,
    duplicateEventId,
    statementLineId,
    score,
    reason,
  };
}
