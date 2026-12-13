import "server-only";

import { all } from "../db";

/**
 * What the last entries in this business already answer.
 *
 * A new payment arrives at the same bank far more often than not, and a sale
 * uses the same category as the last sale. Reading those back turns three
 * questions into zero, without storing anything new: it is the ledger's own
 * history, scoped to one business.
 */
export interface RecentDefaults {
  accountId: string | null;
  categoryByKind: { income: string | null; expense: string | null };
  descriptions: string[];
}

interface RecentRow {
  account_id: string | null;
  category_id: string | null;
  type: string;
  description: string | null;
}

export interface RecentEntry {
  id: string;
  type: string;
  amountMinor: number;
  description: string;
  date: string;
  partyId: string | null;
  partyName: string | null;
}

/**
 * The last few entries, for copying rather than retyping.
 *
 * A shop that sells the same item every day should not describe it again. Each
 * row links to the manual form with its values already in place; nothing is
 * duplicated or auto-posted.
 */
export async function recentEntries(businessId: string, limit = 5): Promise<RecentEntry[]> {
  const rows = await all<{
    id: string;
    type: string;
    amount_minor: number;
    description: string | null;
    business_date: string;
    party_id: string | null;
    party_name: string | null;
  }>(
    `SELECT t.id, t.type, t.amount_minor, t.description, t.business_date,
            t.party_id, p.name AS party_name
     FROM transactions t
     LEFT JOIN parties p ON p.id = t.party_id AND p.business_id = t.business_id
     WHERE t.business_id = ? AND t.status <> 'draft'
     ORDER BY t.business_date DESC, t.created_at DESC
     LIMIT ?`,
    [businessId, limit],
  );
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    amountMinor: Number(row.amount_minor),
    description: row.description ?? "",
    date: row.business_date,
    partyId: row.party_id,
    partyName: row.party_name,
  }));
}

export async function recentFormDefaults(businessId: string, limit = 25): Promise<RecentDefaults> {
  const rows = await all<RecentRow>(
    `SELECT account_id, category_id, type, description
     FROM transactions
     WHERE business_id = ? AND status <> 'draft'
     ORDER BY occurred_at DESC
     LIMIT ?`,
    [businessId, limit],
  );

  const defaults: RecentDefaults = {
    accountId: null,
    categoryByKind: { income: null, expense: null },
    descriptions: [],
  };

  for (const row of rows) {
    if (!defaults.accountId && row.account_id) defaults.accountId = row.account_id;
    const incomeSide = row.type === "income" || row.type === "credit_sale";
    const expenseSide = row.type === "expense" || row.type === "credit_purchase";
    if (incomeSide && !defaults.categoryByKind.income && row.category_id) {
      defaults.categoryByKind.income = row.category_id;
    }
    if (expenseSide && !defaults.categoryByKind.expense && row.category_id) {
      defaults.categoryByKind.expense = row.category_id;
    }
  }

  defaults.descriptions = [
    ...new Set(rows.map((row) => (row.description ?? "").trim()).filter((value) => value.length > 1)),
  ].slice(0, 6);

  return defaults;
}
