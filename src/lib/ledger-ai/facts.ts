/**
 * The verified facts behind one Ledger AI answer.
 *
 * Every figure here comes from the ledger through the existing read models, or
 * from a query that filters on `business_id` first. The model never queries the
 * database and never receives a row it did not need: it receives this object,
 * which holds totals, a few names and a few bill references.
 *
 * Amounts stay in integer paise until they are formatted for speech or text.
 */

import "server-only";

import { all, readQueries } from "../db";
import { getFinancialSummary } from "../finance/summary";
import { getDashboard } from "../queries/dashboard";
import { openItemsFromRows, openItemsQuery } from "../queries/outstanding";
import { partiesFromRows, partiesQuery, type PartyRow } from "../queries/parties";
import type { LedgerIntent } from "./intent";
import type { DateRange } from "./period";

export interface NamedAmount {
  name: string;
  minor: number;
}

export interface PendingBill {
  party: string;
  minor: number;
  dueDate: string | null;
  overdueDays: number;
}

export interface PreviousFacts {
  range: DateRange;
  received: number;
  paid: number;
  net: number;
  profit: number;
  entries: number;
}

export interface FactSet {
  range: DateRange;
  received: number;
  paid: number;
  net: number;
  income: number;
  expenses: number;
  profit: number;
  receivables: number;
  payables: number;
  customerAdvances: number;
  supplierAdvances: number;
  entries: number;
  /** True when the business has no entry at all, so "no data" is honest. */
  empty: boolean;
  topCustomers: NamedAmount[];
  topSuppliers: NamedAmount[];
  topExpenses: NamedAmount[];
  pending: { bills: PendingBill[]; totalMinor: number; overdueCount: number };
  balances: { cashMinor: number; bankMinor: number; totalMinor: number } | null;
  previous: PreviousFacts | null;
}

function ranking(parties: PartyRow[], side: "customer" | "supplier"): NamedAmount[] {
  const rows = parties
    .map((party) => ({
      name: party.name,
      minor: side === "customer" ? Math.max(party.receivable_net, 0) : Math.max(-party.payable_net, 0),
    }))
    .filter((row) => row.minor > 0)
    .sort((a, b) => b.minor - a.minor);
  return rows.slice(0, 5);
}

async function expenseRanking(input: {
  businessId: string;
  range: DateRange;
}): Promise<NamedAmount[]> {
  const rows = await all<{ name: string; minor: number }>(
    `SELECT COALESCE(c.name, 'Uncategorised') AS name,
            COALESCE(SUM(t.amount_minor), 0) AS minor
     FROM transactions t
     LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.business_id = ? AND t.status = 'posted' AND t.type = 'expense'
       AND t.business_date BETWEEN ? AND ?
     GROUP BY COALESCE(c.name, 'Uncategorised')
     ORDER BY minor DESC
     LIMIT 5`,
    [input.businessId, input.range.from, input.range.to],
  );
  return rows
    .map((row) => ({ name: row.name, minor: Number(row.minor) }))
    .filter((row) => row.minor > 0);
}

export async function collectFacts(input: {
  businessId: string;
  timeZone: string;
  today: string;
  intent: LedgerIntent;
  range: DateRange;
  previousRange: DateRange | null;
}): Promise<FactSet> {
  const wantsBalances = input.intent === "balances" || input.intent === "summary";
  const wantsPeople =
    input.intent === "receivable" ||
    input.intent === "payable" ||
    input.intent === "summary" ||
    input.intent === "compare" ||
    input.intent === "pending";
  const wantsExpenses = input.intent === "biggest_expenses" || input.intent === "summary";
  const wantsPending = input.intent === "pending" || input.intent === "summary";

  const [summary, previous, people, bills, expenses, dashboard] = await Promise.all([
    getFinancialSummary(input.businessId, input.range.from, input.range.to),
    input.previousRange
      ? getFinancialSummary(input.businessId, input.previousRange.from, input.previousRange.to)
      : Promise.resolve(null),
    wantsPeople
      ? readQueries({
          customers: partiesQuery(input.businessId, "customer"),
          suppliers: partiesQuery(input.businessId, "supplier"),
        })
      : Promise.resolve(null),
    wantsPending
      ? readQueries({
          customerBills: openItemsQuery(input.businessId, "customer", input.today),
          supplierBills: openItemsQuery(input.businessId, "supplier", input.today),
        })
      : Promise.resolve(null),
    wantsExpenses
      ? expenseRanking({ businessId: input.businessId, range: input.range })
      : Promise.resolve([]),
    wantsBalances ? getDashboard(input.businessId, input.timeZone) : Promise.resolve(null),
  ]);

  const customers = people ? partiesFromRows(people.customers) : [];
  const suppliers = people ? partiesFromRows(people.suppliers) : [];

  const openBills = bills
    ? [
        ...openItemsFromRows("customer", input.today, bills.customerBills),
        ...openItemsFromRows("supplier", input.today, bills.supplierBills),
      ]
        .filter((bill) => bill.remaining_minor > 0)
        .sort((a, b) => b.remaining_minor - a.remaining_minor)
    : [];

  return {
    range: input.range,
    received: summary.cashReceived,
    paid: summary.cashPaid,
    net: summary.netCashMovement,
    income: summary.income,
    expenses: summary.expenses,
    profit: summary.profit,
    receivables: summary.receivables,
    payables: summary.payables,
    customerAdvances: summary.customerAdvances,
    supplierAdvances: summary.supplierAdvances,
    entries: summary.entryCount,
    empty: summary.entryCount === 0,
    topCustomers: ranking(customers, "customer"),
    topSuppliers: ranking(suppliers, "supplier"),
    topExpenses: expenses,
    pending: {
      bills: openBills.slice(0, 5).map((bill) => ({
        party: bill.party_name,
        minor: bill.remaining_minor,
        dueDate: bill.due_date,
        overdueDays: bill.overdue_days,
      })),
      totalMinor: openBills.reduce((sum, bill) => sum + bill.remaining_minor, 0),
      overdueCount: openBills.filter((bill) => bill.overdue_days > 0).length,
    },
    balances: dashboard
      ? {
          cashMinor: dashboard.cashMinor,
          bankMinor: dashboard.bankMinor,
          totalMinor: dashboard.totalMinor,
        }
      : null,
    previous:
      previous && input.previousRange
        ? {
            range: input.previousRange,
            received: previous.cashReceived,
            paid: previous.cashPaid,
            net: previous.netCashMovement,
            profit: previous.profit,
            entries: previous.entryCount,
          }
        : null,
  };
}
