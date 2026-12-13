import Link from "next/link";
import type { PartyRow, PartyTotals } from "@/lib/queries/parties";
import type { OpenItem } from "@/lib/queries/outstanding";
import type { TxListRow } from "@/lib/queries/transactions";
import { advanceOf, outstandingOf } from "@/lib/queries/parties";
import { formatDate, getTranslator, formatMonth, type Locale } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { TX_META, isCreditType } from "@/lib/domain";
import { cn, initials } from "@/lib/format";
import { Icon, type IconName } from "./icons";
import { PartyDialog } from "./party-dialog";
import { EmptyState, Panel, TransactionState, TypeTag } from "./ui";

/**
 * One person's financial relationship, in plain language.
 *
 * The balance is what the ledger says is owed — never what a bank confirmed.
 * Below it, every invoice and payment sits in one chronological rail, with the
 * due date and the evidence state on the line itself. A payment that settled a
 * bill says so; a payment that has not been matched says that instead.
 */
export function PartyDetail({
  party,
  totals,
  transactions,
  openItems,
  unappliedMinor,
  canRequestPayment = false,
  locale,
}: {
  party: PartyRow;
  totals: PartyTotals;
  transactions: TxListRow[];
  openItems: OpenItem[];
  unappliedMinor: number;
  canRequestPayment?: boolean;
  locale: Locale;
}) {
  const t = getTranslator(locale);
  const isCustomer = party.kind === "customer";
  const isBuyer = party.roles.includes("customer");
  const isSupplier = party.roles.includes("supplier");
  // Two roles, two balances. They are shown beside each other and never added
  // together or netted into one number.
  const bothSides = isBuyer && isSupplier;
  const outstanding = outstandingOf(party);
  const advance = advanceOf(party);
  const owedToYou = Math.max(party.receivable_net, 0);
  const youOwe = Math.max(-party.payable_net, 0);
  const heldAdvance = Math.max(-party.receivable_net, 0);
  const paidAdvance = Math.max(party.payable_net, 0);
  const roleLabels: Record<string, string> = {
    customer: t("party.chipBuyer"),
    supplier: t("party.chipSupplier"),
    distributor: t("party.chipDistributor"),
    stockist: t("party.chipStockist"),
    other: t("party.chipOther"),
  };
  const basePath = isCustomer ? "/customers" : "/suppliers";
  const billById = new Map(openItems.map((item) => [item.id, item]));
  const recordHref = `/transactions/new?type=${isCustomer ? "money_in" : "money_out"}&partyId=${party.id}`;
  const requestHref = canRequestPayment
    ? `/upi?${new URLSearchParams({
        party: party.id,
        ...(outstanding > 0 ? { amount: (outstanding / 100).toFixed(2) } : {}),
        description: `${t("party.requestDescription", { name: party.name }).slice(0, 80)}`,
      }).toString()}`
    : null;

  // Month headings make a long relationship readable without hiding any entry.
  let lastMonth = "";

  return (
    <div className="space-y-5">
      <Link href={basePath} className="btn-ghost -ms-2">
        <Icon name="arrowLeft" className="size-3.5 rtl:-scale-x-100" />
        {t(isCustomer ? "party.customers" : "party.suppliers")}
      </Link>

      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brand-soft text-[15px] font-semibold text-brand">
            {initials(party.name)}
          </span>
          <div className="min-w-0">
            <h1 className="truncate font-display text-[28px] leading-tight tracking-[-0.01em] text-ink sm:text-[32px]">
              {party.name}
            </h1>
            <div className="mt-1 flex flex-wrap gap-1">
              {party.roles.map((role) => (
                <span
                  key={role}
                  className="rounded-full border border-line bg-surface px-2 py-[1px] text-[10.5px] text-ink-soft"
                >
                  {roleLabels[role] ?? role}
                </span>
              ))}
            </div>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-soft">
              {party.phone ? (
                <a
                  href={`tel:${party.phone.replace(/\s+/g, "")}`}
                  className="inline-flex items-center gap-1 underline-offset-2 hover:text-ink hover:underline"
                >
                  <Icon name="phone" className="size-3.5" />
                  {party.phone}
                </a>
              ) : (
                <span>{t("party.noContact")}</span>
              )}
              {party.email && (
                <span className="truncate text-ink-faint" title={party.email}>
                  {party.email}
                </span>
              )}
              <span className="text-ink-faint">
                · {t("party.since", { date: formatDate(party.created_at, locale, "medium") })}
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link href={recordHref} className="btn-primary h-9">
            <Icon name="plus" className="size-4" />
            {bothSides
              ? isCustomer
                ? t("party.receivedMoney")
                : t("party.paidMoney")
              : isCustomer
                ? t("party.recordPayment")
                : t("party.recordSupplierPayment")}
          </Link>
          {bothSides && (
            <Link
              href={`/transactions/new?type=${isCustomer ? "money_out" : "money_in"}&partyId=${party.id}`}
              className="btn-secondary h-9"
            >
              <Icon name={isCustomer ? "moneyOut" : "moneyIn"} className="size-4" />
              {isCustomer ? t("party.paidMoney") : t("party.receivedMoney")}
            </Link>
          )}
          {requestHref && (
            <Link href={requestHref} className="btn-secondary h-9">
              <Icon name="moneyIn" className="size-4" />
              {t("party.requestPayment")}
            </Link>
          )}
          <PartyDialog
            kind={party.kind}
            locale={locale}
            party={party}
            trigger={{ label: t("action.edit"), variant: "secondary" }}
          />
        </div>
      </header>

      {/* The balance, then the facts that explain it. */}
      <section className="panel overflow-hidden" aria-label={t("party.currentBalance")}>
        <div className="grid sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1.9fr)]">
          <div
            className={cn(
              "px-5 py-4 sm:px-6 sm:py-5",
              bothSides ? "bg-paper/50" : "bg-brand-soft/70",
            )}
          >
            {bothSides ? (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-[11px] font-medium text-ink-soft">{t("party.owesYou")}</p>
                    <p
                      className={cn(
                        "money mt-1.5 text-[24px] leading-none sm:text-[28px]",
                        owedToYou > 0 ? "text-brand" : "text-ink-faint",
                      )}
                    >
                      {owedToYou > 0
                        ? formatMoney(owedToYou, locale, { decimals: false })
                        : t("party.settled")}
                    </p>
                    {heldAdvance > 0 && (
                      <p className="mt-1 text-[10.5px] text-accent-ink">
                        {t("party.advanceHeld")} {formatMoney(heldAdvance, locale, { decimals: false })}
                      </p>
                    )}
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-ink-soft">{t("party.youOwe")}</p>
                    <p
                      className={cn(
                        "money mt-1.5 text-[24px] leading-none sm:text-[28px]",
                        youOwe > 0 ? "text-negative" : "text-ink-faint",
                      )}
                    >
                      {youOwe > 0
                        ? formatMoney(youOwe, locale, { decimals: false })
                        : t("party.settled")}
                    </p>
                    {paidAdvance > 0 && (
                      <p className="mt-1 text-[10.5px] text-accent-ink">
                        {t("party.advancePaid")} {formatMoney(paidAdvance, locale, { decimals: false })}
                      </p>
                    )}
                  </div>
                </div>
                <p className="mt-2.5 max-w-[40ch] text-[11px] leading-relaxed text-ink-soft">
                  {t("party.separateNote")}
                </p>
              </>
            ) : (
              <>
                <p className="text-[11px] font-medium text-brand/80">
                  {outstanding > 0
                    ? isCustomer
                      ? t("party.owesYou")
                      : t("party.youOwe")
                    : advance > 0
                      ? t("party.advanceHeld")
                      : t("party.settled")}
                </p>
                <p className="money mt-1.5 text-[30px] leading-none text-brand sm:text-[34px]">
                  {formatMoney(outstanding > 0 ? outstanding : advance, locale, { decimals: false })}
                </p>
                <p className="mt-2 max-w-[38ch] text-[11px] leading-relaxed text-ink-soft">
                  {t("party.balanceNote")}
                </p>
                {advance > 0 && outstanding > 0 && (
                  <p className="mt-2 text-[11px] text-ink-soft">
                    {t("party.advanceAlso", { amount: formatMoney(advance, locale) })}
                  </p>
                )}
              </>
            )}
          </div>

          <dl className="grid grid-cols-3 divide-x divide-line">
            <div className="px-4 py-4 sm:px-5">
              <dt className="text-[10.5px] leading-tight text-ink-faint">
                {isCustomer ? t("party.totalCredit") : t("party.totalBilled")}
              </dt>
              <dd className="money mt-1 truncate text-[14px] text-ink">
                {formatMoney(isCustomer ? totals.credit_given : totals.billed, locale, {
                  decimals: false,
                })}
              </dd>
            </div>
            <div className="px-4 py-4 sm:px-5">
              <dt className="text-[10.5px] leading-tight text-ink-faint">
                {isCustomer ? t("party.totalReceived") : t("party.totalPaid")}
              </dt>
              <dd className="money mt-1 truncate text-[14px] text-positive">
                {formatMoney(isCustomer ? totals.received : totals.paid, locale, { decimals: false })}
              </dd>
            </div>
            <div className="px-4 py-4 sm:px-5">
              <dt className="text-[10.5px] leading-tight text-ink-faint">{t("report.entries")}</dt>
              <dd className="money mt-1 text-[14px] text-ink">{totals.entries}</dd>
            </div>
          </dl>
        </div>
      </section>

      <div className="grid gap-5">
        {/* Timeline -------------------------------------------------------- */}
        <div className="min-w-0">
          <Panel
            title={t("party.timeline")}
            hint={t("party.timelineHint")}
            flush
            actions={
              transactions.length > 0 ? (
                <span className="text-[11px] text-ink-faint">{t("party.newestFirst")}</span>
              ) : null
            }
          >
            {transactions.length === 0 ? (
              <EmptyState
                icon="customers"
                title={t("party.noTransactions")}
                body={t("party.emptyHistoryHint")}
                action={
                  <Link href={recordHref} className="btn-primary">
                    <Icon name="plus" className="size-4" />
                    {isCustomer ? t("party.recordPayment") : t("party.recordSupplierPayment")}
                  </Link>
                }
              />
            ) : (
              <ol className="px-4 sm:px-5">
                {transactions.map((row, index) => {
                  const month = formatMonth(row.business_date, locale);
                  const showMonth = month !== lastMonth;
                  lastMonth = month;
                  const direction = TX_META[row.type]?.direction ?? "neutral";
                  const bill = billById.get(row.id);
                  const due = isCreditType(row.type) && row.due_date ? row.due_date : null;
                  const icon: IconName =
                    direction === "in" ? "moneyIn" : direction === "out" ? "moneyOut" : isCreditType(row.type) ? "file" : "transfer";
                  return (
                    <li key={row.id}>
                      {showMonth && (
                        <p className="eyebrow pb-1 pt-4 first:pt-1">{month}</p>
                      )}
                      <div className="relative flex gap-3 pb-4">
                        {index < transactions.length - 1 && (
                          <span
                            aria-hidden="true"
                            className="absolute bottom-0 start-[15px] top-9 w-px bg-line"
                          />
                        )}
                        <span
                          className={cn(
                            "relative z-[1] mt-0.5 grid size-8 shrink-0 place-items-center rounded-full border",
                            direction === "in" && "border-positive/25 bg-positive-soft text-positive",
                            direction === "out" && "border-negative/25 bg-negative-soft text-negative",
                            direction === "neutral" && "border-line bg-sunken text-ink-soft",
                          )}
                        >
                          <Icon name={icon} className="size-[15px]" />
                        </span>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <Link
                                href={`/transactions/${row.id}`}
                                className={cn(
                                  "block truncate text-[13px] font-medium text-ink underline-offset-2 hover:underline",
                                  row.status === "reversed" && "text-ink-faint",
                                )}
                              >
                                {row.description}
                              </Link>
                              <p className="mt-0.5 text-[11px] text-ink-faint">
                                {formatDate(row.business_date, locale, "medium")}
                                {row.reference_no ? ` · ${row.reference_no}` : ""}
                              </p>
                            </div>
                            <div className="shrink-0 text-end">
                              <p
                                className={cn(
                                  "money whitespace-nowrap text-[13px] font-medium",
                                  direction === "in" && "text-positive",
                                  direction === "out" && "text-negative",
                                  direction === "neutral" && "text-ink-soft",
                                  row.status === "reversed" && "text-ink-faint",
                                )}
                              >
                                {direction === "in" ? "+" : direction === "out" ? "−" : ""}
                                {formatMoney(row.amount_minor, locale)}
                              </p>
                              {row.account_name && (
                                <p className="mt-0.5 truncate text-[10.5px] text-ink-faint">
                                  {row.account_name}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <TransactionState
                              status={row.status}
                              verification={row.verification_status}
                              locale={locale}
                            />
                            <TypeTag type={row.type} locale={locale} />
                            {due && (
                              <span
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-full border px-2 py-[1px] text-[10.5px]",
                                  bill && bill.overdue_days > 0
                                    ? "border-accent/30 bg-accent-soft text-accent-ink"
                                    : "border-line bg-surface text-ink-soft",
                                )}
                              >
                                <Icon name="clock" className="size-3" />
                                {bill && bill.overdue_days > 0
                                  ? t("party.overdueDays", { n: bill.overdue_days })
                                  : t("party.due", { date: formatDate(due, locale, "short") })}
                              </span>
                            )}
                          </div>

                          {bill && (
                            <p className="mt-1.5 text-[11px] leading-relaxed text-ink-faint">
                              {t("party.settledOf", {
                                settled: formatMoney(bill.allocated_minor, locale),
                                total: formatMoney(bill.amount_minor, locale),
                              })}
                              {" · "}
                              <span className={bill.remaining_minor > 0 ? "text-ink-soft" : "text-positive"}>
                                {bill.remaining_minor > 0
                                  ? t("party.remainingOf", {
                                      amount: formatMoney(bill.remaining_minor, locale),
                                    })
                                  : t("party.fullySettled")}
                              </span>
                            </p>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            {unappliedMinor > 0 && (
              <p className="border-t border-line bg-accent-soft/50 px-4 py-2.5 text-[11px] leading-relaxed text-accent-ink sm:px-5">
                {t("party.unapplied", { amount: formatMoney(unappliedMinor, locale) })}
              </p>
            )}
          </Panel>
        </div>

        {/* Contact and open bills ----------------------------------------- */}
        <div className="min-w-0 space-y-5">
          <Panel title={t("party.contact")}>
            <dl className="divide-y divide-line text-[12.5px]">
              {[
                { label: t("party.contactPerson"), value: party.contact_person ?? "—" },
                { label: t("party.phone"), value: party.phone ?? "—" },
                {
                  label: t("party.city"),
                  value: party.city ?? t("party.notKnown"),
                },
                ...(party.state ? [{ label: t("party.state"), value: party.state }] : []),
                ...(party.pincode ? [{ label: t("party.pincode"), value: party.pincode }] : []),
                { label: t("party.email"), value: party.email ?? "—" },
                { label: t("party.gstin"), value: party.gstin ?? "—" },
                { label: t("party.address"), value: party.address ?? "—" },
              ].map((row) => (
                <div key={row.label} className="grid grid-cols-[104px_minmax(0,1fr)] gap-2 py-2">
                  <dt className="text-ink-faint">{row.label}</dt>
                  <dd className="min-w-0 break-words text-ink">{row.value}</dd>
                </div>
              ))}
            </dl>
            {party.notes && (
              <p className="mt-3 whitespace-pre-wrap border-t border-line pt-3 text-[12px] leading-relaxed text-ink-soft">
                {party.notes}
              </p>
            )}
          </Panel>

          <Panel
            title={t("party.bills")}
            hint={t("party.billsHint")}
            flush
            actions={
              openItems.length > 0 ? (
                <Link href={basePath} className="btn-ghost">
                  {t("action.viewAll")}
                </Link>
              ) : null
            }
          >
            {openItems.length === 0 ? (
              <p className="px-5 py-4 text-[12px] leading-relaxed text-ink-faint">
                {t("party.noOpenBills")}
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {openItems.slice(0, 8).map((item) => (
                  <li key={item.id}>
                    <Link
                      href={`/transactions/${item.id}`}
                      className="block px-4 py-3 transition-colors hover:bg-paper/60"
                    >
                      <span className="flex items-center justify-between gap-3">
                        <span className="min-w-0">
                          <span className="block truncate text-[12.5px] text-ink">
                            {item.description}
                          </span>
                          <span className="mt-0.5 block text-[10.5px] text-ink-faint">
                            {item.ref}
                            {item.due_date
                              ? ` · ${t("party.due", { date: formatDate(item.due_date, locale) })}`
                              : ""}
                          </span>
                        </span>
                        <span className="money shrink-0 text-[12.5px] font-medium text-ink">
                          {formatMoney(item.remaining_minor, locale)}
                        </span>
                      </span>
                      <span className="mt-1 flex items-center justify-between gap-2 text-[10.5px]">
                        <span className={item.overdue_days > 0 ? "text-accent-ink" : "text-ink-faint"}>
                          {item.overdue_days > 0
                            ? t("party.overdueDays", { n: item.overdue_days })
                            : item.settled
                              ? t("party.fullySettled")
                              : t("party.notOverdue")}
                        </span>
                        <span className="text-ink-faint">
                          {t("party.matched", { amount: formatMoney(item.allocated_minor, locale) })}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <p className="flex items-start gap-2 px-1 text-[10.5px] leading-relaxed text-ink-faint">
            <Icon name="lock" className="mt-[1px] size-3.5 shrink-0" />
            {t("party.evidenceNote")}
          </p>
        </div>
      </div>
    </div>
  );
}
