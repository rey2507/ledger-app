import "server-only";

import { all, one, type ReadQuery } from "../db";
import { isPartyRole, type PartyRole } from "../parties/accounts";

export type PartySide = "customer" | "supplier";

export interface PartyRow {
  id: string;
  kind: PartySide;
  name: string;
  contact_person: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  address: string | null;
  notes: string | null;
  is_archived: number;
  created_at: string;
  city: string | null;
  state: string | null;
  pincode: string | null;
  city_status: "known" | "unknown" | "unreviewed";
  /** Financial roles plus labels such as distributor or stockist. */
  roles: PartyRole[];
  /** debit − credit over both sides. Kept for callers that predate the split. */
  ledger_net: number;
  /** debit − credit on the receivable account. Positive = they owe you. */
  receivable_net: number;
  /** debit − credit on the payable account. Negative = you owe them. */
  payable_net: number;
  entries: number;
  last_activity: string | null;
}

type RawPartyRow = Omit<PartyRow, "roles" | "receivable_net" | "payable_net"> & {
  roles_csv: string | null;
  receivable_net: number;
  payable_net: number;
};

/**
 * One contact, two possible sides.
 *
 * The account list for a side is the explicit `party_accounts` row plus the
 * legacy `parties.ledger_account_id` when its kind matches. The union removes
 * the duplicate after the backfill, so an old contact and a new one are counted
 * exactly once.
 */
const PARTY_COLUMNS = `
  p.id, p.kind, p.name, p.contact_person, p.phone, p.email, p.gstin, p.address, p.notes,
  p.is_archived, p.created_at, p.city, p.state, p.pincode, p.city_status,
  COALESCE((
    SELECT group_concat(r.role, ',') FROM party_roles r WHERE r.party_id = p.id
  ), p.kind) AS roles_csv,
  COALESCE((
    SELECT SUM(jl.debit_minor - jl.credit_minor)
    FROM journal_lines jl
    WHERE jl.ledger_account_id IN (
      SELECT pa.ledger_account_id FROM party_accounts pa
      WHERE pa.party_id = p.id AND pa.side = 'customer'
      UNION SELECT p.ledger_account_id WHERE p.kind = 'customer'
    )
  ), 0) AS receivable_net,
  COALESCE((
    SELECT SUM(jl.debit_minor - jl.credit_minor)
    FROM journal_lines jl
    WHERE jl.ledger_account_id IN (
      SELECT pa.ledger_account_id FROM party_accounts pa
      WHERE pa.party_id = p.id AND pa.side = 'supplier'
      UNION SELECT p.ledger_account_id WHERE p.kind = 'supplier'
    )
  ), 0) AS payable_net,
  COALESCE((
    SELECT COUNT(DISTINCT jl.transaction_id)
    FROM journal_lines jl
    WHERE jl.ledger_account_id IN (
      SELECT pa.ledger_account_id FROM party_accounts pa WHERE pa.party_id = p.id
      UNION SELECT p.ledger_account_id
    )
  ), 0) AS entries,
  (
    SELECT MAX(t.business_date) FROM transactions t
    WHERE t.party_id = p.id AND t.status <> 'draft'
  ) AS last_activity
`;

function toParty(row: RawPartyRow): PartyRow {
  const roles = (row.roles_csv ?? "")
    .split(",")
    .filter(isPartyRole)
    .sort((a, b) => a.localeCompare(b));
  if (roles.length === 0) roles.push(row.kind);
  const receivable = Number(row.receivable_net) || 0;
  const payable = Number(row.payable_net) || 0;
  return {
    ...row,
    roles,
    receivable_net: receivable,
    payable_net: payable,
    ledger_net: receivable + payable,
  };
}

/**
 * The contact list as a query, so a screen can send it in a batch with its
 * other reads and still get exactly the same rows.
 *
 * The legacy `p.kind` condition stays alongside the role row, so a contact that
 * somehow has no role row is still listed rather than disappearing.
 */
export function partiesQuery(businessId: string, kind: PartySide, search = ""): ReadQuery {
  const where = `p.business_id = ? AND p.is_archived = 0
    AND (p.kind = ? OR EXISTS (
      SELECT 1 FROM party_roles r WHERE r.party_id = p.id AND r.role = ?
    ))`;
  if (search.trim()) {
    const term = `%${search.trim()}%`;
    return {
      sql: `SELECT ${PARTY_COLUMNS} FROM parties p
       WHERE ${where}
         AND (p.name LIKE ? OR p.phone LIKE ? OR p.gstin LIKE ? OR p.city LIKE ?)
       ORDER BY p.name`,
      params: [businessId, kind, kind, term, term, term, term],
    };
  }
  return {
    sql: `SELECT ${PARTY_COLUMNS} FROM parties p WHERE ${where} ORDER BY p.name`,
    params: [businessId, kind, kind],
  };
}

/** Maps raw rows to the contact shape. No query runs here. */
export function partiesFromRows(rows: Record<string, unknown>[]): PartyRow[] {
  return (rows as unknown as RawPartyRow[]).map(toParty);
}

/** Lists every contact that holds the given financial role. */
export async function listParties(
  businessId: string,
  kind: PartySide,
  search = "",
): Promise<PartyRow[]> {
  const query = partiesQuery(businessId, kind, search);
  const rows = await all<RawPartyRow>(query.sql, query.params ?? []);
  return rows.map(toParty);
}

export async function getParty(businessId: string, id: string): Promise<PartyRow | null> {
  const rows = await all<RawPartyRow>(
    `SELECT ${PARTY_COLUMNS} FROM parties p
     WHERE p.business_id = ? AND p.is_archived = 0 AND p.id = ?`,
    [businessId, id],
  );
  return rows[0] ? toParty(rows[0]) : null;
}

/** Outstanding as the ledger states it, on one side only. Never netted. */
export function outstandingOf(party: PartyRow, side: PartySide = party.kind): number {
  if (side === "customer") {
    const net = party.receivable_net ?? (party.kind === "customer" ? party.ledger_net : 0);
    return Math.max(net, 0);
  }
  const net = party.payable_net ?? (party.kind === "supplier" ? party.ledger_net : 0);
  return Math.max(-net, 0);
}

/** Money the other way on the same side: paid in advance, or held. */
export function advanceOf(party: PartyRow, side: PartySide = party.kind): number {
  if (side === "customer") {
    const net = party.receivable_net ?? (party.kind === "customer" ? party.ledger_net : 0);
    return Math.max(-net, 0);
  }
  const net = party.payable_net ?? (party.kind === "supplier" ? party.ledger_net : 0);
  return Math.max(net, 0);
}

export interface PartyTotals {
  credit_given: number;
  received: number;
  paid: number;
  billed: number;
  entries: number;
}

export async function getPartyTotals(businessId: string, partyId: string): Promise<PartyTotals> {
  return (
    (await one<PartyTotals>(
      `SELECT
        COALESCE(SUM(CASE WHEN type = 'credit_sale' THEN amount_minor END), 0) AS credit_given,
        COALESCE(SUM(CASE WHEN type = 'money_in' THEN amount_minor END), 0) AS received,
        COALESCE(SUM(CASE WHEN type = 'money_out' THEN amount_minor END), 0) AS paid,
        COALESCE(SUM(CASE WHEN type = 'credit_purchase' THEN amount_minor END), 0) AS billed,
        COUNT(*) AS entries
       FROM transactions
       WHERE business_id = ? AND party_id = ? AND status = 'posted'`,
      [businessId, partyId],
    )) ?? { credit_given: 0, received: 0, paid: 0, billed: 0, entries: 0 }
  );
}

export interface PartyTotalSummary {
  outstanding: number;
  advances: number;
  count: number;
}

/**
 * Totals for a list the caller already has.
 *
 * This used to take a business id and read the whole contact list again, so the
 * people screen read the same rows twice in one request. It is a pure function
 * now: no query, and the same numbers.
 */
export function partyTotals(
  parties: PartyRow[],
  kind: PartySide,
): PartyTotalSummary {
  return {
    outstanding: parties.reduce((sum, party) => sum + outstandingOf(party, kind), 0),
    advances: parties.reduce((sum, party) => sum + advanceOf(party, kind), 0),
    count: parties.length,
  };
}
