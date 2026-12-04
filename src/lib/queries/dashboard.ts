import { all } from "../db";
import { addDays } from "../format";
import { getFinancialSummary } from "../finance/summary";
import { businessDate, DEFAULT_TIMEZONE } from "../timezone";
import { listAccounts, type AccountRow } from "./accounts";
import { listParties, type PartyRow } from "./parties";
import type { TxListRow } from "./transactions";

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
  topCustomers: PartyRow[];
  topSuppliers: PartyRow[];
}

export async function getDashboard(
  businessId: string,
  timeZone: string = DEFAULT_TIMEZONE,
): Promise<DashboardData> {
  // "Today" is the business's local date; the server may be a different day.
  const today = businessDate(new Date(), timeZone);
  const from = addDays(today, -29);
  const to = today;
  const finance = await getFinancialSummary(businessId, from, to);

  const accounts = await listAccounts(businessId, from, to);
  const cashMinor = accounts
    .filter((account) => account.kind === "cash")
    .reduce((sum, account) => sum + Number(account.balance_minor), 0);
  const bankMinor = accounts
    .filter((account) => account.kind !== "cash")
    .reduce((sum, account) => sum + Number(account.balance_minor), 0);

  const customers = await listParties(businessId, "customer");
  const suppliers = await listParties(businessId, "supplier");

  const recent = await all<TxListRow>(
    `SELECT t.id, t.ref, t.type, t.occurred_at, t.business_date, t.amount_minor, t.description,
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
    [businessId],
  );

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
    topCustomers: [...customers].sort((a, b) => b.ledger_net - a.ledger_net).slice(0, 3),
    topSuppliers: [...suppliers].sort((a, b) => a.ledger_net - b.ledger_net).slice(0, 3),
  };
}
