import Link from "next/link";
import { Icon } from "@/components/icons";
import { PageHeader, Panel, StatStrip, EmptyState } from "@/components/ui";
import { TransactionList } from "@/components/transaction-list";
import { formatDate, getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";
import { getDashboard } from "@/lib/queries/dashboard";
import { formatMoney } from "@/lib/money";
import { businessDate } from "@/lib/timezone";
import { ACCOUNT_KIND_LABELS } from "@/lib/domain";

export default async function DashboardPage() {
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business } = await requireWorkspace();
  const data = await getDashboard(business.id, business.timezone);
  const today = businessDate(new Date(), business.timezone);
  const verifiedShare =
    data.monthEntries > 0 ? Math.round((data.verifiedEntries / data.monthEntries) * 100) : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("dash.title")}
        subtitle={t("dash.subtitle", { date: formatDate(today, locale, "long") })}
        actions={
          <>
            <Link href="/reports" className="btn-secondary h-9">
              <Icon name="reports" className="size-4" />
              {t("nav.reports")}
            </Link>
            <Link href="/transactions/new" className="btn-primary h-9">
              <Icon name="plus" className="size-4" />
              {t("shell.record")}
            </Link>
          </>
        }
      />

      <StatStrip
        items={[
          {
            label: t("dash.received"),
            value: formatMoney(data.received, locale, { decimals: false }),
            note: `${formatDate(data.from, locale, "short")} – ${formatDate(data.to, locale, "short")}`,
            tone: "positive",
          },
          {
            label: t("dash.paid"),
            value: formatMoney(data.paid, locale, { decimals: false }),
            note: `${formatDate(data.from, locale, "short")} – ${formatDate(data.to, locale, "short")}`,
            tone: "negative",
          },
          {
            label: t("dash.net"),
            value: formatMoney(data.net, locale, { decimals: false }),
            note: t("dash.netCashNote"),
          },
          {
            label: t("dash.profit"),
            value: formatMoney(data.profit, locale, { decimals: false }),
            note: t("dash.profitBasis"),
            tone: data.profit >= 0 ? "positive" : "negative",
          },
          {
            label: t("dash.verification"),
            value: `${verifiedShare}%`,
            note: t("dash.verifiedCount", {
              verified: data.verifiedEntries,
              total: data.monthEntries,
            }),
          },
        ]}
      />

      <div className="grid gap-5 xl:grid-cols-12">
        <div className="min-w-0 xl:col-span-8">
          <Panel
            title={t("dash.recent")}
            hint={t("dash.recentHint")}
            flush
            actions={
              <Link href="/transactions" className="btn-ghost">
                {t("action.viewAll")}
                <Icon name="arrowRight" className="size-3.5 rtl:-scale-x-100" />
              </Link>
            }
          >
            {data.recent.length === 0 ? (
              <EmptyState
                title={t("dash.empty")}
                body={t("dash.basis")}
                action={
                  <Link href="/transactions/new" className="btn-primary">
                    <Icon name="plus" className="size-4" />
                    {t("shell.record")}
                  </Link>
                }
              />
            ) : (
              <TransactionList rows={data.recent} locale={locale} showAccount={false} />
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-5 xl:col-span-4">
          <Panel
            title={t("dash.balances")}
            actions={
              <Link href="/accounts" className="btn-ghost">
                {t("nav.accounts")}
              </Link>
            }
          >
            <dl className="space-y-3">
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-[13px] text-ink-soft">{t("dash.cash")}</dt>
                <dd className="nums text-[16px] font-medium text-ink">
                  {formatMoney(data.cashMinor, locale)}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-[13px] text-ink-soft">{t("dash.bank")}</dt>
                <dd className="nums text-[16px] font-medium text-ink">
                  {formatMoney(data.bankMinor, locale)}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 border-t border-line pt-3">
                <dt className="text-[12px] text-ink-faint">{t("account.total")}</dt>
                <dd className="nums text-[20px] font-medium text-brand">
                  {formatMoney(data.cashMinor + data.bankMinor, locale)}
                </dd>
              </div>
            </dl>
            <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-faint">
              <Icon name="bank" className="mt-[1px] size-3.5 shrink-0" />
              {t("dash.recordedNote")}
            </p>
          </Panel>

          <Panel title={t("party.outstanding")} hint={t("dash.overdueNote")}>
            <div className="space-y-4">
              <Link href="/customers" className="block rounded-field p-1 transition-colors hover:bg-paper">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[13px] text-ink-soft">{t("dash.customersOwe")}</span>
                  <span className="nums text-[15px] font-medium text-ink">
                    {formatMoney(data.receivable, locale)}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-ink-faint">
                  <span>
                    {data.customerCount} {t("nav.customers").toLowerCase()}
                  </span>
                  <Icon name="arrowRight" className="size-3 rtl:-scale-x-100" />
                </div>
              </Link>
              {data.customerAdvances > 0 && (
                <div className="flex items-baseline justify-between gap-3 border-t border-line pt-3">
                  <span className="text-[12px] text-ink-soft">{t("dash.customerAdvances")}</span>
                  <span className="nums text-[12.5px] text-accent-ink">
                    {formatMoney(data.customerAdvances, locale)}
                  </span>
                </div>
              )}
              <Link href="/suppliers" className="block rounded-field p-1 transition-colors hover:bg-paper">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[13px] text-ink-soft">{t("dash.youOwe")}</span>
                  <span className="nums text-[15px] font-medium text-ink">
                    {formatMoney(data.payable, locale)}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-ink-faint">
                  <span>
                    {data.supplierCount} {t("nav.suppliers").toLowerCase()}
                  </span>
                  <Icon name="arrowRight" className="size-3 rtl:-scale-x-100" />
                </div>
              </Link>
              {data.supplierAdvances > 0 && (
                <div className="flex items-baseline justify-between gap-3 border-t border-line pt-3">
                  <span className="text-[12px] text-ink-soft">{t("dash.supplierAdvances")}</span>
                  <span className="nums text-[12.5px] text-accent-ink">
                    {formatMoney(data.supplierAdvances, locale)}
                  </span>
                </div>
              )}
            </div>
          </Panel>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-12">
        <div className="min-w-0 xl:col-span-7">
          <Panel
            title={t("dash.accounts")}
            hint={t("dash.basis")}
            actions={
              <Link href="/accounts" className="btn-ghost">
                {t("action.viewAll")}
                <Icon name="arrowRight" className="size-3.5 rtl:-scale-x-100" />
              </Link>
            }
          >
            <ul className="space-y-4">
              {data.accounts.map((account) => {
                const share =
                  data.totalMinor > 0
                    ? Math.max(2, Math.round((Number(account.balance_minor) / data.totalMinor) * 100))
                    : 0;
                return (
                  <li key={account.id}>
                    <div className="flex items-baseline justify-between gap-3">
                      <Link
                        href={`/accounts/${account.id}`}
                        className="flex min-w-0 items-baseline gap-2 text-[13px] font-medium text-ink hover:underline"
                      >
                        <span className="truncate">{account.name}</span>
                        <span className="shrink-0 whitespace-nowrap text-[11px] font-normal text-ink-faint">
                          {ACCOUNT_KIND_LABELS[account.kind]}
                          {account.masked_number ? ` ••${account.masked_number}` : ""}
                        </span>
                      </Link>
                      <span className="nums shrink-0 whitespace-nowrap text-[13.5px] text-ink">
                        {formatMoney(account.balance_minor, locale)}
                      </span>
                    </div>
                    <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-sunken">
                      <div
                        className="h-full rounded-full bg-brand/60"
                        style={{ width: `${Math.min(100, share)}%` }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </Panel>
        </div>

        <div className="min-w-0 xl:col-span-5">
          <Panel
            title={t("dash.breakdown")}
            hint={t("dash.period")}
            actions={
              <Link href="/reports" className="btn-ghost">
                {t("nav.reports")}
              </Link>
            }
          >
            <div className="space-y-4">
              <div>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[12.5px] text-ink-soft">{t("report.incomeEarned")}</span>
                  <span className="nums text-[13.5px] text-positive">
                    {formatMoney(data.incomeBooked, locale)}
                  </span>
                </div>
                <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-sunken">
                  <div
                    className="h-full rounded-full bg-positive/70"
                    style={{
                      width: `${
                        Math.max(data.incomeBooked, data.expenseBooked) > 0
                          ? Math.round((data.incomeBooked / Math.max(data.incomeBooked, data.expenseBooked)) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
              <div>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[12.5px] text-ink-soft">{t("report.expensesIncurred")}</span>
                  <span className="nums text-[13.5px] text-negative">
                    {formatMoney(data.expenseBooked, locale)}
                  </span>
                </div>
                <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-sunken">
                  <div
                    className="h-full rounded-full bg-negative/60"
                    style={{
                      width: `${
                        Math.max(data.incomeBooked, data.expenseBooked) > 0
                          ? Math.round((data.expenseBooked / Math.max(data.incomeBooked, data.expenseBooked)) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
              <div className="flex items-baseline justify-between gap-3 border-t border-line pt-3">
                <span className="text-[12px] text-ink-faint">{t("dash.profit")}</span>
                <span className="nums text-[15px] font-medium text-ink">
                  {formatMoney(data.profit, locale)}
                </span>
              </div>
            </div>
            <p className="mt-3 text-[11px] leading-relaxed text-ink-faint">{t("dash.accrualNote")}</p>
          </Panel>
        </div>
      </div>
    </div>
  );
}
