/**
 * What the records already know.
 *
 * Before an acquired item asks a person to type a name, an amount or a
 * reference, this module looks for the answer they already gave somewhere:
 *
 *   - people, by the UPI ID saved for them, by phone, by name and by the aliases
 *     they confirmed;
 *   - the amount they usually pay or receive from that person, from the ledger's
 *     own posted entries;
 *   - references already seen for that person;
 *   - invoices already imported that carry the same invoice number.
 *
 * Every suggestion names its basis and keeps the evidence. A suggestion is a
 * proposal with a confidence, never a fill-in: the review card shows it and the
 * person chooses. Nothing here invents a value to avoid a question, and nothing
 * here writes anything.
 */
import "server-only";

import { all } from "../db";
import { phoneKey } from "./phone";

export type SuggestionBasis = "vpa" | "phone" | "alias" | "name" | "history" | "reference" | "document";

export interface PartySuggestion {
  id: string;
  name: string;
  kind: "customer" | "supplier";
  basis: SuggestionBasis;
  /** 0–0.95: a saved UPI ID is the strongest, a name fragment the weakest. */
  confidence: number;
  detail: string;
}

export interface AmountSuggestion {
  amountMinor: number;
  /** How many posted entries the figure rests on. */
  count: number;
  lastDate: string | null;
  basis: "history";
}

export interface DocumentSuggestion {
  id: string;
  filename: string;
  invoiceNo: string | null;
  basis: "document";
}

export interface ItemSuggestions {
  parties: PartySuggestion[];
  amount: AmountSuggestion | null;
  references: string[];
  documents: DocumentSuggestion[];
  /** Fields that are still genuinely unknown after looking. */
  missing: ("party" | "amount" | "reference" | "direction")[];
}

export interface SuggestInput {
  name?: string | null;
  phone?: string | null;
  vpa?: string | null;
  reference?: string | null;
  amountMinor?: number | null;
  /** What the item already matched, if anything. */
  matchedPartyId?: string | null;
  direction?: "in" | "out" | null;
}

function pushUnique(list: PartySuggestion[], next: PartySuggestion): void {
  if (list.some((entry) => entry.id === next.id)) return;
  list.push(next);
}

/** People whose saved UPI ID matches. The strongest identity in the app. */
async function byVpa(businessId: string, vpa: string): Promise<PartySuggestion[]> {
  const rows = await all<{ id: string; name: string; kind: "customer" | "supplier" }>(
    `SELECT p.id, p.name, p.kind
     FROM party_upi_ids u JOIN parties p ON p.id = u.party_id
     WHERE u.business_id = ? AND u.upi_id = ? AND p.is_archived = 0`,
    [businessId, vpa.toLowerCase()],
  );
  const profiles = await all<{ id: string; name: string; kind: "customer" | "supplier" }>(
    `SELECT p.id, p.name, p.kind
     FROM payment_profiles pp JOIN parties p ON p.id = pp.party_id
     WHERE pp.business_id = ? AND pp.vpa = ? AND p.is_archived = 0`,
    [businessId, vpa.toLowerCase()],
  );
  return [...rows, ...profiles].map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    basis: "vpa" as const,
    confidence: 0.95,
    detail: `UPI ID ${vpa} is saved for ${row.name}`,
  }));
}

async function byPhone(
  businessId: string,
  phone: string,
): Promise<PartySuggestion[]> {
  const key = phoneKey(phone);
  if (!key) return [];
  const rows = await all<{ id: string; name: string; kind: "customer" | "supplier" }>(
    `SELECT id, name, kind FROM parties
     WHERE business_id = ? AND is_archived = 0
       AND phone IS NOT NULL AND phone <> ''
       AND replace(replace(replace(phone, ' ', ''), '-', ''), '+91', '') LIKE ?
     LIMIT 5`,
    [businessId, `%${key.slice(-10)}`],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    basis: "phone" as const,
    confidence: 0.9,
    detail: `Same phone number as ${row.name}`,
  }));
}

async function byName(
  businessId: string,
  name: string,
): Promise<PartySuggestion[]> {
  const trimmed = name.trim();
  if (trimmed.length < 3) return [];
  const rows = await all<{
    id: string;
    name: string;
    kind: "customer" | "supplier";
    alias: string | null;
  }>(
    `SELECT p.id, p.name, p.kind, a.alias
     FROM parties p
     LEFT JOIN party_aliases a
       ON a.party_id = p.id AND a.business_id = p.business_id
      AND lower(a.alias) LIKE '%' || lower(?) || '%'
     WHERE p.business_id = ? AND p.is_archived = 0
       AND (lower(p.name) LIKE '%' || lower(?) || '%' OR a.id IS NOT NULL)
     LIMIT 6`,
    [trimmed, businessId, trimmed],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    basis: row.alias ? ("alias" as const) : ("name" as const),
    confidence: row.alias ? 0.8 : 0.65,
    detail: row.alias
      ? `Known as “${row.alias}”`
      : `Name resembles ${row.name}`,
  }));
}

const IN_TYPES = ["money_in", "credit_sale", "income"];
const OUT_TYPES = ["money_out", "credit_purchase", "expense"];

/**
 * The middle value of a set of amounts.
 *
 * The median of the last six, not the mean: one unusually large invoice should
 * not make the suggestion wrong. One rule, used by the item suggestions and by
 * the Add screen, so the two never disagree about what "usually" means.
 */
function medianAmount(amounts: number[]): number | null {
  const usable = amounts.filter((amount) => Number.isFinite(amount) && amount > 0).sort((a, b) => a - b);
  if (usable.length === 0) return null;
  const middle = Math.floor(usable.length / 2);
  return usable.length % 2 === 0
    ? Math.round((usable[middle - 1] + usable[middle]) / 2)
    : usable[middle];
}

/**
 * The amount this person is usually involved in.
 *
 * The median of the last six posted entries in the same direction. It is still
 * only a suggestion, and its count is shown so a person can judge it.
 */
export async function typicalAmount(
  businessId: string,
  partyId: string,
  direction: "in" | "out" | null,
): Promise<AmountSuggestion | null> {
  const types = direction === "out" ? OUT_TYPES : direction === "in" ? IN_TYPES : [...IN_TYPES, ...OUT_TYPES];
  const placeholders = types.map(() => "?").join(", ");
  const rows = await all<{ amount_minor: number; business_date: string }>(
    `SELECT amount_minor, business_date FROM transactions
     WHERE business_id = ? AND party_id = ? AND status = 'posted'
       AND type IN (${placeholders})
     ORDER BY business_date DESC, created_at DESC
     LIMIT 6`,
    [businessId, partyId, ...types],
  );
  if (rows.length === 0) return null;
  const amountMinor = medianAmount(rows.map((row) => Number(row.amount_minor)));
  if (amountMinor === null) return null;
  return {
    amountMinor,
    count: rows.length,
    lastDate: rows[0]?.business_date ?? null,
    basis: "history",
  };
}

/** What the ledger remembers about one person, for a new draft. */
export interface PartyHistory {
  /** Usual amount on each side of the book, from the last six entries. */
  in: AmountSuggestion | null;
  out: AmountSuggestion | null;
  /** The account the newest posted entry for this person moved through. */
  accountId: string | null;
}

const HISTORY_ROWS = 6;

/**
 * The history of several people in one query.
 *
 * A chat export can name thirty people. Asking the same question thirty times
 * would make the review screen slow for no gain, so the six newest entries per
 * person and per side are read with one statement and the medians are computed
 * here. Tenant first, party second: no row from another business is reachable.
 */
export async function historiesForParties(
  businessId: string,
  partyIds: string[],
): Promise<Map<string, PartyHistory>> {
  const histories = new Map<string, PartyHistory>();
  const ids = [...new Set(partyIds.filter(Boolean))].slice(0, 50);
  if (ids.length === 0) return histories;

  const placeholders = ids.map(() => "?").join(", ");
  const rows = await all<{
    party_id: string;
    amount_minor: number;
    business_date: string;
    account_id: string | null;
    side: string;
  }>(
    `WITH recent AS (
       SELECT t.party_id AS party_id,
              t.amount_minor AS amount_minor,
              t.business_date AS business_date,
              t.account_id AS account_id,
              CASE WHEN t.type IN ('money_in', 'credit_sale', 'income') THEN 'in' ELSE 'out' END AS side,
              ROW_NUMBER() OVER (
                PARTITION BY t.party_id,
                  CASE WHEN t.type IN ('money_in', 'credit_sale', 'income') THEN 'in' ELSE 'out' END
                ORDER BY t.business_date DESC, t.created_at DESC
              ) AS rn
       FROM transactions t
       WHERE t.business_id = ? AND t.status = 'posted' AND t.party_id IN (${placeholders})
     )
     SELECT party_id, amount_minor, business_date, account_id, side
     FROM recent WHERE rn <= ?
     ORDER BY party_id, business_date DESC`,
    [businessId, ...ids, HISTORY_ROWS],
  );

  interface Bucket {
    amounts: { in: number[]; out: number[] };
    lastDate: { in: string | null; out: string | null };
    accountId: string | null;
    accountDate: string | null;
  }

  const buckets = new Map<string, Bucket>();
  for (const row of rows) {
    let bucket = buckets.get(row.party_id);
    if (!bucket) {
      bucket = { amounts: { in: [], out: [] }, lastDate: { in: null, out: null }, accountId: null, accountDate: null };
      buckets.set(row.party_id, bucket);
    }
    const side = row.side === "in" ? "in" : "out";
    bucket.amounts[side].push(Number(row.amount_minor));
    // Rows arrive newest first, so the first row on a side is the last entry.
    if (!bucket.lastDate[side]) bucket.lastDate[side] = row.business_date;
    if (row.account_id && (!bucket.accountDate || row.business_date > bucket.accountDate)) {
      bucket.accountId = row.account_id;
      bucket.accountDate = row.business_date;
    }
  }

  for (const id of ids) {
    const bucket = buckets.get(id);
    if (!bucket) {
      histories.set(id, { in: null, out: null, accountId: null });
      continue;
    }
    const build = (side: "in" | "out"): AmountSuggestion | null => {
      const amounts = bucket.amounts[side];
      const amountMinor = medianAmount(amounts);
      if (amountMinor === null) return null;
      return { amountMinor, count: amounts.length, lastDate: bucket.lastDate[side], basis: "history" };
    };
    histories.set(id, { in: build("in"), out: build("out"), accountId: bucket.accountId });
  }

  return histories;
}

async function referencesFor(
  businessId: string,
  partyId: string | null,
  reference: string | null,
): Promise<string[]> {
  if (partyId) {
    const rows = await all<{ reference_no: string | null }>(
      `SELECT reference_no FROM transactions
       WHERE business_id = ? AND party_id = ? AND reference_no IS NOT NULL
         AND reference_no <> ''
       ORDER BY business_date DESC LIMIT 3`,
      [businessId, partyId],
    );
    return rows.map((row) => row.reference_no).filter((value): value is string => Boolean(value));
  }
  if (reference && reference.length >= 4) {
    const rows = await all<{ reference_no: string | null }>(
      `SELECT reference_no FROM transactions
       WHERE business_id = ? AND reference_no IS NOT NULL AND reference_no <> ''
         AND lower(reference_no) = lower(?)
       LIMIT 2`,
      [businessId, reference],
    );
    return rows
      .filter((row) => row.reference_no !== reference)
      .map((row) => row.reference_no)
      .filter((value): value is string => Boolean(value));
  }
  return [];
}

async function documentsMatching(
  businessId: string,
  reference: string | null,
): Promise<DocumentSuggestion[]> {
  if (!reference || reference.trim().length < 3) return [];
  const rows = await all<{ id: string; filename: string; invoice_no: string | null }>(
    `SELECT d.id, d.filename, s.invoice_no
     FROM intake_documents d
     LEFT JOIN intake_document_signatures s ON s.document_id = d.id
     WHERE d.business_id = ?
       AND (lower(s.invoice_no) = lower(?) OR lower(d.filename) LIKE '%' || lower(?) || '%')
     ORDER BY d.created_at DESC LIMIT 3`,
    [businessId, reference, reference],
  );
  return rows.map((row) => ({
    id: row.id,
    filename: row.filename,
    invoiceNo: row.invoice_no,
    basis: "document" as const,
  }));
}

/**
 * Everything the records can say about one acquired item.
 *
 * A matched party is not suggested back (the item already knows it), and a
 * missing field is only reported missing when no suggestion fills it.
 */
export async function suggestForItem(
  businessId: string,
  input: SuggestInput,
): Promise<ItemSuggestions> {
  const parties: PartySuggestion[] = [];

  if (input.vpa) {
    for (const suggestion of await byVpa(businessId, input.vpa)) pushUnique(parties, suggestion);
  }
  if (input.phone) {
    for (const suggestion of await byPhone(businessId, input.phone)) pushUnique(parties, suggestion);
  }
  if (input.name) {
    for (const suggestion of await byName(businessId, input.name)) pushUnique(parties, suggestion);
  }
  if (input.matchedPartyId) {
    // A matched party is still shown once, as confirmation, not as a question.
    for (const suggestion of parties) {
      if (suggestion.id === input.matchedPartyId) suggestion.confidence = Math.max(suggestion.confidence, 0.9);
    }
  }

  const parties_ = parties.slice(0, 4);
  const best = input.matchedPartyId ?? parties_[0]?.id ?? null;
  const amount =
    input.amountMinor && input.amountMinor > 0
      ? null
      : best
        ? await typicalAmount(businessId, best, input.direction ?? null)
        : null;
  const references = await referencesFor(businessId, best, input.reference ?? null);
  const documents = await documentsMatching(businessId, input.reference ?? null);

  const missing: ItemSuggestions["missing"] = [];
  if (!best) missing.push("party");
  if (!input.amountMinor && !amount) missing.push("amount");
  if (!input.reference && references.length === 0) missing.push("reference");
  if (!input.direction) missing.push("direction");

  return { parties: parties_, amount, references, documents, missing };
}
