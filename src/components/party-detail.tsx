import Link from "next/link";
import type { PartyRow, PartyTotals } from "@/lib/queries/parties";
import type { OpenItem } from "@/lib/queries/outstanding";
import type { TxListRow } from "@/lib/queries/transactions";
import { advanceOf, outstandingOf } from "@/lib/queries/parties";
import { formatDate, getTranslator, type Locale } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { Icon } from "./icons";
import { PartyDialog } from "./party-dialog";
import { TransactionList } from "./transaction-list";
import { EmptyState, Panel, StatStrip } from "./ui";

export function PartyDetail({
  party,
  totals,
  transactions,
  openItems,
  unappliedMinor,
  locale,
}: {
  party: PartyRow;
  totals: PartyTotals;
  transactions: TxListRow[];
  openItems: OpenItem[];
  unappliedMinor: number;
  locale: Locale;
}) {
  const t = getTranslator(locale);
  const isCustomer = party.kind === "customer";
  const outstanding = outstandingOf(party);
  const advance = advanceOf(party);
  const basePath = isCustomer ? "/customers" : "/suppliers";

  return (
    <div className="space-y-5">
      <Link href={basePath} className="btn-ghost -ms-2">
        <Icon name="arrowLeft" className="size-3.5 rtl:-scale-x-100" />
        {t(isCustomer ? "party.customers" : "party.suppliers")}
      </Link>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="font-display text-[32px] leading-tight text-ink">{party.name}</h1>
          <p className="mt-1 text-[13px] text-ink-soft">
            {party.phone ?? t("party.noTransactions")}
            {party.address ? ` — ${party.address}` : ""}
          </p>

        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PartyDialog
            kind={party.kind}
            locale={locale}
            party={party}
            trigger={{ label: t("action.edit"), variant: "secondary" }}
          />
          <Link
            href={`/transactions/new?type=${isCustomer ? "money_in" : "money_out"}`}
            className="btn-primary h-9"
          >
            <Icon name="plus" className="size-4" />
            {t("tx.new")}
          </Link>
        </div>
      </div>

      <StatStrip
        items={[
          {
            label: outstanding > 0 ? t("party.outstanding") : advance > 0 ? t("party.advance") : t("party.ledgerBalance"),
            value: formatMoney(outstanding > 0 ? outstanding : advance, locale, { decimals: false }),
            tone: outstanding > 0 ? (isCustomer ? "positive" : "negative") : "neutral",
          },
          {
            label: isCustomer ? t("party.totalCredit") : t("party.totalBilled"),
            value: formatMoney(isCustomer ? totals.credit_given : totals.billed, locale, {
              decimals: false,
            }),
          },
          {
            label: isCustomer ? t("party.totalReceived") : t("party.totalPaid"),
            value: formatMoney(isCustomer ? totals.received : totals.paid, locale, {
              decimals: false,
            }),
          },
          {
            label: t("report.entries"),
            value: String(totals.entries),
          },
        ]}
      />

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-8">
          <Panel title={t("party.history")} flush>
            {transactions.length === 0 ? (
              <EmptyState title={t("party.noTransactions")} body={t("tx.noneHint")} />
            ) : (
              <TransactionList rows={transactions} locale={locale} showAccount={false} />
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-5 lg:col-span-4">
          <Panel title={t("party.phone")}>
            <dl className="divide-y divide-line text-[12.5px]">
              {[
                { label: t("party.name"), value: party.name },
                { label: t("party.contactPerson"), value: party.contact_person ?? "—" },
                { label: t("party.phone"), value: party.phone ?? "—" },
                { label: t("party.email"), value: party.email ?? "—" },
                { label: t("party.gstin"), value: party.gstin ?? "—" },
                { label: t("party.address"), value: party.address ?? "—" },
              ].map((row) => (
                <div key={row.label} className="grid grid-cols-[110px_minmax(0,1fr)] gap-2 py-2">
                  <dt className="text-ink-faint">{row.label}</dt>
                  <dd className="min-w-0 break-words text-ink">{row.value}</dd>
                </div>
              ))}
            </dl>
          </Panel>

          <Panel title={t("party.notes")}>
            <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-soft">
              {party.notes || t("tx.noNotes")}
            </p>
          </Panel>

          {(openItems.length > 0 || unappliedMinor > 0) && (
            <Panel title={t("party.bills")} hint={t("party.billsHint")} flush>
              <ul className="divide-y divide-line">
                {openItems.slice(0, 12).map((item) => (
                  <li key={item.id}>
                    <Link
                      href={`/transactions/${item.id}`}
                      className="flex items-baseline justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-paper"
                    >
                      <div className="min-w-0">
                        <span className="block font-mono text-[10.5px] text-ink-faint">
                          {item.ref}
                        </span>
                        <span className="mt-0.5 block truncate text-[12px] text-ink">
                          {item.due_date
                            ? t("party.due", { date: formatDate(item.due_date, locale) })
                            : formatDate(item.business_date, locale)}
                          {item.overdue_days > 0
                            ? ` · ${t("party.overdueDays", { n: item.overdue_days })}`
                            : ""}
                        </span>
                      </div>
                      <div className="shrink-0 text-end">
                        <span className="nums block text-[12.5px] font-medium text-ink">
                          {formatMoney(item.remaining_minor, locale)}
                        </span>
                        <span className="mt-0.5 block text-[10px] text-ink-faint">
                          {t("party.matched", { amount: formatMoney(item.allocated_minor, locale) })}
                        </span>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
              {unappliedMinor > 0 && (
                <p className="border-t border-line px-4 py-2.5 text-[11px] leading-relaxed text-ink-faint">
                  {t("party.unapplied", { amount: formatMoney(unappliedMinor, locale) })}
                </p>
              )}
            </Panel>
          )}

          <div className="rounded-panel border border-line bg-surface px-4 py-3">
            <p className="flex items-start gap-2 text-[11px] leading-relaxed text-ink-faint">
              <Icon name="alert" className="mt-[1px] size-3.5 shrink-0" />
              {t("dash.overdueNote")}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
