import "server-only";

import { all, readQueries, type ReadQuery, type SqlParam } from "../db";
import type { AccountKind } from "../domain";

export interface AccountOption {
  id: string;
  name: string;
  kind: AccountKind;
}

export function accountOptionsQuery(businessId: string): ReadQuery {
  return {
    params: [businessId],
    sql: `SELECT id, name, kind FROM financial_accounts
     WHERE business_id = ? AND is_archived = 0 ORDER BY sort_order, name`,
  };
}

export async function accountOptions(businessId: string): Promise<AccountOption[]> {
  const query = accountOptionsQuery(businessId);
  return all<AccountOption>(query.sql, query.params ?? []);
}

export interface PartyOption {
  id: string;
  name: string;
  kind: "customer" | "supplier";
}

export function partyOptionsQuery(
  businessId: string,
  kind?: "customer" | "supplier",
): ReadQuery {
  const params: SqlParam[] = [businessId];
  let clause = "";
  if (kind) {
    clause = "AND kind = ?";
    params.push(kind);
  }
  return {
    params,
    sql: `SELECT id, name, kind FROM parties
     WHERE business_id = ? AND is_archived = 0 ${clause} ORDER BY name`,
  };
}

export async function partyOptions(
  businessId: string,
  kind?: "customer" | "supplier",
): Promise<PartyOption[]> {
  const query = partyOptionsQuery(businessId, kind);
  return all<PartyOption>(query.sql, query.params ?? []);
}

export interface CategoryOption {
  id: string;
  name: string;
  kind: "income" | "expense";
}

export function categoryOptionsQuery(businessId: string): ReadQuery {
  return {
    params: [businessId],
    sql: `SELECT id, name, kind FROM categories
     WHERE business_id = ? AND is_archived = 0 ORDER BY kind, name`,
  };
}

export async function categoryOptions(businessId: string): Promise<CategoryOption[]> {
  const query = categoryOptionsQuery(businessId);
  return all<CategoryOption>(query.sql, query.params ?? []);
}

/**
 * The four lists an entry form needs, in one database request.
 *
 * They were four sequential reads: accounts, then customers, then suppliers,
 * then categories. Nothing ties them together, so they now travel as one batch.
 */
export async function getFormOptions(businessId: string) {
  const rows = await readQueries({
    accounts: accountOptionsQuery(businessId),
    customers: partyOptionsQuery(businessId, "customer"),
    suppliers: partyOptionsQuery(businessId, "supplier"),
    categories: categoryOptionsQuery(businessId),
  });
  return {
    accounts: rows.accounts as unknown as AccountOption[],
    customers: rows.customers as unknown as PartyOption[],
    suppliers: rows.suppliers as unknown as PartyOption[],
    categories: rows.categories as unknown as CategoryOption[],
  };
}
