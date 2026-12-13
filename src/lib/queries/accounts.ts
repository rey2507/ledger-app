import "server-only";

import { all, one, readQueries, type ReadQuery } from "../db";
import type { AccountKind } from "../domain";

export interface AccountRow {
  id: string;
  name: string;
  kind: AccountKind;
  institution: string | null;
  masked_number: string | null;
  opening_balance_minor: number;
  opening_date: string | null;
  notes: string | null;
  is_archived: number;
  sort_order: number;
  balance_minor: number;
  inflow_minor: number;
  outflow_minor: number;
  entries: number;
}

interface AccountBase {
  id: string;
  name: string;
  kind: AccountKind;
  institution: string | null;
  masked_number: string | null;
  opening_balance_minor: number;
  opening_date: string | null;
  notes: string | null;
  is_archived: number;
  sort_order: number;
  ledger_account_id: string;
}

const ACCOUNT_BASE = `
  SELECT fa.id, fa.name, fa.kind, fa.institution, fa.masked_number,
         fa.opening_balance_minor, fa.opening_date, fa.notes, fa.is_archived, fa.sort_order,
         fa.ledger_account_id
  FROM financial_accounts fa
  WHERE fa.business_id = ? AND fa.is_archived = 0`;

/**
 * Account balances and period movement.
 *
 * Every figure used to be a correlated subquery evaluated per account, so a
 * ledger with twelve thousand journal lines was read many times over to fill in
 * three accounts. The same numbers now come from three flat reads — the account
 * rows, one all-time total per ledger account, and one period flow per ledger
 * account — joined in memory. Nothing about the arithmetic changed.
 */
/**
 * The three reads behind an account list. They are independent, so a screen can
 * send them in its own database batch instead of waiting for a group of its own.
 */
export function accountsQueries(
  businessId: string,
  from: string,
  to: string,
  id?: string,
): { base: ReadQuery; balances: ReadQuery; flows: ReadQuery } {
  return {
    base: {
      params: id ? [businessId, id] : [businessId],
      sql: `${ACCOUNT_BASE}${id ? " AND fa.id = ?" : ""} ORDER BY fa.sort_order, fa.name`,
    },
    balances: {
      params: [businessId],
      sql: `SELECT ledger_account_id, SUM(debit_minor - credit_minor) AS net_minor
       FROM journal_lines WHERE business_id = ?
       GROUP BY ledger_account_id`,
    },
    flows: {
      params: [businessId, from, to],
      // Driven from the period's transactions (date index) into each entry's
      // two lines, rather than filtering every journal line the business ever
      // wrote. Same sums, a fraction of the rows touched.
      sql: `SELECT jl.ledger_account_id,
              SUM(jl.debit_minor) AS inflow_minor,
              SUM(jl.credit_minor) AS outflow_minor,
              COUNT(DISTINCT jl.transaction_id) AS entries
       FROM transactions t
       JOIN journal_lines jl ON jl.transaction_id = t.id
       WHERE t.business_id = ? AND t.business_date BETWEEN ? AND ?
       GROUP BY jl.ledger_account_id`,
    },
  };
}

/** Joins the three row sets in memory. No query runs here. */
export function accountsFromRows(
  base: AccountBase[],
  balances: { ledger_account_id: string; net_minor: number }[],
  flows: { ledger_account_id: string; inflow_minor: number; outflow_minor: number; entries: number }[],
): AccountRow[] {
  const netByLedger = new Map(balances.map((row) => [row.ledger_account_id, Number(row.net_minor)]));
  const flowByLedger = new Map(flows.map((row) => [row.ledger_account_id, row]));

  return base.map((account) => {
    const { ledger_account_id: ledgerId, ...rest } = account;
    const flow = flowByLedger.get(ledgerId);
    return {
      ...rest,
      balance_minor: Number(account.opening_balance_minor) + (netByLedger.get(ledgerId) ?? 0),
      inflow_minor: Number(flow?.inflow_minor ?? 0),
      outflow_minor: Number(flow?.outflow_minor ?? 0),
      entries: Number(flow?.entries ?? 0),
    };
  });
}

async function readAccounts(
  businessId: string,
  from: string,
  to: string,
  id?: string,
): Promise<AccountRow[]> {
  const rows = await readQueries(accountsQueries(businessId, from, to, id));
  return accountsFromRows(
    rows.base as unknown as AccountBase[],
    rows.balances as unknown as { ledger_account_id: string; net_minor: number }[],
    rows.flows as unknown as {
      ledger_account_id: string;
      inflow_minor: number;
      outflow_minor: number;
      entries: number;
    }[],
  );
}

export async function listAccounts(businessId: string, from: string, to: string): Promise<AccountRow[]> {
  return readAccounts(businessId, from, to);
}

export async function getAccount(
  businessId: string,
  id: string,
  from: string,
  to: string,
): Promise<AccountRow | null> {
  const rows = await readAccounts(businessId, from, to, id);
  return rows[0] ?? null;
}

export interface CategoryRow {
  id: string;
  name: string;
  kind: "income" | "expense";
}

export async function listCategories(
  businessId: string,
  kind?: "income" | "expense",
): Promise<CategoryRow[]> {
  if (kind) {
    return all<CategoryRow>(
      `SELECT id, name, kind FROM categories WHERE business_id = ? AND kind = ? AND is_archived = 0 ORDER BY name`,
      [businessId, kind],
    );
  }
  return all<CategoryRow>(
    `SELECT id, name, kind FROM categories WHERE business_id = ? AND is_archived = 0 ORDER BY kind, name`,
    [businessId],
  );
}

export async function getCategory(businessId: string, id: string): Promise<CategoryRow | null> {
  return one<CategoryRow>(`SELECT id, name, kind FROM categories WHERE id = ? AND business_id = ?`, [
    id,
    businessId,
  ]);
}

export function accountBalanceTotal(accounts: AccountRow[]): number {
  return accounts.reduce((sum, account) => sum + Number(account.balance_minor), 0);
}
