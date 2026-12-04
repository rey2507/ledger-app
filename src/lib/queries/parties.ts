import { all, one } from "../db";

export interface PartyRow {
  id: string;
  kind: "customer" | "supplier";
  name: string;
  contact_person: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  address: string | null;
  notes: string | null;
  is_archived: number;
  created_at: string;
  /** debit − credit on this person's ledger account. Positive = they owe you. */
  ledger_net: number;
  entries: number;
  last_activity: string | null;
}

const PARTY_SELECT = `
  SELECT p.id, p.kind, p.name, p.contact_person, p.phone, p.email, p.gstin, p.address, p.notes,
         p.is_archived, p.created_at,
         COALESCE((
           SELECT SUM(jl.debit_minor - jl.credit_minor)
           FROM journal_lines jl WHERE jl.ledger_account_id = p.ledger_account_id
         ), 0) AS ledger_net,
         COALESCE((
           SELECT COUNT(DISTINCT jl.transaction_id)
           FROM journal_lines jl WHERE jl.ledger_account_id = p.ledger_account_id
         ), 0) AS entries,
         (
           SELECT MAX(t.business_date) FROM transactions t
           WHERE t.party_id = p.id AND t.status <> 'draft'
         ) AS last_activity
  FROM parties p
  WHERE p.business_id = ? AND p.is_archived = 0 AND p.kind = ?
`;

export async function listParties(
  businessId: string,
  kind: "customer" | "supplier",
  search = "",
): Promise<PartyRow[]> {
  if (search.trim()) {
    const term = `%${search.trim()}%`;
    return all<PartyRow>(`${PARTY_SELECT} AND (p.name LIKE ? OR p.phone LIKE ? OR p.gstin LIKE ?) ORDER BY p.name`, [
      businessId,
      kind,
      term,
      term,
      term,
    ]);
  }
  return all<PartyRow>(`${PARTY_SELECT} ORDER BY p.name`, [businessId, kind]);
}

export async function getParty(businessId: string, id: string): Promise<PartyRow | null> {
  const rows = await all<PartyRow>(`${PARTY_SELECT.replace("AND p.kind = ?", "")} AND p.id = ?`, [
    businessId,
    id,
  ]);
  return rows[0] ?? null;
}

/** Outstanding as the ledger states it: never a bank-confirmed figure. */
export function outstandingOf(party: PartyRow): number {
  return party.kind === "customer" ? Math.max(party.ledger_net, 0) : Math.max(-party.ledger_net, 0);
}

export function advanceOf(party: PartyRow): number {
  return party.kind === "customer" ? Math.max(-party.ledger_net, 0) : Math.max(party.ledger_net, 0);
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

export async function partyTotals(
  businessId: string,
  kind: "customer" | "supplier",
): Promise<PartyTotalSummary> {
  const parties = await listParties(businessId, kind);
  return {
    outstanding: parties.reduce((sum, party) => sum + outstandingOf(party), 0),
    advances: parties.reduce((sum, party) => sum + advanceOf(party), 0),
    count: parties.length,
  };
}
