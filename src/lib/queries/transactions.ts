import "server-only";

import { all, one, type ReadQuery, type SqlParam } from "../db";
import { PAYMENT_METHODS, VERIFICATION_STATUSES, isEditableTxType, isPaymentMethod, isVerificationStatus, type PaymentMethod, type TxType, type VerificationStatus } from "../domain";

export interface TxListRow {
  id: string;
  ref: string;
  type: TxType;
  occurred_at: string;
  business_date: string;
  amount_minor: number;
  description: string;
  method: PaymentMethod | null;
  status: string;
  verification_status: VerificationStatus;
  verification_authority: string;
  due_date: string | null;
  party_id: string | null;
  party_name: string | null;
  account_name: string | null;
  counter_account_name: string | null;
  category_name: string | null;
  reference_no: string | null;
  notes: string | null;
}

export interface TxFilters {
  q?: string;
  from?: string;
  to?: string;
  type?: string;
  method?: string;
  partyId?: string;
  accountId?: string;
  categoryId?: string;
  status?: string;
  verification?: string;
  minMinor?: number | null;
  maxMinor?: number | null;
  page?: number;
  pageSize?: number;
}

const LIST_SELECT = `
  SELECT t.id, t.ref, t.type, t.occurred_at, t.business_date, t.amount_minor, t.description,
         t.method, t.status, t.verification_status, t.verification_authority, t.due_date,
         t.party_id, t.reference_no, t.notes,
         p.name AS party_name, a.name AS account_name, ca.name AS counter_account_name,
         c.name AS category_name
  FROM transactions t
  LEFT JOIN parties p ON p.id = t.party_id
  LEFT JOIN financial_accounts a ON a.id = t.account_id
  LEFT JOIN financial_accounts ca ON ca.id = t.counter_account_id
  LEFT JOIN categories c ON c.id = t.category_id
`;

interface BuiltQuery {
  where: string;
  params: SqlParam[];
}

export function buildTxWhere(businessId: string, filters: TxFilters): BuiltQuery {
  const clauses: string[] = ["t.business_id = ?"];
  const params: SqlParam[] = [businessId];

  const q = filters.q?.trim();
  if (q) {
    const term = `%${q}%`;
    clauses.push(
      "(t.description LIKE ? OR t.notes LIKE ? OR t.reference_no LIKE ? OR t.ref LIKE ? OR p.name LIKE ? OR c.name LIKE ?)",
    );
    params.push(term, term, term, term, term, term);
  }
  if (filters.from) {
    clauses.push("t.business_date >= ?");
    params.push(filters.from);
  }
  if (filters.to) {
    clauses.push("t.business_date <= ?");
    params.push(filters.to);
  }
  if (filters.type && (isEditableTxType(filters.type) || filters.type === "reversal")) {
    clauses.push("t.type = ?");
    params.push(filters.type);
  }
  if (filters.method && isPaymentMethod(filters.method)) {
    clauses.push("t.method = ?");
    params.push(filters.method);
  }
  if (filters.partyId) {
    clauses.push("t.party_id = ?");
    params.push(filters.partyId);
  }
  if (filters.accountId) {
    clauses.push("(t.account_id = ? OR t.counter_account_id = ?)");
    params.push(filters.accountId, filters.accountId);
  }
  if (filters.categoryId) {
    clauses.push("t.category_id = ?");
    params.push(filters.categoryId);
  }
  if (filters.status === "posted" || filters.status === "reversed" || filters.status === "draft") {
    clauses.push("t.status = ?");
    params.push(filters.status);
  }
  if (filters.verification && isVerificationStatus(filters.verification)) {
    clauses.push("t.verification_status = ?");
    params.push(filters.verification);
  }
  if (typeof filters.minMinor === "number") {
    clauses.push("t.amount_minor >= ?");
    params.push(filters.minMinor);
  }
  if (typeof filters.maxMinor === "number") {
    clauses.push("t.amount_minor <= ?");
    params.push(filters.maxMinor);
  }

  return { where: `WHERE ${clauses.join(" AND ")}`, params };
}

export interface TxPage {
  rows: TxListRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * The count and the page of rows, as queries.
 *
 * Both are independent, so a screen can send them in one database batch with
 * its other reads instead of paying three round trips for one page.
 */
export function transactionsQueries(
  businessId: string,
  filters: TxFilters,
): { total: ReadQuery; rows: ReadQuery } {
  const pageSize = Math.min(Math.max(filters.pageSize ?? 25, 5), 100);
  const page = Math.max(filters.page ?? 1, 1);
  const { where, params } = buildTxWhere(businessId, filters);

  return {
    total: {
      params,
      sql: `SELECT COUNT(*) AS n FROM transactions t
       LEFT JOIN parties p ON p.id = t.party_id
       LEFT JOIN categories c ON c.id = t.category_id
       ${where}`,
    },
    rows: {
      params: [...params, pageSize, (page - 1) * pageSize],
      sql: `${LIST_SELECT} ${where}
     ORDER BY t.business_date DESC, t.occurred_at DESC, t.created_at DESC
     LIMIT ? OFFSET ?`,
    },
  };
}

/** Builds the page from the two row sets. No query runs here. */
export function transactionsPageFromRows(
  filters: TxFilters,
  totalRow: Record<string, unknown> | undefined,
  rows: Record<string, unknown>[],
): TxPage {
  return {
    rows: rows as unknown as TxListRow[],
    total: Number(totalRow?.n ?? 0),
    page: Math.max(filters.page ?? 1, 1),
    pageSize: Math.min(Math.max(filters.pageSize ?? 25, 5), 100),
  };
}

export async function listTransactions(
  businessId: string,
  filters: TxFilters,
): Promise<TxPage> {
  const queries = transactionsQueries(businessId, filters);
  const total = Number((await one<{ n: number }>(queries.total.sql, queries.total.params))?.n ?? 0);
  const rows = await all<TxListRow>(queries.rows.sql, queries.rows.params ?? []);
  return { rows, total, page: Math.max(filters.page ?? 1, 1), pageSize: Math.min(Math.max(filters.pageSize ?? 25, 5), 100) };
}

export async function listTransactionsForParty(
  businessId: string,
  partyId: string,
  limit = 200,
): Promise<TxListRow[]> {
  return all<TxListRow>(
    `${LIST_SELECT} WHERE t.business_id = ? AND t.party_id = ? ORDER BY t.business_date DESC, t.occurred_at DESC LIMIT ?`,
    [businessId, partyId, limit],
  );
}

export async function listTransactionsForAccount(
  businessId: string,
  accountId: string,
  limit = 200,
): Promise<TxListRow[]> {
  return all<TxListRow>(
    `${LIST_SELECT} WHERE t.business_id = ? AND (t.account_id = ? OR t.counter_account_id = ?)
     ORDER BY t.business_date DESC, t.occurred_at DESC LIMIT ?`,
    [businessId, accountId, accountId, limit],
  );
}

export interface TxDetail extends TxListRow {
  currency: string;
  verification_source: string;
  evidence_ref: string | null;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
  reverses_id: string | null;
  reversed_by_id: string | null;
  created_by_name: string | null;
  account_id: string | null;
  counter_account_id: string | null;
  category_id: string | null;
  party_kind: string | null;
  reversal_ref: string | null;
  reverses_ref: string | null;
}

export async function getTransaction(businessId: string, id: string): Promise<TxDetail | null> {
  return one<TxDetail>(
    `SELECT t.*, p.name AS party_name, p.kind AS party_kind, a.name AS account_name,
            ca.name AS counter_account_name, c.name AS category_name,
            u.name AS created_by_name,
            (SELECT r.ref FROM transactions r WHERE r.id = t.reversed_by_id) AS reversal_ref,
            (SELECT o.ref FROM transactions o WHERE o.id = t.reverses_id) AS reverses_ref
     FROM transactions t
     LEFT JOIN parties p ON p.id = t.party_id
     LEFT JOIN financial_accounts a ON a.id = t.account_id
     LEFT JOIN financial_accounts ca ON ca.id = t.counter_account_id
     LEFT JOIN categories c ON c.id = t.category_id
     LEFT JOIN users u ON u.id = t.created_by
     WHERE t.business_id = ? AND t.id = ?`,
    [businessId, id],
  );
}

export interface JournalLineRow {
  id: string;
  ledger_account_id: string;
  ledger_name: string;
  ledger_kind: string;
  debit_minor: number;
  credit_minor: number;
  memo: string | null;
}

export async function getLines(
  businessId: string,
  transactionId: string,
): Promise<JournalLineRow[]> {
  return all<JournalLineRow>(
    `SELECT jl.id, jl.ledger_account_id, jl.debit_minor, jl.credit_minor, jl.memo,
            la.name AS ledger_name, la.kind AS ledger_kind
     FROM journal_lines jl
     JOIN ledger_accounts la ON la.id = jl.ledger_account_id
     WHERE jl.business_id = ? AND jl.transaction_id = ?
     ORDER BY jl.debit_minor DESC, jl.credit_minor DESC`,
    [businessId, transactionId],
  );
}

export interface AttachmentRow {
  id: string;
  filename: string;
  mime: string;
  size_bytes: number;
  created_at: string;
}

export async function getAttachments(
  businessId: string,
  transactionId: string,
): Promise<AttachmentRow[]> {
  return all<AttachmentRow>(
    `SELECT id, filename, mime, size_bytes, created_at FROM attachments
     WHERE business_id = ? AND transaction_id = ? ORDER BY created_at`,
    [businessId, transactionId],
  );
}

export interface AuditRow {
  id: string;
  action: string;
  actor: string;
  actor_name: string;
  summary: string;
  detail_json: string | null;
  created_at: string;
}

export async function getAuditTrail(businessId: string, entityId: string): Promise<AuditRow[]> {
  return all<AuditRow>(
    `SELECT a.id, a.action, a.actor, COALESCE(u.name, a.actor) AS actor_name, a.summary,
            a.detail_json, a.created_at
     FROM audit_events a LEFT JOIN users u ON u.id = a.actor
     WHERE a.business_id = ? AND a.entity_id = ? ORDER BY a.created_at ASC`,
    [businessId, entityId],
  );
}

export interface VerificationEventRow {
  id: string;
  from_status: string;
  to_status: string;
  source: string;
  note: string | null;
  actor: string;
  created_at: string;
}

export async function getVerificationEvents(
  businessId: string,
  transactionId: string,
): Promise<VerificationEventRow[]> {
  return all<VerificationEventRow>(
    `SELECT id, from_status, to_status, source, note, actor, created_at FROM verification_events
     WHERE business_id = ? AND transaction_id = ? ORDER BY created_at ASC`,
    [businessId, transactionId],
  );
}

export async function categoriesInUse(businessId: string) {
  return all<{ id: string; name: string; kind: string }>(
    `SELECT id, name, kind FROM categories WHERE business_id = ? AND is_archived = 0 ORDER BY kind, name`,
    [businessId],
  );
}

export { PAYMENT_METHODS, VERIFICATION_STATUSES };
