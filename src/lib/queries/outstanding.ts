import "server-only";

import { all, newId, nowIso, one, readQueries, run, transaction, type ReadQuery } from "../db";
import { insertAudit } from "../db/events";

/**
 * Bill-level outstanding.
 *
 * A party balance says whether someone owes money. It does not say which bill
 * is unpaid, how much of it was settled, or whether it is overdue. Those facts
 * live in `payment_allocations`: a payment is only treated as settling a bill
 * when someone records the link and the amount.
 *
 * Nothing here creates, edits or removes a transaction. Allocations are a
 * settlement layer over the immutable ledger.
 */

export interface OpenItem {
  id: string;
  ref: string;
  type: "credit_sale" | "credit_purchase";
  party_id: string;
  party_name: string;
  business_date: string;
  due_date: string | null;
  description: string;
  amount_minor: number;
  /** Explicitly matched payments only. */
  allocated_minor: number;
  remaining_minor: number;
  settled: boolean;
  overdue_days: number;
  /** True when the ledger itself shows no balance left for this person. */
  party_ledger_outstanding: number;
}

export interface AllocationRow {
  id: string;
  payment_transaction_id: string;
  invoice_transaction_id: string;
  amount_minor: number;
  note: string | null;
  created_at: string;
  created_by: string;
  reversed_at: string | null;
  reversal_note: string | null;
}

function daysBetween(from: string, to: string): number {
  const start = new Date(`${from}T00:00:00Z`).getTime();
  const end = new Date(`${to}T00:00:00Z`).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.round((end - start) / 86_400_000);
}

/**
 * The open-bill read on its own, so a screen can send it in a database batch.
 * `party_net` and `allocated` are grouped once. The earlier version asked for
 * the same party balance and the same allocation total once per bill, which
 * meant reading every journal line of that person again for every bill they
 * had — the cost of the home screen grew with bills × lines.
 */
export function openItemsQuery(
  businessId: string,
  kind: "customer" | "supplier",
  asOf: string,
): ReadQuery {
  const invoiceType = kind === "customer" ? "credit_sale" : "credit_purchase";
  return {
    params: [businessId, businessId, invoiceType, asOf],
    sql: `WITH party_net AS (
       SELECT p.id AS party_id,
              COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS net
       FROM parties p
       LEFT JOIN journal_lines jl ON jl.ledger_account_id = p.ledger_account_id
       WHERE p.business_id = ? AND p.is_archived = 0
       GROUP BY p.id
     ),
     allocated AS (
       SELECT invoice_transaction_id, SUM(amount_minor) AS total
       FROM payment_allocations WHERE reversed_at IS NULL
       GROUP BY invoice_transaction_id
     )
     SELECT t.id, t.ref, t.type, t.party_id, p.name AS party_name, t.business_date,
            t.due_date, t.description, t.amount_minor,
            COALESCE(a.total, 0) AS allocated_minor,
            COALESCE(pn.net, 0) AS ledger_net
     FROM transactions t
     JOIN parties p ON p.id = t.party_id
     LEFT JOIN party_net pn ON pn.party_id = p.id
     LEFT JOIN allocated a ON a.invoice_transaction_id = t.id
     WHERE t.business_id = ? AND t.type = ? AND t.status = 'posted'
       AND t.business_date <= ?
     ORDER BY COALESCE(t.due_date, t.business_date), t.business_date, t.ref`,
  };
}

/** Maps the open-bill rows. No query runs here. */
export function openItemsFromRows(
  kind: "customer" | "supplier",
  asOf: string,
  rows: Record<string, unknown>[],
): OpenItem[] {
  return (rows as unknown as {
    id: string;
    ref: string;
    type: "credit_sale" | "credit_purchase";
    party_id: string;
    party_name: string;
    business_date: string;
    due_date: string | null;
    description: string;
    amount_minor: number;
    allocated_minor: number;
    ledger_net: number;
  }[]).map((row) => {
    const amount = Number(row.amount_minor);
    const allocated = Number(row.allocated_minor);
    const remaining = Math.max(amount - allocated, 0);
    const due = row.due_date;
    return {
      id: row.id,
      ref: row.ref,
      type: row.type,
      party_id: row.party_id,
      party_name: row.party_name,
      business_date: row.business_date,
      due_date: due,
      description: row.description,
      amount_minor: amount,
      allocated_minor: allocated,
      remaining_minor: remaining,
      settled: remaining === 0,
      overdue_days: due && remaining > 0 && due < asOf ? daysBetween(due, asOf) : 0,
      party_ledger_outstanding:
        kind === "customer"
          ? Math.max(Number(row.ledger_net), 0)
          : Math.max(-Number(row.ledger_net), 0),
    };
  });
}

export async function listOpenItems(
  businessId: string,
  kind: "customer" | "supplier",
  asOf: string,
): Promise<OpenItem[]> {
  const query = openItemsQuery(businessId, kind, asOf);
  const rows = await all(query.sql, query.params ?? []);
  return openItemsFromRows(kind, asOf, rows);
}

export async function getInvoiceSettlement(
  businessId: string,
  invoiceId: string,
): Promise<{
  invoice: {
    id: string;
    ref: string;
    party_id: string | null;
    type: string;
    business_date: string;
    due_date: string | null;
    amount_minor: number;
  };
  allocations: AllocationRow[];
  allocatedMinor: number;
  remainingMinor: number;
} | null> {
  const invoice = await one<{
    id: string;
    ref: string;
    party_id: string | null;
    type: string;
    business_date: string;
    due_date: string | null;
    amount_minor: number;
  }>(
    `SELECT id, ref, party_id, type, business_date, due_date, amount_minor
     FROM transactions WHERE id = ? AND business_id = ?`,
    [invoiceId, businessId],
  );
  if (!invoice) return null;

  const allocations = await all<AllocationRow>(
    `SELECT id, payment_transaction_id, invoice_transaction_id, amount_minor, note, created_at,
            created_by, reversed_at, reversal_note
     FROM payment_allocations
     WHERE business_id = ? AND invoice_transaction_id = ?
     ORDER BY created_at`,
    [businessId, invoiceId],
  );
  const allocatedMinor = allocations
    .filter((row) => !row.reversed_at)
    .reduce((sum, row) => sum + Number(row.amount_minor), 0);

  return {
    invoice,
    allocations,
    allocatedMinor,
    remainingMinor: Math.max(Number(invoice.amount_minor) - allocatedMinor, 0),
  };
}

export async function paymentAllocatedMinor(businessId: string, paymentId: string): Promise<number> {
  const row = await one<{ total: number }>(
    `SELECT COALESCE(SUM(amount_minor), 0) AS total FROM payment_allocations
     WHERE business_id = ? AND payment_transaction_id = ? AND reversed_at IS NULL`,
    [businessId, paymentId],
  );
  return Number(row?.total ?? 0);
}

export async function unappliedForParty(
  businessId: string,
  partyId: string,
  kind: "customer" | "supplier",
): Promise<number> {
  const paymentType = kind === "customer" ? "money_in" : "money_out";
  const row = await one<{ total: number }>(
    `SELECT COALESCE(SUM(remaining), 0) AS total FROM (
       SELECT t.amount_minor - COALESCE((
         SELECT SUM(pa.amount_minor) FROM payment_allocations pa
         WHERE pa.payment_transaction_id = t.id AND pa.reversed_at IS NULL
       ), 0) AS remaining
       FROM transactions t
       WHERE t.business_id = ? AND t.party_id = ? AND t.type = ? AND t.status = 'posted'
     ) WHERE remaining > 0`,
    [businessId, partyId, paymentType],
  );
  return Number(row?.total ?? 0);
}

/** Payments that have not been attached to any bill yet. Never assumed matched. */
export type UnappliedPayments = {
  totalMinor: number;
  payments: { id: string; ref: string; party_name: string; unapplied_minor: number }[];
};

/** The unapplied-payment read on its own, for a database batch. */
export function unappliedPaymentsQuery(
  businessId: string,
  kind: "customer" | "supplier",
): ReadQuery {
  const paymentType = kind === "customer" ? "money_in" : "money_out";
  return {
    params: [businessId, paymentType],
    sql: `SELECT t.id, t.ref, p.name AS party_name, t.amount_minor,
            COALESCE(alloc.total, 0) AS applied
     FROM transactions t
     LEFT JOIN parties p ON p.id = t.party_id
     LEFT JOIN (
       SELECT payment_transaction_id, SUM(amount_minor) AS total
       FROM payment_allocations WHERE reversed_at IS NULL
       GROUP BY payment_transaction_id
     ) alloc ON alloc.payment_transaction_id = t.id
     WHERE t.business_id = ? AND t.type = ? AND t.status = 'posted'
     ORDER BY t.business_date DESC`,
  };
}

/** Maps the unapplied rows. No query runs here. */
export function unappliedPaymentsFromRows(rows: Record<string, unknown>[]): UnappliedPayments {
  const payments = (rows as unknown as {
    id: string;
    ref: string;
    party_name: string | null;
    amount_minor: number;
    applied: number;
  }[])
    .map((row) => ({
      id: row.id,
      ref: row.ref,
      party_name: row.party_name ?? "",
      unapplied_minor: Math.max(Number(row.amount_minor) - Number(row.applied), 0),
    }))
    .filter((row) => row.unapplied_minor > 0);
  return {
    totalMinor: payments.reduce((sum, row) => sum + row.unapplied_minor, 0),
    payments,
  };
}

export async function unappliedPayments(
  businessId: string,
  kind: "customer" | "supplier",
): Promise<UnappliedPayments> {
  const rows = await readQueries({ payments: unappliedPaymentsQuery(businessId, kind) });
  return unappliedPaymentsFromRows(rows.payments);
}

/**
 * Link (part of) a payment to a bill.
 *
 * Deliberately strict: both entries must be posted, belong to this business,
 * share the same party, and be the right types for the direction of money.
 * The amount may not exceed either the payment's unapplied amount or the
 * bill's remaining balance.
 */
export async function allocatePayment(input: {
  businessId: string;
  paymentTransactionId: string;
  invoiceTransactionId: string;
  amountMinor: number;
  actor: string;
  note?: string;
}): Promise<
  | { ok: true; id: string }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_posted"
        | "wrong_type"
        | "party_mismatch"
        | "invalid_amount"
        | "exceeds_payment"
        | "exceeds_invoice";
    }
> {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    return { ok: false, reason: "invalid_amount" };
  }

  const payment = await one<{ type: string; status: string; party_id: string | null; amount_minor: number }>(
    `SELECT type, status, party_id, amount_minor FROM transactions
     WHERE id = ? AND business_id = ?`,
    [input.paymentTransactionId, input.businessId],
  );
  const invoice = await one<{ type: string; status: string; party_id: string | null; amount_minor: number }>(
    `SELECT type, status, party_id, amount_minor FROM transactions
     WHERE id = ? AND business_id = ?`,
    [input.invoiceTransactionId, input.businessId],
  );
  if (!payment || !invoice) return { ok: false, reason: "not_found" };
  if (payment.status !== "posted" || invoice.status !== "posted") {
    return { ok: false, reason: "not_posted" };
  }

  const customerFlow = payment.type === "money_in" && invoice.type === "credit_sale";
  const supplierFlow = payment.type === "money_out" && invoice.type === "credit_purchase";
  if (!customerFlow && !supplierFlow) return { ok: false, reason: "wrong_type" };
  if (!payment.party_id || !invoice.party_id || payment.party_id !== invoice.party_id) {
    return { ok: false, reason: "party_mismatch" };
  }

  const paymentAvailable =
    Number(payment.amount_minor) -
    (await paymentAllocatedMinor(input.businessId, input.paymentTransactionId));
  if (input.amountMinor > paymentAvailable) return { ok: false, reason: "exceeds_payment" };

  const invoiceSettlement = await getInvoiceSettlement(input.businessId, input.invoiceTransactionId);
  if (!invoiceSettlement || input.amountMinor > invoiceSettlement.remainingMinor) {
    return { ok: false, reason: "exceeds_invoice" };
  }

  return transaction(() => {
    const id = newId();
    run(
      `INSERT INTO payment_allocations
         (id, business_id, payment_transaction_id, invoice_transaction_id, amount_minor, note,
          created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.businessId,
        input.paymentTransactionId,
        input.invoiceTransactionId,
        input.amountMinor,
        input.note?.trim() || null,
        nowIso(),
        input.actor,
      ],
    );
    void insertAudit(
      input.businessId,
      "transaction",
      input.invoiceTransactionId,
      "allocation_recorded",
      input.actor,
      `Settled ${(input.amountMinor / 100).toFixed(2)} against the bill`,
      {
        allocationId: id,
        paymentTransactionId: input.paymentTransactionId,
        amountMinor: input.amountMinor,
      },
    );
    return { ok: true as const, id };
  });
}

/** Undo a settlement link. The ledger entries themselves are untouched. */
export async function reverseAllocation(input: {
  businessId: string;
  allocationId: string;
  actor: string;
  reason?: string;
}): Promise<{ ok: boolean }> {
  const existing = await one<{ id: string; invoice_transaction_id: string; amount_minor: number }>(
    `SELECT id, invoice_transaction_id, amount_minor FROM payment_allocations
     WHERE id = ? AND business_id = ? AND reversed_at IS NULL`,
    [input.allocationId, input.businessId],
  );
  if (!existing) return { ok: false };

  transaction(() => {
    run(
      `UPDATE payment_allocations SET reversed_at = ?, reversed_by = ?, reversal_note = ?
       WHERE id = ? AND business_id = ?`,
      [nowIso(), input.actor, input.reason?.trim() || null, input.allocationId, input.businessId],
    );
    void insertAudit(
      input.businessId,
      "transaction",
      existing.invoice_transaction_id,
      "allocation_reversed",
      input.actor,
      `Settlement of ${(Number(existing.amount_minor) / 100).toFixed(2)} was undone`,
      { allocationId: existing.id, reason: input.reason?.trim() || null },
    );
  });
  return { ok: true };
}
