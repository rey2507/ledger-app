import { readQueries, type ReadQuery } from "../db";
import { trustBreakdownFromRow, trustBreakdownQuery, type TrustBreakdown } from "../verification";

/**
 * One financial read model, built from journal lines and transaction facts.
 *
 * Rules:
 * - integer paise only; no float arithmetic on money.
 * - a reversal is the opposite of the entry it reverses, so a reversed pair
 *   nets to zero. Both halves are read; neither is hidden.
 * - profit is accrual (income earned − expenses incurred). Cash movement is a
 *   separate figure and is never labelled profit.
 * - advances are balances on a person's ledger account, never income or expense.
 */

export interface FinancialSummary {
  from: string;
  to: string;
  /** Cash that moved, excluding transfers between the business's own accounts. */
  cashReceived: number;
  cashPaid: number;
  netCashMovement: number;
  /** Accrual figures. */
  income: number;
  expenses: number;
  profit: number;
  /** Positions as of `to`. */
  receivables: number;
  payables: number;
  customerAdvances: number;
  supplierAdvances: number;
  /** Informational flows. */
  transfers: number;
  ownerContributions: number;
  ownerWithdrawals: number;
  /** Evidence quality for the period. */
  evidence: TrustBreakdown;
  entryCount: number;
  /** Whole-ledger invariant: total debits equal total credits. */
  ledgerBalanced: boolean;
  totalDebit: number;
  totalCredit: number;
}

interface FlowRow {
  cash_received: number;
  cash_paid: number;
  income: number;
  expenses: number;
  transfers: number;
  entries: number;
}

interface PartyNetRow {
  kind: "customer" | "supplier";
  net: number;
}

/**
 * The five reads this summary needs, as plain queries.
 *
 * They are independent: none uses a value another returns. Exposing them lets
 * the home screen and the reports screen send them in the same database batch
 * as their other reads, so the whole screen waits once instead of five times.
 */
export function financialSummaryQueries(
  businessId: string,
  from: string,
  to: string,
): Record<"flows" | "partyNets" | "equity" | "ledger" | "evidence", ReadQuery> {
  return {
    // `effective_type` lets a reversal be counted as the negative of whatever it
    // reversed, so the pair cancels instead of leaving a one-sided figure.
    flows: {
      params: [businessId, from, to],
      sql: `WITH effective AS (
         SELECT t.id, t.amount_minor, t.type,
           CASE WHEN t.type = 'reversal' THEN o.type ELSE t.type END AS effective_type,
           CASE WHEN t.type = 'reversal' THEN -1 ELSE 1 END AS sign
         FROM transactions t
         LEFT JOIN transactions o ON o.id = t.reverses_id
         WHERE t.business_id = ? AND t.status <> 'draft'
           AND t.business_date BETWEEN ? AND ?
       )
       SELECT
         COALESCE(SUM(CASE WHEN effective_type IN ('money_in','income') THEN amount_minor * sign END), 0) AS cash_received,
         COALESCE(SUM(CASE WHEN effective_type IN ('money_out','expense') THEN amount_minor * sign END), 0) AS cash_paid,
         COALESCE(SUM(CASE WHEN effective_type IN ('income','credit_sale') THEN amount_minor * sign END), 0) AS income,
         COALESCE(SUM(CASE WHEN effective_type IN ('expense','credit_purchase') THEN amount_minor * sign END), 0) AS expenses,
         COALESCE(SUM(CASE WHEN type = 'transfer' THEN amount_minor END), 0) AS transfers,
         COUNT(*) AS entries
       FROM effective`,
    },
    // Balances come from journal lines, person by person, never from a net
    // total that could hide one person's advance inside another person's debt.
    partyNets: {
      params: [businessId, businessId, businessId, to],
      sql: `WITH sides AS (
         SELECT pa.party_id AS party_id, pa.side AS side, pa.ledger_account_id AS ledger_account_id
         FROM party_accounts pa WHERE pa.business_id = ?
         UNION
         SELECT p.id, p.kind, p.ledger_account_id
         FROM parties p WHERE p.business_id = ? AND p.is_archived = 0
       )
       SELECT s.side AS kind, SUM(jl.debit_minor - jl.credit_minor) AS net
       FROM sides s
       JOIN parties p ON p.id = s.party_id
       JOIN journal_lines jl ON jl.ledger_account_id = s.ledger_account_id
       JOIN transactions t ON t.id = jl.transaction_id
       WHERE p.business_id = ? AND p.is_archived = 0
         AND t.status <> 'draft' AND t.business_date <= ?
       GROUP BY s.party_id, s.side
       ORDER BY s.side`,
    },
    equity: {
      params: [businessId, from, to],
      sql: `SELECT
         COALESCE(SUM(jl.credit_minor), 0) AS contributions,
         COALESCE(SUM(jl.debit_minor), 0) AS withdrawals
       FROM journal_lines jl
       JOIN transactions t ON t.id = jl.transaction_id
       JOIN ledger_accounts la ON la.id = jl.ledger_account_id
       WHERE jl.business_id = ? AND la.kind = 'equity' AND t.status <> 'draft'
         AND t.business_date BETWEEN ? AND ?`,
    },
    ledger: {
      params: [businessId],
      sql: `SELECT COALESCE(SUM(debit_minor), 0) AS debit, COALESCE(SUM(credit_minor), 0) AS credit
       FROM journal_lines WHERE business_id = ?`,
    },
    evidence: trustBreakdownQuery(businessId, from, to),
  };
}

/** Builds the summary from the five row sets. No query runs here. */
export function financialSummaryFromRows(
  rows: {
    flows?: Record<string, unknown>[];
    partyNets?: Record<string, unknown>[];
    equity?: Record<string, unknown>[];
    ledger?: Record<string, unknown>[];
    evidence?: Record<string, unknown>[];
  },
  from: string,
  to: string,
): FinancialSummary {
  const flow = rows.flows?.[0];
  const flows: FlowRow = {
    cash_received: Number(flow?.cash_received ?? 0),
    cash_paid: Number(flow?.cash_paid ?? 0),
    income: Number(flow?.income ?? 0),
    expenses: Number(flow?.expenses ?? 0),
    transfers: Number(flow?.transfers ?? 0),
    entries: Number(flow?.entries ?? 0),
  };

  const partyNets = (rows.partyNets ?? []).map((row) => ({
    kind: row.kind as PartyNetRow["kind"],
    net: Number(row.net ?? 0),
  }));

  const equityRow = rows.equity?.[0];
  const equity = {
    contributions: Number(equityRow?.contributions ?? 0),
    withdrawals: Number(equityRow?.withdrawals ?? 0),
  };
  const ledgerRow = rows.ledger?.[0];
  const ledger = {
    debit: Number(ledgerRow?.debit ?? 0),
    credit: Number(ledgerRow?.credit ?? 0),
  };

  const cashReceived = Number(flows.cash_received);
  const cashPaid = Number(flows.cash_paid);
  const income = Number(flows.income);
  const expenses = Number(flows.expenses);

  const receivables = partyNets
    .filter((row) => row.kind === "customer")
    .reduce((sum, row) => sum + Math.max(row.net, 0), 0);
  const customerAdvances = partyNets
    .filter((row) => row.kind === "customer")
    .reduce((sum, row) => sum + Math.max(-row.net, 0), 0);
  const payables = partyNets
    .filter((row) => row.kind === "supplier")
    .reduce((sum, row) => sum + Math.max(-row.net, 0), 0);
  const supplierAdvances = partyNets
    .filter((row) => row.kind === "supplier")
    .reduce((sum, row) => sum + Math.max(row.net, 0), 0);

  return {
    from,
    to,
    cashReceived,
    cashPaid,
    netCashMovement: cashReceived - cashPaid,
    income,
    expenses,
    profit: income - expenses,
    receivables,
    payables,
    customerAdvances,
    supplierAdvances,
    transfers: Number(flows.transfers),
    ownerContributions: equity.contributions,
    ownerWithdrawals: equity.withdrawals,
    evidence: trustBreakdownFromRow(rows.evidence?.[0]),
    entryCount: Number(flows.entries),
    ledgerBalanced: Number(ledger.debit) === Number(ledger.credit) && Number(ledger.debit) > 0,
    totalDebit: Number(ledger.debit),
    totalCredit: Number(ledger.credit),
  };
}

/**
 * One financial read model, built from journal lines and transaction facts.
 *
 * The five reads go to the database together: one round trip, one snapshot,
 * the same five statements as before.
 */
export async function getFinancialSummary(
  businessId: string,
  from: string,
  to: string,
): Promise<FinancialSummary> {
  const rows = await readQueries(financialSummaryQueries(businessId, from, to));
  return financialSummaryFromRows(rows, from, to);
}

