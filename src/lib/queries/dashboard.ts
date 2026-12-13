import "server-only";

import { readQueries } from "../db";
import { addDays } from "../format";
import { financialSummaryFromRows, financialSummaryQueries } from "../finance/summary";
import { businessDate, DEFAULT_TIMEZONE } from "../timezone";
import { accountsFromRows, accountsQueries, type AccountRow } from "./accounts";
import {
  openItemsFromRows,
  openItemsQuery,
  unappliedPaymentsFromRows,
  unappliedPaymentsQuery,
  type OpenItem,
} from "./outstanding";
import { partiesFromRows, partiesQuery, type PartyRow } from "./parties";
import type { TxListRow } from "./transactions";

/**
 * The handful of facts that deserve a person's attention today.
 *
 * Everything here is derived from what the ledger already knows. No item is
 * invented, and a figure that some evidence has not confirmed is reported as a
 * count to look at, never as money that has arrived.
 */
export interface AttentionItem {
  kind: "overdue" | "review" | "unapplied";
  count: number;
  valueMinor: number;
  bills?: Pick<OpenItem, "id" | "ref" | "party_name" | "remaining_minor" | "overdue_days">[];
}

export interface AttentionSummary {
  items: AttentionItem[];
  overdue: { count: number; valueMinor: number };
  needsReview: { count: number; valueMinor: number };
  unapplied: { count: number; valueMinor: number };
}

export interface DashboardData {
  from: string;
  to: string;
  /** Cash that moved. Not profit. */
  received: number;
  paid: number;
  net: number;
  /** Accrual figures. */
  incomeBooked: number;
  expenseBooked: number;
  profit: number;
  cashMinor: number;
  bankMinor: number;
  totalMinor: number;
  receivable: number;
  payable: number;
  customerAdvances: number;
  supplierAdvances: number;
  ownerContributions: number;
  ownerWithdrawals: number;
  transfers: number;
  customerCount: number;
  supplierCount: number;
  accounts: AccountRow[];
  recent: TxListRow[];
  monthEntries: number;
  verifiedEntries: number;
  verifiedValue: number;
  declaredClaims: number;
  unverifiedEntries: number;
  ledgerBalanced: boolean;
  /** Every entry this business has ever recorded, not only this month. */
  entryCountAll: number;
  /** Whether any account carries an opening balance the owner has set. */
  hasOpeningBalance: boolean;
  topCustomers: PartyRow[];
  topSuppliers: PartyRow[];
  /** What needs attention, in the order the overview should show it. */
  attention: AttentionSummary;
  overdueCustomers: number;
  overdueSuppliers: number;
}

export async function getDashboard(
  businessId: string,
  timeZone: string = DEFAULT_TIMEZONE,
): Promise<DashboardData> {
  // "Today" is the business's local date; the server may be a different day.
  const today = businessDate(new Date(), timeZone);
  const from = addDays(today, -29);
  const to = today;
  // One batch for everything the cover and the profit line need: the financial
  // summary (5 statements), the accounts (3), and both contact lists (2). These
  // ten reads are independent, so D1 evaluates them in one request instead of
  // five separate round trips.
  const summaryQueries = financialSummaryQueries(businessId, from, to);
  const accountQueries = accountsQueries(businessId, from, to);
  const firstWave = await readQueries({
    flows: summaryQueries.flows,
    partyNets: summaryQueries.partyNets,
    equity: summaryQueries.equity,
    ledger: summaryQueries.ledger,
    evidence: summaryQueries.evidence,
    accountBase: accountQueries.base,
    accountBalances: accountQueries.balances,
    accountFlows: accountQueries.flows,
    customers: partiesQuery(businessId, "customer"),
    suppliers: partiesQuery(businessId, "supplier"),
  });

  const finance = financialSummaryFromRows(firstWave, from, to);
  const accounts = accountsFromRows(
    firstWave.accountBase as unknown as Parameters<typeof accountsFromRows>[0],
    firstWave.accountBalances as unknown as Parameters<typeof accountsFromRows>[1],
    firstWave.accountFlows as unknown as Parameters<typeof accountsFromRows>[2],
  );
  const customers = partiesFromRows(firstWave.customers);
  const suppliers = partiesFromRows(firstWave.suppliers);

  const cashMinor = accounts
    .filter((account) => account.kind === "cash")
    .reduce((sum, account) => sum + Number(account.balance_minor), 0);
  const bankMinor = accounts
    .filter((account) => account.kind !== "cash")
    .reduce((sum, account) => sum + Number(account.balance_minor), 0);

  // A bill is overdue only when it still has a balance and its due date has
  // passed. Settled bills and bills with no due date are not "late".
  // The second batch: the open bills, the review count, the unapplied payments,
  // the all-time count and the recent postings. None of them depends on the
  // first wave or on each other.
  const secondWave = await readQueries({
    customerBills: openItemsQuery(businessId, "customer", to),
    supplierBills: openItemsQuery(businessId, "supplier", to),
    review: {
      params: [businessId],
      sql: `SELECT COUNT(*) AS count, COALESCE(SUM(amount_minor), 0) AS value
       FROM transactions
       WHERE business_id = ? AND status = 'posted'
         AND verification_status IN ('needs_review', 'unmatched', 'failed')`,
    },
    unapplied: unappliedPaymentsQuery(businessId, "customer"),
    entryCount: {
      params: [businessId],
      sql: `SELECT COUNT(*) AS count FROM transactions WHERE business_id = ?`,
    },
    recent: {
      params: [businessId],
      sql: `SELECT t.id, t.ref, t.type, t.occurred_at, t.business_date, t.amount_minor, t.description,
            t.method, t.status, t.verification_status, t.verification_authority, t.due_date,
            t.party_id, t.reference_no, t.notes,
            p.name AS party_name, a.name AS account_name, ca.name AS counter_account_name,
            c.name AS category_name
     FROM transactions t
     LEFT JOIN parties p ON p.id = t.party_id
     LEFT JOIN financial_accounts a ON a.id = t.account_id
     LEFT JOIN financial_accounts ca ON ca.id = t.counter_account_id
     LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.business_id = ?
     ORDER BY t.business_date DESC, t.occurred_at DESC, t.created_at DESC
     LIMIT 8`,
    },
  });

  const customerBills = openItemsFromRows("customer", to, secondWave.customerBills);
  const supplierBills = openItemsFromRows("supplier", to, secondWave.supplierBills);
  const reviewRow = secondWave.review[0] as { count: number; value: number } | undefined;
  const unapplied = unappliedPaymentsFromRows(secondWave.unapplied);
  const entryRow = secondWave.entryCount[0] as { count: number } | undefined;
  const recent = secondWave.recent as unknown as TxListRow[];

  const overdueBills = [...customerBills, ...supplierBills]
    .filter((bill) => bill.overdue_days > 0 && bill.remaining_minor > 0)
    .sort((a, b) => b.overdue_days - a.overdue_days);
  const overdueValue = overdueBills.reduce((sum, bill) => sum + bill.remaining_minor, 0);
  const needsReview = { count: Number(reviewRow?.count ?? 0), valueMinor: Number(reviewRow?.value ?? 0) };

  const attentionItems: AttentionItem[] = [];
  if (overdueBills.length > 0) {
    attentionItems.push({
      kind: "overdue",
      count: overdueBills.length,
      valueMinor: overdueValue,
      bills: overdueBills.slice(0, 3).map((bill) => ({
        id: bill.id,
        ref: bill.ref,
        party_name: bill.party_name,
        remaining_minor: bill.remaining_minor,
        overdue_days: bill.overdue_days,
      })),
    });
  }
  if (needsReview.count > 0) {
    attentionItems.push({ kind: "review", ...needsReview });
  }
  if (unapplied.totalMinor > 0) {
    attentionItems.push({
      kind: "unapplied",
      count: unapplied.payments.length,
      valueMinor: unapplied.totalMinor,
    });
  }

  return {
    from,
    to,
    received: finance.cashReceived,
    paid: finance.cashPaid,
    net: finance.netCashMovement,
    incomeBooked: finance.income,
    expenseBooked: finance.expenses,
    profit: finance.profit,
    cashMinor,
    bankMinor,
    totalMinor: cashMinor + bankMinor,
    receivable: finance.receivables,
    payable: finance.payables,
    customerAdvances: finance.customerAdvances,
    supplierAdvances: finance.supplierAdvances,
    ownerContributions: finance.ownerContributions,
    ownerWithdrawals: finance.ownerWithdrawals,
    transfers: finance.transfers,
    customerCount: customers.length,
    supplierCount: suppliers.length,
    accounts,
    recent,
    monthEntries: finance.entryCount,
    verifiedEntries: finance.evidence.authoritative.count,
    verifiedValue: finance.evidence.authoritative.valueMinor,
    declaredClaims: finance.evidence.declared.count,
    unverifiedEntries: finance.evidence.unverified.count,
    ledgerBalanced: finance.ledgerBalanced,
    entryCountAll: Number(entryRow?.count ?? 0),
    hasOpeningBalance: accounts.some((account) => Number(account.opening_balance_minor) !== 0),
    topCustomers: [...customers].sort((a, b) => b.ledger_net - a.ledger_net).slice(0, 3),
    topSuppliers: [...suppliers].sort((a, b) => a.ledger_net - b.ledger_net).slice(0, 3),
    attention: {
      items: attentionItems,
      overdue: { count: overdueBills.length, valueMinor: overdueValue },
      needsReview,
      unapplied: { count: unapplied.payments.length, valueMinor: unapplied.totalMinor },
    },
    overdueCustomers: customerBills.filter((bill) => bill.overdue_days > 0 && bill.remaining_minor > 0)
      .length,
    overdueSuppliers: supplierBills.filter((bill) => bill.overdue_days > 0 && bill.remaining_minor > 0)
      .length,
  };
}
