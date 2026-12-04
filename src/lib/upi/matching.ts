/**
 * Matching a statement line to a person, a bill and a payment request.
 *
 * Everything here is a *suggestion* with a visible reason. No score changes a
 * row on its own: a person confirms the match, and only then is a transaction
 * posted and evidence recorded. That keeps an approximate name match from ever
 * becoming an assertion that money moved.
 */

import { all } from "../db";
import { listOpenItems, type OpenItem } from "../queries/outstanding";
import type { MatchCandidate, MatchConfidence, StatementLineRow } from "./types";

interface PartyHint {
  id: string;
  name: string;
  kind: "customer" | "supplier";
  phone: string | null;
}

interface UpiHint {
  party_id: string;
  upi_id: string;
}

interface RequestHint {
  id: string;
  ref: string;
  party_id: string | null;
  party_name: string | null;
  amount_minor: number;
  settled_minor: number;
  description: string;
}

interface PaymentHint {
  id: string;
  ref: string;
  type: string;
  party_id: string | null;
  amount_minor: number;
  reference_no: string | null;
}

function normaliseText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function nameScore(name: string, haystack: string): { score: number; reason: string | null } {
  const wanted = normaliseText(name);
  const text = normaliseText(haystack);
  if (!wanted || !text) return { score: 0, reason: null };
  if (text.includes(wanted)) return { score: 30, reason: "name" };
  const tokens = wanted.split(" ").filter((token) => token.length >= 4);
  if (tokens.some((token) => text.includes(token))) return { score: 18, reason: "name_part" };
  return { score: 0, reason: null };
}

function phoneScore(phone: string | null, haystack: string): number {
  if (!phone) return 0;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return 0;
  return haystack.replace(/\D/g, "").includes(digits.slice(-4)) ? 12 : 0;
}

function confidenceOf(score: number): MatchConfidence {
  if (score >= 80) return "exact";
  return score >= 45 ? "strong" : "possible";
}

function bestInvoice(
  invoices: OpenItem[],
  amountMinor: number,
): { invoice: OpenItem; allocate: number } | null {
  if (invoices.length === 0) return null;
  const exact = invoices.find((invoice) => invoice.remaining_minor === amountMinor);
  const chosen =
    exact ??
    [...invoices]
      .filter((invoice) => invoice.remaining_minor >= amountMinor)
      .sort((a, b) => a.remaining_minor - b.remaining_minor)[0] ??
    [...invoices].sort((a, b) => b.remaining_minor - a.remaining_minor)[0];
  if (!chosen) return null;
  return { invoice: chosen, allocate: Math.min(amountMinor, chosen.remaining_minor) };
}

/**
 * Scores every open line against the business's own data.
 *
 * One query set (parties, UPI handles, open bills, open requests, unverified
 * payments) is loaded once and scored in memory, so a 200-line statement does
 * not become 200 round trips.
 */
export async function suggestMatches(
  businessId: string,
  lines: StatementLineRow[],
  today: string,
): Promise<Map<string, MatchCandidate[]>> {
  const result = new Map<string, MatchCandidate[]>();
  if (lines.length === 0) return result;

  const [parties, upiHints, customerBills, supplierBills, requests, payments] = await Promise.all([
    all<PartyHint>(
      `SELECT id, name, kind, phone FROM parties
       WHERE business_id = ? AND is_archived = 0`,
      [businessId],
    ),
    all<UpiHint>(`SELECT party_id, upi_id FROM party_upi_ids WHERE business_id = ?`, [businessId]),
    listOpenItems(businessId, "customer", today),
    listOpenItems(businessId, "supplier", today),
    all<RequestHint>(
      `SELECT r.id, r.ref, r.party_id, p.name AS party_name, r.amount_minor, r.description,
              COALESCE((SELECT SUM(x.amount_minor) FROM payment_request_payments x
                        WHERE x.request_id = r.id AND x.reversed_at IS NULL), 0) AS settled_minor
       FROM payment_requests r
       LEFT JOIN parties p ON p.id = r.party_id
       WHERE r.business_id = ? AND r.status IN ('awaiting','partially_paid')
         AND r.expires_at > ?
       ORDER BY r.created_at DESC`,
      [businessId, new Date().toISOString()],
    ),
    all<PaymentHint>(
      `SELECT id, ref, type, party_id, amount_minor, reference_no FROM transactions
       WHERE business_id = ? AND status = 'posted'
         AND type IN ('money_in','money_out')
         AND verification_authority <> 'authoritative'
       ORDER BY business_date DESC LIMIT 300`,
      [businessId],
    ),
  ]);

  const vpaOwner = new Map(upiHints.map((hint) => [hint.upi_id, hint.party_id]));
  const partyById = new Map(parties.map((party) => [party.id, party]));
  const openRequests = requests.map((request) => ({
    ...request,
    remaining: Math.max(Number(request.amount_minor) - Number(request.settled_minor), 0),
  }));

  for (const line of lines) {
    const kind: "customer" | "supplier" = line.direction === "credit" ? "customer" : "supplier";
    const haystack = `${line.narration} ${line.counterparty_name ?? ""} ${line.upi_reference ?? ""} ${line.bank_reference ?? ""}`;
    const candidates = new Map<string, MatchCandidate>();

    const push = (candidate: MatchCandidate) => {
      if (candidate.score < 20) return;
      const key = `${candidate.party_id ?? "-"}|${candidate.request_id ?? "-"}|${candidate.invoice_id ?? "-"}`;
      const existing = candidates.get(key);
      if (!existing || existing.score < candidate.score) candidates.set(key, candidate);
    };

    const matchedPayments = payments.filter(
      (payment) =>
        (kind === "customer" ? payment.type === "money_in" : payment.type === "money_out") &&
        ((line.upi_reference && payment.reference_no === line.upi_reference) ||
          (line.bank_reference && payment.reference_no === line.bank_reference)),
    );

    /* Requests: an exact outstanding amount or a reference in the narration. */
    for (const request of openRequests) {
      if (request.remaining <= 0) continue;
      const party = request.party_id ? partyById.get(request.party_id) : null;
      if (party && party.kind !== kind) continue;

      const vpaMatch = Boolean(
        line.counterparty_vpa &&
          party &&
          upiHints.some(
            (hint) => hint.party_id === party.id && hint.upi_id === line.counterparty_vpa,
          ),
      );
      const named = party ? nameScore(party.name, haystack).reason : null;
      const referenced = normaliseText(haystack).includes(normaliseText(request.ref));
      const exact = request.remaining === line.amount_minor;
      // A partial payment is a normal case, so a request is still suggested when
      // the payer is identifiable. A line larger than the request is left out:
      // suggesting it would imply more money than was asked for.
      if (!exact && (!(vpaMatch || named || referenced) || line.amount_minor > request.remaining)) {
        continue;
      }

      let score = exact ? 15 : 10;
      const reasons: string[] = exact ? ["request_amount"] : [];
      if (referenced) {
        score += 25;
        reasons.push("request_reference");
      }
      if (vpaMatch) {
        score += 25;
        reasons.push("upi_id");
      }
      if (named) {
        score += 12;
        reasons.push("name");
      }

      push({
        party_id: party?.id ?? request.party_id,
        party_name: party?.name ?? request.party_name,
        party_kind: party?.kind ?? kind,
        request_id: request.id,
        request_ref: request.ref,
        invoice_id: null,
        invoice_ref: null,
        transaction_id: null,
        transaction_ref: null,
        allocate_minor: Math.min(line.amount_minor, request.remaining),
        score: Math.min(score, 100),
        confidence: confidenceOf(score),
        reasons,
      });
    }

    /* People: a UPI handle, a name in the narration, or a phone ending. */
    for (const party of parties) {
      if (party.kind !== kind) continue;
      let score = 0;
      const reasons: string[] = [];

      if (line.counterparty_vpa && vpaOwner.get(line.counterparty_vpa) === party.id) {
        score += 70;
        reasons.push("upi_id");
      }
      const name = nameScore(party.name, haystack);
      score += name.score;
      if (name.reason) reasons.push(name.reason);
      if (phoneScore(party.phone, haystack) > 0) {
        score += phoneScore(party.phone, haystack);
        reasons.push("phone");
      }

      const identified = line.counterparty_vpa
        ? vpaOwner.get(line.counterparty_vpa) === party.id
        : false;
      const request =
        openRequests.find(
          (entry) => entry.party_id === party.id && entry.remaining === line.amount_minor,
        ) ??
        openRequests.find(
          (entry) =>
            entry.party_id === party.id &&
            entry.remaining > line.amount_minor &&
            (identified || Boolean(name.reason)),
        );
      if (request) {
        score += request.remaining === line.amount_minor ? 15 : 8;
        reasons.push("request_amount");
      }

      const bills = kind === "customer" ? customerBills : supplierBills;
      const openForParty = bills.filter((bill) => bill.party_id === party.id && !bill.settled);
      const invoice = bestInvoice(openForParty, line.amount_minor);
      if (invoice) {
        if (invoice.invoice.remaining_minor === line.amount_minor) {
          score += 20;
          reasons.push("invoice_amount");
        } else {
          score += 8;
          reasons.push("invoice_partial");
        }
      }

      const paymentByReference = matchedPayments.find((entry) => entry.party_id === party.id);
      const paymentByAmount =
        paymentByReference ??
        payments.find(
          (entry) =>
            entry.party_id === party.id &&
            entry.amount_minor === line.amount_minor &&
            (kind === "customer" ? entry.type === "money_in" : entry.type === "money_out"),
        );
      const payment = paymentByAmount;
      if (payment) {
        score += paymentByReference ? 50 : 35;
        reasons.push("already_recorded");
      }

      push({
        party_id: party.id,
        party_name: party.name,
        party_kind: party.kind,
        request_id: request?.id ?? null,
        request_ref: request?.ref ?? null,
        invoice_id: invoice?.invoice.id ?? null,
        invoice_ref: invoice?.invoice.ref ?? null,
        transaction_id: payment?.id ?? null,
        transaction_ref: payment?.ref ?? null,
        allocate_minor: invoice?.allocate ?? 0,
        score: Math.min(score, 100),
        confidence: confidenceOf(Math.min(score, 100)),
        reasons,
      });
    }

    /* A payment recorded by hand under a reference that also appears here. */
    for (const payment of matchedPayments) {
      if (!payment.party_id) continue;
      const party = partyById.get(payment.party_id);
      if (!party || party.kind !== kind) continue;
      if (payment.amount_minor !== line.amount_minor) continue;
      push({
        party_id: party.id,
        party_name: party.name,
        party_kind: party.kind,
        request_id: null,
        request_ref: null,
        invoice_id: null,
        invoice_ref: null,
        transaction_id: payment.id,
        transaction_ref: payment.ref,
        allocate_minor: 0,
        score: 75,
        confidence: "strong",
        reasons: ["already_recorded", "amount"],
      });
    }

    result.set(
      line.id,
      [...candidates.values()].sort((a, b) => b.score - a.score).slice(0, 3),
    );
  }

  return result;
}
