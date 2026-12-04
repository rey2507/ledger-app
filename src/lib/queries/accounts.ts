import { all, one } from "../db";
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

const ACCOUNT_SELECT = `
  SELECT fa.id, fa.name, fa.kind, fa.institution, fa.masked_number,
         fa.opening_balance_minor, fa.opening_date, fa.notes, fa.is_archived, fa.sort_order,
         fa.opening_balance_minor + COALESCE((
           SELECT SUM(jl.debit_minor - jl.credit_minor)
           FROM journal_lines jl WHERE jl.ledger_account_id = fa.ledger_account_id
         ), 0) AS balance_minor,
         COALESCE((
           SELECT SUM(jl.debit_minor) FROM journal_lines jl
           JOIN transactions t ON t.id = jl.transaction_id
           WHERE jl.ledger_account_id = fa.ledger_account_id
             AND t.business_date BETWEEN ? AND ?
         ), 0) AS inflow_minor,
         COALESCE((
           SELECT SUM(jl.credit_minor) FROM journal_lines jl
           JOIN transactions t ON t.id = jl.transaction_id
           WHERE jl.ledger_account_id = fa.ledger_account_id
             AND t.business_date BETWEEN ? AND ?
         ), 0) AS outflow_minor,
         COALESCE((
           SELECT COUNT(DISTINCT jl.transaction_id) FROM journal_lines jl
           JOIN transactions t ON t.id = jl.transaction_id
           WHERE jl.ledger_account_id = fa.ledger_account_id
             AND t.business_date BETWEEN ? AND ?
         ), 0) AS entries
  FROM financial_accounts fa
  WHERE fa.business_id = ? AND fa.is_archived = 0
  ORDER BY fa.sort_order, fa.name
`;

export async function listAccounts(businessId: string, from: string, to: string): Promise<AccountRow[]> {
  return all<AccountRow>(ACCOUNT_SELECT, [from, to, from, to, from, to, businessId]);
}

export async function getAccount(
  businessId: string,
  id: string,
  from: string,
  to: string,
): Promise<AccountRow | null> {
  const rows = await all<AccountRow>(
    ACCOUNT_SELECT.replace("WHERE fa.business_id = ? AND fa.is_archived = 0", "WHERE fa.business_id = ? AND fa.id = ?"),
    [from, to, from, to, from, to, businessId, id],
  );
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
