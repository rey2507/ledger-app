import "server-only";

import { readQueries } from "../db";
import {
  financialSummaryFromRows,
  financialSummaryQueries,
  type FinancialSummary,
} from "../finance/summary";
import { addDays, endOfMonth, isoDate, startOfMonth } from "../format";
import { businessDate, DEFAULT_TIMEZONE } from "../timezone";
import { accountsFromRows, accountsQueries, type AccountRow } from "./accounts";
import { outstandingOf, partiesFromRows, partiesQuery, type PartyRow } from "./parties";

export type PeriodKind = "day" | "week" | "month" | "last_month" | "30d" | "custom";

export interface ReportRange {
  from: string;
  to: string;
  period: PeriodKind;
  groupBy: "day" | "month";
  days: number;
}

function isValidDate(value: string | undefined): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(`${value}T00:00:00`).getTime());
}

function mondayOf(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return isoDate(d);
}

export function resolveRange(
  params: {
    period?: string;
    anchor?: string;
    from?: string;
    to?: string;
  },
  timeZone: string = DEFAULT_TIMEZONE,
): ReportRange {
  const anchor = isValidDate(params.anchor) ? params.anchor : businessDate(new Date(), timeZone);
  const period: PeriodKind = (
    ["day", "week", "month", "last_month", "30d", "custom"] as const
  ).includes((params.period ?? "") as PeriodKind)
    ? (params.period as PeriodKind)
    : "30d";

  let from = anchor;
  let to = anchor;

  if (period === "day") {
    from = anchor;
    to = anchor;
  } else if (period === "week") {
    from = mondayOf(anchor);
    to = addDays(from, 6);
  } else if (period === "month") {
    from = startOfMonth(anchor);
    to = endOfMonth(anchor);
  } else if (period === "last_month") {
    const first = startOfMonth(anchor);
    const previous = addDays(first, -1);
    from = startOfMonth(previous);
    to = endOfMonth(previous);
  } else if (period === "custom") {
    from = isValidDate(params.from) ? params.from : startOfMonth(anchor);
    to = isValidDate(params.to) ? params.to : anchor;
    if (from > to) [from, to] = [to, from];
  } else {
    to = anchor;
    from = addDays(anchor, -29);
  }

  const days =
    Math.round(
      (new Date(`${to}T00:00:00`).getTime() - new Date(`${from}T00:00:00`).getTime()) / 86_400_000,
    ) + 1;

  return { from, to, period, groupBy: days > 62 ? "month" : "day", days };
}

export interface TrendPoint {
  bucket: string;
  inMinor: number;
  outMinor: number;
  entries: number;
}

export interface CategorySlice {
  id: string;
  name: string;
  kind: "income" | "expense";
  total: number;
  entries: number;
}

export interface MethodSlice {
  method: string;
  inMinor: number;
  outMinor: number;
  entries: number;
}

export interface ReportData {
  range: ReportRange;
  received: number;
  paid: number;
  net: number;
  incomeBooked: number;
  expenseBooked: number;
  profit: number;
  entries: number;
  transferTotal: number;
  customerAdvances: number;
  supplierAdvances: number;
  verifiedValue: number;
  declaredClaims: number;
  ledgerBalanced: boolean;
  summary: FinancialSummary;
  trend: TrendPoint[];
  categories: CategorySlice[];
  methods: MethodSlice[];
  accounts: AccountRow[];
  customers: PartyRow[];
  suppliers: PartyRow[];
}

function fillBuckets(range: ReportRange): TrendPoint[] {
  const buckets: TrendPoint[] = [];
  if (range.groupBy === "month") {
    const [startYear, startMonth] = range.from.split("-").map(Number);
    const [endYear, endMonth] = range.to.split("-").map(Number);
    let year = startYear;
    let month = startMonth;
    while (year < endYear || (year === endYear && month <= endMonth)) {
      buckets.push({
        bucket: `${year}-${String(month).padStart(2, "0")}`,
        inMinor: 0,
        outMinor: 0,
        entries: 0,
      });
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
  } else {
    let cursor = range.from;
    while (cursor <= range.to) {
      buckets.push({ bucket: cursor, inMinor: 0, outMinor: 0, entries: 0 });
      cursor = addDays(cursor, 1);
    }
  }
  return buckets;
}

export async function getReport(businessId: string, range: ReportRange): Promise<ReportData> {
  const bucketExpr = range.groupBy === "month" ? "substr(t.business_date, 1, 7)" : "t.business_date";

  // Every read this screen needs, in one database request.
  //
  // Before Phase 1 this was thirteen statements in a row: the five of the
  // financial summary, then the trend, the categories, the methods, the account
  // list, and both contact lists. None of them uses another's result, so D1 can
  // evaluate all thirteen in one batch and the screen waits once.
  const summaryQueries = financialSummaryQueries(businessId, range.from, range.to);
  const accountQueries = accountsQueries(businessId, range.from, range.to);
  const joined = await readQueries({
    flows: summaryQueries.flows,
    partyNets: summaryQueries.partyNets,
    equity: summaryQueries.equity,
    ledger: summaryQueries.ledger,
    evidence: summaryQueries.evidence,
    trend: {
      params: [businessId, range.from, range.to],
      sql: `WITH effective AS (
       SELECT t.business_date, t.amount_minor,
         CASE WHEN t.type = 'reversal'
           THEN (SELECT o.type FROM transactions o WHERE o.id = t.reverses_id)
           ELSE t.type END AS effective_type,
         CASE WHEN t.type = 'reversal' THEN -1 ELSE 1 END AS sign
       FROM transactions t
       WHERE t.business_id = ? AND t.business_date BETWEEN ? AND ? AND t.status <> 'draft'
     )
     SELECT ${bucketExpr.replace("t.", "")} AS bucket,
       COALESCE(SUM(CASE WHEN effective_type IN ('money_in','income') THEN amount_minor * sign END),0) AS in_minor,
       COALESCE(SUM(CASE WHEN effective_type IN ('money_out','expense') THEN amount_minor * sign END),0) AS out_minor,
       COUNT(*) AS entries
     FROM effective
     GROUP BY bucket ORDER BY bucket`,
    },
    categories: {
      params: [businessId, range.from, range.to],
      sql: `SELECT c.id, c.name, c.kind, SUM(t.amount_minor * sign) AS total, COUNT(*) AS entries
     FROM (
       SELECT t.id, t.category_id, t.amount_minor,
         CASE WHEN t.type = 'reversal'
           THEN (SELECT o.type FROM transactions o WHERE o.id = t.reverses_id)
           ELSE t.type END AS effective_type,
         CASE WHEN t.type = 'reversal' THEN -1 ELSE 1 END AS sign
       FROM transactions t
       WHERE t.business_id = ? AND t.business_date BETWEEN ? AND ? AND t.status <> 'draft'
     ) t
     JOIN categories c ON c.id = t.category_id
     WHERE t.effective_type IN ('income','expense','credit_sale','credit_purchase')
     GROUP BY c.id
     HAVING total <> 0
     ORDER BY total DESC`,
    },
    methods: {
      params: [businessId, range.from, range.to],
      sql: `WITH effective AS (
       SELECT t.method, t.amount_minor,
         CASE WHEN t.type = 'reversal'
           THEN (SELECT o.type FROM transactions o WHERE o.id = t.reverses_id)
           ELSE t.type END AS effective_type,
         CASE WHEN t.type = 'reversal' THEN -1 ELSE 1 END AS sign
       FROM transactions t
       WHERE t.business_id = ? AND t.business_date BETWEEN ? AND ? AND t.status <> 'draft'
     )
     SELECT COALESCE(method, 'other') AS method,
       COALESCE(SUM(CASE WHEN effective_type IN ('money_in','income') THEN amount_minor * sign END),0) AS inMinor,
       COALESCE(SUM(CASE WHEN effective_type IN ('money_out','expense') THEN amount_minor * sign END),0) AS outMinor,
       COUNT(*) AS entries
     FROM effective
     WHERE effective_type <> 'transfer'
     GROUP BY method ORDER BY (inMinor + outMinor) DESC`,
    },
    accountBase: accountQueries.base,
    accountBalances: accountQueries.balances,
    accountFlows: accountQueries.flows,
    customers: partiesQuery(businessId, "customer"),
    suppliers: partiesQuery(businessId, "supplier"),
  });

  const summary = financialSummaryFromRows(joined, range.from, range.to);

  const rawTrend = joined.trend as unknown as {
    bucket: string;
    in_minor: number;
    out_minor: number;
    entries: number;
  }[];

  const trend = fillBuckets(range).map((point) => {
    const match = rawTrend.find((row) => row.bucket === point.bucket);
    return match
      ? {
          bucket: point.bucket,
          inMinor: Number(match.in_minor),
          outMinor: Number(match.out_minor),
          entries: Number(match.entries),
        }
      : point;
  });

  const categories = (joined.categories as unknown as CategorySlice[]).map((row) => ({
    ...row,
    total: Number(row.total),
    entries: Number(row.entries),
  }));

  const methods = (joined.methods as unknown as MethodSlice[]).map((row) => ({
    method: String(row.method),
    inMinor: Number(row.inMinor),
    outMinor: Number(row.outMinor),
    entries: Number(row.entries),
  }));

  const accounts = accountsFromRows(
    joined.accountBase as unknown as Parameters<typeof accountsFromRows>[0],
    joined.accountBalances as unknown as Parameters<typeof accountsFromRows>[1],
    joined.accountFlows as unknown as Parameters<typeof accountsFromRows>[2],
  );
  const customers = partiesFromRows(joined.customers)
    .filter((party) => outstandingOf(party) > 0)
    .sort((a, b) => outstandingOf(b) - outstandingOf(a));
  const suppliers = partiesFromRows(joined.suppliers)
    .filter((party) => outstandingOf(party) > 0)
    .sort((a, b) => outstandingOf(b) - outstandingOf(a));

  return {
    range,
    received: summary.cashReceived,
    paid: summary.cashPaid,
    net: summary.netCashMovement,
    incomeBooked: summary.income,
    expenseBooked: summary.expenses,
    profit: summary.profit,
    entries: summary.entryCount,
    transferTotal: summary.transfers,
    customerAdvances: summary.customerAdvances,
    supplierAdvances: summary.supplierAdvances,
    verifiedValue: summary.evidence.authoritative.valueMinor,
    declaredClaims: summary.evidence.declared.count,
    ledgerBalanced: summary.ledgerBalanced,
    summary,
    trend,
    categories,
    methods,
    accounts,
    customers,
    suppliers,
  };
}

export function reportLink(
  range: ReportRange,
  params: Record<string, string | undefined> = {},
): string {
  const search = new URLSearchParams();
  search.set("from", range.from);
  search.set("to", range.to);
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  return `/transactions?${search.toString()}`;
}
