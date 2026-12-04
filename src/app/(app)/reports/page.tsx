import Link from "next/link";
import { Icon } from "@/components/icons";
import { EmptyState, PageHeader, Panel, StatStrip } from "@/components/ui";
import { METHOD_LABELS, type PaymentMethod } from "@/lib/domain";
import { formatDate, getTranslator, type DictKey } from "@/lib/i18n";
import { businessDate } from "@/lib/timezone";
import { formatMoney } from "@/lib/money";
import {
  getReport,
  reportLink,
  resolveRange,
  type PeriodKind,
} from "@/lib/queries/reports";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";

const PERIODS: PeriodKind[] = ["30d", "month", "last_month", "week", "day", "custom"];

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business } = await requireWorkspace();
  const get = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");

  const today = businessDate(new Date(), business.timezone);
  const range = resolveRange(
    {
      period: get("period"),
      anchor: get("anchor"),
      from: get("from"),
      to: get("to"),
    },
    business.timezone,
  );
  const report = await getReport(business.id, range);

  const periodLabel = (period: PeriodKind) =>
    ({
      "30d": t("report.last30"),
      month: t("report.monthly"),
      last_month: t("report.lastMonth"),
      week: t("report.weekly"),
      day: t("report.daily"),
      custom: t("report.custom"),
    })[period];

  const maxTrend = Math.max(
    1,
    ...report.trend.flatMap((point) => [point.inMinor, point.outMinor]),
  );
  const incomeCategories = report.categories.filter((row) => row.kind === "income");
  const expenseCategories = report.categories.filter((row) => row.kind === "expense");
  const maxIncome = Math.max(1, ...incomeCategories.map((row) => row.total));
  const maxExpense = Math.max(1, ...expenseCategories.map((row) => row.total));
  const customersOutstanding = report.customers.reduce(
    (sum, row) => sum + Math.max(row.ledger_net, 0),
    0,
  );
  const suppliersOutstanding = report.suppliers.reduce(
    (sum, row) => sum + Math.max(-row.ledger_net, 0),
    0,
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("report.title")}
        subtitle={t("report.hint")}
        meta={
          <p className="text-[11.5px] text-ink-faint">
            {t("report.basis", {
              n: report.entries,
              from: formatDate(range.from, locale, "long"),
              to: formatDate(range.to, locale, "long"),
            })}
          </p>
        }
      />

      <form method="get" action="/reports" className="panel flex flex-wrap items-end gap-2 px-4 py-3">
        <div>
          <label htmlFor="period" className="label">
            {t("report.period")}
          </label>
          <select id="period" name="period" defaultValue={range.period} className="field h-9 w-[160px]">
            {PERIODS.map((period) => (
              <option key={period} value={period}>
                {periodLabel(period)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="anchor" className="label">
            {t("form.date")}
          </label>
          <input
            id="anchor"
            type="date"
            name="anchor"
            defaultValue={get("anchor") || range.to}
            className="field h-9 w-[148px]"
          />
        </div>
        <div>
          <label htmlFor="from" className="label">
            {t("tx.from")}
          </label>
          <input
            id="from"
            type="date"
            name="from"
            defaultValue={range.from}
            className="field h-9 w-[148px]"
          />
        </div>
        <div>
          <label htmlFor="to" className="label">
            {t("tx.to")}
          </label>
          <input
            id="to"
            type="date"
            name="to"
            defaultValue={range.to}
            className="field h-9 w-[148px]"
          />
        </div>
        <button type="submit" className="btn-secondary h-9">
          {t("action.apply")}
        </button>
        <Link href="/reports" className="btn-ghost h-9">
          {t("action.clear")}
        </Link>
      </form>

      <StatStrip
        items={[
          {
            label: t("report.moneyIn"),
            value: formatMoney(report.received, locale, { decimals: false }),
            tone: "positive",
            note: `${t("report.entries")}: ${report.trend.reduce((sum, point) => sum + point.entries, 0)}`,
          },
          {
            label: t("report.moneyOut"),
            value: formatMoney(report.paid, locale, { decimals: false }),
            tone: "negative",
            note: t("report.rangeFrom", {
              from: formatDate(range.from, locale, "short"),
              to: formatDate(range.to, locale, "short"),
            }),
          },
          {
            label: t("report.netCash"),
            value: formatMoney(report.net, locale, { decimals: false }),
            note: `${t("report.moneyIn")} − ${t("report.moneyOut")}`,
          },
          {
            label: t("report.profit"),
            value: formatMoney(report.profit, locale, { decimals: false }),
            tone: report.profit >= 0 ? "positive" : "negative",
            note: t("report.profitBasis"),
          },
          {
            label: t("type.transfer"),
            value: formatMoney(report.transferTotal, locale, { decimals: false }),
          },
        ]}
      />

      <Panel
        title={t("report.trend")}
        hint={`${formatDate(range.from, locale, "medium")} – ${formatDate(range.to, locale, "medium")}`}
        flush
      >
        {report.entries === 0 ? (
          <EmptyState title={t("report.noActivity")} body={t("tx.noneHint")} />
        ) : (
          <div className="px-5 py-4">
            <div className="flex items-center gap-4 text-[11px] text-ink-faint">
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-[2px] bg-positive/70" />
                {t("report.moneyIn")}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-[2px] bg-negative/60" />
                {t("report.moneyOut")}
              </span>
            </div>
            <div
              className="mt-3 flex h-[170px] items-end gap-[2px]"
              role="img"
              aria-label={t("report.basis", {
                n: report.entries,
                from: range.from,
                to: range.to,
              })}
            >
              {report.trend.map((point) => (
                <div
                  key={point.bucket}
                  className="flex h-full flex-1 items-end gap-[1px] rounded-t-[2px] hover:bg-paper"
                  title={`${formatDate(point.bucket.length === 7 ? `${point.bucket}-01` : point.bucket, locale, "medium")} · ${formatMoney(point.inMinor, locale, { decimals: false })} / ${formatMoney(point.outMinor, locale, { decimals: false })}`}
                >
                  <div
                    className="flex-1 rounded-t-[2px] bg-positive/60"
                    style={{ height: `${point.inMinor > 0 ? Math.max(2, (point.inMinor / maxTrend) * 100) : 0}%` }}
                  />
                  <div
                    className="flex-1 rounded-t-[2px] bg-negative/50"
                    style={{ height: `${point.outMinor > 0 ? Math.max(2, (point.outMinor / maxTrend) * 100) : 0}%` }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-2 flex justify-between text-[10.5px] text-ink-faint">
              <span>{formatDate(range.from, locale, "medium")}</span>
              <span>{formatDate(range.to, locale, "medium")}</span>
            </div>
          </div>
        )}
      </Panel>

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-7">
          <Panel title={t("report.byCategory")} flush>
            {report.categories.length === 0 ? (
              <EmptyState title={t("report.noActivity")} body={t("tx.noneHint")} />
            ) : (
              <div className="divide-y divide-line">
                <div className="px-5 py-4">
                  <p className="text-[11px] font-medium text-positive">{t("report.moneyIn")}</p>
                  <ul className="mt-2 space-y-2.5">
                    {incomeCategories.map((row) => (
                      <li key={row.id}>
                        <Link
                          href={reportLink(range, { category: row.id })}
                          className="group block"
                        >
                          <div className="flex items-baseline justify-between gap-3">
                            <span className="truncate text-[12.5px] text-ink group-hover:underline">
                              {row.name}
                            </span>
                            <span className="nums text-[12.5px] text-ink">
                              {formatMoney(row.total, locale)}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-2">
                            <div className="h-[3px] flex-1 overflow-hidden rounded-full bg-sunken">
                              <div
                                className="h-full rounded-full bg-positive/50"
                                style={{ width: `${Math.max(2, (row.total / maxIncome) * 100)}%` }}
                              />
                            </div>
                            <span className="w-10 text-end text-[10px] text-ink-faint">
                              {Math.round((row.total / Math.max(1, report.incomeBooked)) * 100)}%
                            </span>
                          </div>
                        </Link>
                      </li>
                    ))}
                    {incomeCategories.length === 0 && (
                      <li className="text-[12px] text-ink-faint">{t("report.noActivity")}</li>
                    )}
                  </ul>
                </div>
                <div className="px-5 py-4">
                  <p className="text-[11px] font-medium text-negative">{t("report.moneyOut")}</p>
                  <ul className="mt-2 space-y-2.5">
                    {expenseCategories.map((row) => (
                      <li key={row.id}>
                        <Link
                          href={reportLink(range, { category: row.id })}
                          className="group block"
                        >
                          <div className="flex items-baseline justify-between gap-3">
                            <span className="truncate text-[12.5px] text-ink group-hover:underline">
                              {row.name}
                            </span>
                            <span className="nums text-[12.5px] text-ink">
                              {formatMoney(row.total, locale)}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-2">
                            <div className="h-[3px] flex-1 overflow-hidden rounded-full bg-sunken">
                              <div
                                className="h-full rounded-full bg-negative/40"
                                style={{ width: `${Math.max(2, (row.total / maxExpense) * 100)}%` }}
                              />
                            </div>
                            <span className="w-10 text-end text-[10px] text-ink-faint">
                              {Math.round((row.total / Math.max(1, report.expenseBooked)) * 100)}%
                            </span>
                          </div>
                        </Link>
                      </li>
                    ))}
                    {expenseCategories.length === 0 && (
                      <li className="text-[12px] text-ink-faint">{t("report.noActivity")}</li>
                    )}
                  </ul>
                </div>
              </div>
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-5 lg:col-span-5">
          <Panel title={t("report.byAccount")} flush>
            <table className="rule-table">
              <thead>
                <tr>
                  <th scope="col">{t("report.account")}</th>
                  <th scope="col" className="w-[100px] text-end">
                    {t("account.in")}
                  </th>
                  <th scope="col" className="w-[100px] text-end">
                    {t("account.out")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.accounts.map((account) => (
                  <tr key={account.id}>
                    <td>
                      <Link
                        href={reportLink(range, { account: account.id })}
                        className="text-[12.5px] text-ink hover:underline"
                      >
                        {account.name}
                      </Link>
                      <span className="mt-0.5 block text-[10.5px] text-ink-faint">
                        {t("report.balance")} {formatMoney(account.balance_minor, locale)}
                      </span>
                    </td>
                    <td className="nums text-end text-[12px] text-positive">
                      {formatMoney(account.inflow_minor, locale, { decimals: false })}
                    </td>
                    <td className="nums text-end text-[12px] text-negative">
                      {formatMoney(account.outflow_minor, locale, { decimals: false })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <Panel title={t("report.byMethod")} flush>
            <table className="rule-table">
              <thead>
                <tr>
                  <th scope="col">{t("report.method")}</th>
                  <th scope="col" className="w-[100px] text-end">
                    {t("account.in")}
                  </th>
                  <th scope="col" className="w-[100px] text-end">
                    {t("account.out")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.methods.map((row) => (
                  <tr key={row.method}>
                    <td>
                      <Link
                        href={reportLink(range, { method: row.method })}
                        className="text-[12.5px] text-ink hover:underline"
                      >
                        {t(`method.${row.method}` as DictKey)}
                      </Link>
                      <span className="mt-0.5 block text-[10.5px] text-ink-faint">
                        {row.entries} {t("dash.entries")}
                      </span>
                    </td>
                    <td className="nums text-end text-[12px] text-positive">
                      {formatMoney(row.inMinor, locale, { decimals: false })}
                    </td>
                    <td className="nums text-end text-[12px] text-negative">
                      {formatMoney(row.outMinor, locale, { decimals: false })}
                    </td>
                  </tr>
                ))}
                {report.methods.length === 0 && (
                  <tr>
                    <td colSpan={3} className="text-[12px] text-ink-faint">
                      {t("report.noActivity")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Panel>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel
          title={t("report.receivables")}
          hint={t("report.asOf", { date: formatDate(today, locale, "medium") })}
          actions={
            <span className="nums text-[13px] font-medium text-positive">
              {formatMoney(customersOutstanding, locale, { decimals: false })}
            </span>
          }
          flush
        >
          <OutstandingList
            rows={report.customers.map((row) => ({
              id: row.id,
              name: row.name,
              amount: Math.max(row.ledger_net, 0),
              href: `/customers/${row.id}`,
            }))}
            locale={locale}
            emptyLabel={t("report.noneOutstanding")}
            tone="positive"
          />
          {report.customerAdvances > 0 && (
            <p className="border-t border-line px-5 py-2.5 text-[11.5px] text-ink-faint">
              {t("report.advancesHeld", { amount: formatMoney(report.customerAdvances, locale) })}
            </p>
          )}
        </Panel>

        <Panel
          title={t("report.payables")}
          hint={t("report.asOf", { date: formatDate(today, locale, "medium") })}
          actions={
            <span className="nums text-[13px] font-medium text-negative">
              {formatMoney(suppliersOutstanding, locale, { decimals: false })}
            </span>
          }
          flush
        >
          <OutstandingList
            rows={report.suppliers.map((row) => ({
              id: row.id,
              name: row.name,
              amount: Math.max(-row.ledger_net, 0),
              href: `/suppliers/${row.id}`,
            }))}
            locale={locale}
            emptyLabel={t("report.noneOutstanding")}
            tone="negative"
          />
          {report.supplierAdvances > 0 && (
            <p className="border-t border-line px-5 py-2.5 text-[11.5px] text-ink-faint">
              {t("report.advancesPaid", { amount: formatMoney(report.supplierAdvances, locale) })}
            </p>
          )}
        </Panel>
      </div>

      <p className="flex items-start gap-1.5 pb-2 text-[11px] leading-relaxed text-ink-faint">
        <Icon name="alert" className="mt-[1px] size-3.5 shrink-0" />
        {t("dash.overdueNote")}
      </p>
    </div>
  );
}

function OutstandingList({
  rows,
  locale,
  emptyLabel,
  tone,
}: {
  rows: { id: string; name: string; amount: number; href: string }[];
  locale: Parameters<typeof formatMoney>[1];
  emptyLabel: string;
  tone: "positive" | "negative";
}) {
  if (rows.length === 0) {
    return <p className="px-5 py-6 text-[12.5px] text-ink-faint">{emptyLabel}</p>;
  }
  return (
    <ul className="divide-y divide-line">
      {rows.map((row) => (
        <li key={row.id}>
          <Link
            href={row.href}
            className="flex items-center justify-between gap-3 px-5 py-2.5 transition-colors hover:bg-paper"
          >
            <span className="truncate text-[12.5px] text-ink">{row.name}</span>
            <span
              className={`nums shrink-0 text-[12.5px] font-medium ${
                tone === "positive" ? "text-positive" : "text-negative"
              }`}
            >
              {formatMoney(row.amount, locale)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
