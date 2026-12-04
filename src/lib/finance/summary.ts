import { all, one } from "../db";
import { trustBreakdown, type TrustBreakdown } from "../verification";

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

export async function getFinancialSummary(
  businessId: string,
  from: string,
  to: string,
): Promise<FinancialSummary> {
  // `effective_type` lets a reversal be counted as the negative of whatever it
  // reversed, so the pair cancels instead of leaving a one-sided figure.
  const flows =
    (await one<FlowRow>(
      `WITH effective AS (
         SELECT t.id, t.amount_minor, t.type,
           CASE WHEN t.type = 'reversal'
             THEN (SELECT o.type FROM transactions o WHERE o.id = t.reverses_id)
             ELSE t.type END AS effective_type,
           CASE WHEN t.type = 'reversal' THEN -1 ELSE 1 END AS sign
         FROM transactions t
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
      [businessId, from, to],
    )) ?? {
      cash_received: 0,
      cash_paid: 0,
      income: 0,
      expenses: 0,
      transfers: 0,
      entries: 0,
    };

  // Balances come from journal lines, person by person, never from a net total
  // that could hide one person's advance inside another person's debt.
  const partyNets = (await all<PartyNetRow>(
    `SELECT p.kind, SUM(jl.debit_minor - jl.credit_minor) AS net
     FROM parties p
     JOIN journal_lines jl ON jl.ledger_account_id = p.ledger_account_id
     JOIN transactions t ON t.id = jl.transaction_id
     WHERE p.business_id = ? AND p.is_archived = 0
       AND t.status <> 'draft' AND t.business_date <= ?
     GROUP BY p.id
     ORDER BY p.kind, p.name`,
    [businessId, to],
  )).map((row) => ({ kind: row.kind, net: Number(row.net) }));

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

  const equity =
    (await one<{ contributions: number; withdrawals: number }>(
      `SELECT
         COALESCE(SUM(jl.credit_minor), 0) AS contributions,
         COALESCE(SUM(jl.debit_minor), 0) AS withdrawals
       FROM journal_lines jl
       JOIN transactions t ON t.id = jl.transaction_id
       JOIN ledger_accounts la ON la.id = jl.ledger_account_id
       WHERE jl.business_id = ? AND la.kind = 'equity' AND t.status <> 'draft'
         AND t.business_date BETWEEN ? AND ?`,
      [businessId, from, to],
    )) ?? { contributions: 0, withdrawals: 0 };

  const ledger =
    (await one<{ debit: number; credit: number }>(
      `SELECT COALESCE(SUM(debit_minor), 0) AS debit, COALESCE(SUM(credit_minor), 0) AS credit
       FROM journal_lines WHERE business_id = ?`,
      [businessId],
    )) ?? { debit: 0, credit: 0 };

  const cashReceived = Number(flows.cash_received);
  const cashPaid = Number(flows.cash_paid);
  const income = Number(flows.income);
  const expenses = Number(flows.expenses);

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
    ownerContributions: Number(equity.contributions),
    ownerWithdrawals: Number(equity.withdrawals),
    evidence: await trustBreakdown(businessId, from, to),
    entryCount: Number(flows.entries),
    ledgerBalanced: Number(ledger.debit) === Number(ledger.credit) && Number(ledger.debit) > 0,
    totalDebit: Number(ledger.debit),
    totalCredit: Number(ledger.credit),
  };
}
