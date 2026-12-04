import { all, type SqlParam } from "../db";
import type { AccountKind } from "../domain";

export interface AccountOption {
  id: string;
  name: string;
  kind: AccountKind;
}

export async function accountOptions(businessId: string): Promise<AccountOption[]> {
  return all<AccountOption>(
    `SELECT id, name, kind FROM financial_accounts
     WHERE business_id = ? AND is_archived = 0 ORDER BY sort_order, name`,
    [businessId],
  );
}

export interface PartyOption {
  id: string;
  name: string;
  kind: "customer" | "supplier";
}

export async function partyOptions(
  businessId: string,
  kind?: "customer" | "supplier",
): Promise<PartyOption[]> {
  const params: SqlParam[] = [businessId];
  let clause = "";
  if (kind) {
    clause = "AND kind = ?";
    params.push(kind);
  }
  return all<PartyOption>(
    `SELECT id, name, kind FROM parties
     WHERE business_id = ? AND is_archived = 0 ${clause} ORDER BY name`,
    params,
  );
}

export interface CategoryOption {
  id: string;
  name: string;
  kind: "income" | "expense";
}

export async function categoryOptions(businessId: string): Promise<CategoryOption[]> {
  return all<CategoryOption>(
    `SELECT id, name, kind FROM categories
     WHERE business_id = ? AND is_archived = 0 ORDER BY kind, name`,
    [businessId],
  );
}

export async function getFormOptions(businessId: string) {
  return {
    accounts: await accountOptions(businessId),
    customers: await partyOptions(businessId, "customer"),
    suppliers: await partyOptions(businessId, "supplier"),
    categories: await categoryOptions(businessId),
  };
}
