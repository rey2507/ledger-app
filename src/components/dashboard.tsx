import Link from "next/link";
import { Icon, type IconName } from "@/components/icons";
import { EmptyState, Notice, Panel } from "@/components/ui";
import { TellForm } from "@/components/tell-form";
import { TransactionList } from "@/components/transaction-list";
import { cn } from "@/lib/format";
import { formatDate, getTranslator, type DictKey } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";
import { getDashboard } from "@/lib/queries/dashboard";
import { formatMoney } from "@/lib/money";
import { businessDate } from "@/lib/timezone";

/**
 * The overview answers three questions in order:
 *
 *   1. What is my financial position?   — cash, what is owed both ways, profit
 *   2. What needs my attention?         — or, before the first entry, what to do
 *   3. What happened recently?          — the last few postings
 *
 * The page adapts to the business rather than pretending every ledger is busy:
 * a new business gets a short setup path, an active one gets the quiet "nothing
 * needs attention" state, and only a ledger with real overdue bills or
 * unconfirmed entries shows a list of things to decide.
 *
 * Each figure says what it is. Cash is not profit, money owed is not money
 * received, and nothing here reports a claim as a confirmed payment.
 *
 * The layout is a ledger cover and a page: one dark block holds the money that
 * exists, everything under it is plain paper with actions in quiet cards. Only
 * one thing on this screen is loud, so the eye knows where to start.
 */
export async function Dashboard() {
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business, user } = await requireWorkspace();
  const data = await getDashboard(business.id, business.timezone);
  const today = businessDate(new Date(), business.timezone);
  const available = data.cashMinor + data.bankMinor;
  const firstName = user.name.split(/\s+/)[0];

  const isNew = data.entryCountAll === 0;
  const setup: { key: string; href: string; icon: IconName }[] = [];
  if (!data.hasOpeningBalance) {
    setup.push({ key: "opening", href: "/accounts", icon: "accounts" });
  }
  if (isNew) {
    setup.push({ key: "first", href: "/intake", icon: "plus" });
  }
  if (data.customerCount + data.supplierCount === 0) {
    setup.push({ key: "people", href: "/customers", icon: "customers" });
  }
  const showSetup = isNew && setup.length > 0;

  return (
    <div className="space-y-4">
      {/* One greeting, one date. The add action is the raised button in the
          bottom navigation and the describe field below; a third copy of it at
          the top of the home screen only pushed the numbers down. */}
      <header className="px-0.5 pt-0.5">
        <p className="text-[12px] leading-none text-ink-faint">{formatDate(today, locale, "long")}</p>
        <h1 className="mt-2 font-display text-[34px] leading-[1.04] tracking-[-0.015em] text-ink">
          {t("dash.greeting", { name: firstName })}
        </h1>
        <p className="mt-2 max-w-[44ch] text-[13px] leading-relaxed text-ink-soft">
          {t("dash.homeSubtitle")}
        </p>
      </header>

      {/* 1. Position -------------------------------------------------------- */}
      <section
        aria-label={t("dash.position")}
        className="overflow-hidden rounded-[20px] bg-cover text-cover-ink shadow-[var(--shadow-lift)]"
      >
        <div className="px-5 pb-4 pt-4">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-[12px] text-cover-soft">{t("dash.available")}</p>
            <Link
              href="/accounts"
              className="inline-flex min-h-[28px] shrink-0 items-center gap-1 text-[11.5px] text-cover-soft underline decoration-cover-line underline-offset-4 transition-colors hover:text-cover-ink hover:decoration-cover-ink"
            >
              {t("dash.whereMoney")}
              <Icon name="arrowRight" className="size-3 rtl:-scale-x-100" />
            </Link>
          </div>

          <p className="money mt-1 text-[44px] leading-none tracking-[-0.02em]">
            {formatMoney(available, locale, { decimals: false })}
          </p>

          <dl className="mt-4 flex flex-wrap items-baseline gap-x-5 gap-y-1 border-t border-cover-line pt-3 text-[12px]">
            <div className="flex items-baseline gap-1.5">
              <dt className="text-cover-soft">{t("dash.cash")}</dt>
              <dd className="money">{formatMoney(data.cashMinor, locale, { decimals: false })}</dd>
            </div>
            <div className="flex items-baseline gap-1.5">
              <dt className="text-cover-soft">{t("dash.bank")}</dt>
              <dd className="money">{formatMoney(data.bankMinor, locale, { decimals: false })}</dd>
            </div>
          </dl>
        </div>

        {/* The two sides of credit, as ruled lines in the same cover. Rows, not
            columns: a long label in any language still gets one line, and the
            amounts stay right-aligned like a balance sheet. */}
        <div className="border-t border-cover-line">
          <Link
            href="/customers"
            className="group flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-white/[0.06]"
          >
            <span className="min-w-0">
              <span className="block text-[12px] text-cover-soft">{t("dash.customersOwe")}</span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-cover-soft/80">
                {t("dash.receivablesNote", { n: data.customerCount })}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span className="money text-[18px] leading-none">
                {formatMoney(data.receivable, locale, { decimals: false })}
              </span>
              <Icon
                name="chevronRight"
                className="size-3.5 text-cover-soft transition-transform group-hover:translate-x-0.5 rtl:-scale-x-100"
              />
            </span>
          </Link>

          <Link
            href="/suppliers"
            className="group flex items-center justify-between gap-3 border-t border-cover-line px-5 py-3 transition-colors hover:bg-white/[0.06]"
          >
            <span className="min-w-0">
              <span className="block text-[12px] text-cover-soft">{t("dash.youOwe")}</span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-cover-soft/80">
                {t("dash.payablesNote", { n: data.supplierCount })}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span className="money text-[18px] leading-none">
                {formatMoney(data.payable, locale, { decimals: false })}
              </span>
              <Icon
                name="chevronRight"
                className="size-3.5 text-cover-soft transition-transform group-hover:translate-x-0.5 rtl:-scale-x-100"
              />
            </span>
          </Link>
        </div>
      </section>

      {/* Profit is not money in hand, so it does not sit on the cover with the
          cash. A quiet ruled line, the way a ledger adds a memo. */}
      <div className="flex items-baseline justify-between gap-4 border-b border-line px-0.5 pb-3">
        <div className="min-w-0">
          <p className="text-[12.5px] text-ink-soft">{t("dash.profitMonth")}</p>
          <p className="mt-1 max-w-[36ch] text-[11px] leading-relaxed text-ink-faint">
            {t("dash.profitNote")}
          </p>
        </div>
        <p
          className={cn(
            "money shrink-0 text-[17px]",
            data.profit > 0 && "text-positive",
            data.profit < 0 && "text-negative",
            data.profit === 0 && "text-ink",
          )}
        >
          {formatMoney(data.profit, locale, { decimals: false })}
        </p>
      </div>

      {!data.ledgerBalanced && data.totalMinor !== 0 && (
        <Notice tone="negative" title={t("dash.unbalanced")}>
          {t("dash.unbalancedHint")}
        </Notice>
      )}

      <div className="grid gap-4">
        <div className="min-w-0">
          {showSetup ? (
            /* New ledger: the three steps that make the overview useful. They
               are a real sequence, so they carry numbers — and the next one is
               marked, because it is the only step to do now. */
            <Panel title={t("dash.setup")} hint={t("dash.setupHint")} flush>
              <ol className="divide-y divide-line">
                {setup.map((step, index) => (
                  <li key={step.key} className={index === 0 ? "bg-brand-soft/70" : undefined}>
                    <Link
                      href={step.href}
                      className="group flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-brand-soft/60 sm:px-5"
                    >
                      <span
                        className={cn(
                          "mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border text-[11px] font-medium",
                          index === 0
                            ? "border-brand/30 bg-surface text-brand"
                            : "border-line-strong text-ink-soft",
                        )}
                      >
                        {index + 1}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-medium text-ink">
                          {t(`dash.setup.${step.key}` as DictKey)}
                        </span>
                        <span className="mt-0.5 block text-[11.5px] leading-relaxed text-ink-soft">
                          {t(`dash.setup.${step.key}Body` as DictKey)}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "flex shrink-0 items-center gap-1 pt-0.5 text-[11.5px] font-medium transition-colors",
                          index === 0 ? "text-brand" : "text-ink-soft group-hover:text-brand",
                        )}
                      >
                        {t("dash.setupOpen")}
                        <Icon name="chevronRight" className="size-3.5 rtl:-scale-x-100" />
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            </Panel>
          ) : (
            /* 2. Attention ------------------------------------------------- */
            <Panel title={t("dash.attention")} flush>
              {data.attention.items.length === 0 ? (
                <div className="flex items-start gap-3 px-5 py-5">
                  <span className="grid size-9 shrink-0 place-items-center rounded-full bg-positive-soft text-positive">
                    <Icon name="check" className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-ink">{t("dash.attentionClear")}</p>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">
                      {t("dash.attentionClearHint")}
                    </p>
                  </div>
                </div>
              ) : (
                <ul className="divide-y divide-line">
                  {data.attention.items.map((item) => {
                    const href =
                      item.kind === "overdue"
                        ? "/customers"
                        : item.kind === "review"
                          ? "/transactions?verification=needs_review"
                          : "/customers";
                    const label =
                      item.kind === "overdue"
                        ? t("dash.attentionOverdue", { n: item.count })
                        : item.kind === "review"
                          ? t("dash.attentionReview", { n: item.count })
                          : t("dash.attentionUnapplied", { n: item.count });
                    return (
                      <li key={item.kind}>
                        <Link
                          href={href}
                          className="flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-paper/60 sm:px-5"
                        >
                          <span
                            className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-full ${
                              item.kind === "overdue"
                                ? "bg-accent-soft text-accent-ink"
                                : "bg-brand-soft text-brand"
                            }`}
                          >
                            <Icon
                              name={
                                item.kind === "overdue"
                                  ? "clock"
                                  : item.kind === "review"
                                    ? "alert"
                                    : "moneyIn"
                              }
                              className="size-4"
                            />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-[13px] font-medium text-ink">{label}</span>
                            <span className="mt-0.5 block text-[11.5px] leading-relaxed text-ink-faint">
                              {item.kind === "overdue"
                                ? item.bills?.length
                                  ? item.bills
                                      .map(
                                        (bill) =>
                                          `${bill.party_name} · ${bill.overdue_days} ${t("dash.days")}`,
                                      )
                                      .join(" · ")
                                  : t("dash.attentionOverdueHint")
                                : item.kind === "review"
                                  ? t("dash.attentionReviewHint")
                                  : t("dash.attentionUnappliedHint")}
                            </span>
                          </span>
                          <span className="shrink-0 text-end">
                            <span
                              className={`money block text-[13px] font-medium ${
                                item.kind === "overdue" ? "text-accent-ink" : "text-ink-soft"
                              }`}
                            >
                              {formatMoney(item.valueMinor, locale, { decimals: false })}
                            </span>
                            <Icon
                              name="chevronRight"
                              className="ms-auto mt-1 size-3.5 text-ink-faint rtl:-scale-x-100"
                            />
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>
          )}
        </div>

        {/* Natural-language entry ----------------------------------------- */}
        <div className="min-w-0">
          <Panel title={t("dash.tell")}>
            <TellForm locale={locale} />
          </Panel>
        </div>
      </div>

      {/* 3. Recent -------------------------------------------------------- */}
      <Panel
        title={t("dash.recent")}
        flush
        actions={
          <Link href="/transactions" className="btn-ghost">
            {t("action.viewAll")}
            <Icon name="arrowRight" className="size-3.5 rtl:-scale-x-100" />
          </Link>
        }
      >
        {data.recent.length === 0 ? (
          <EmptyState icon="transactions" title={t("dash.emptyTitle")} body={t("dash.emptyBody")} />
        ) : (
          <TransactionList rows={data.recent.slice(0, 6)} locale={locale} showAccount={false} />
        )}
      </Panel>
    </div>
  );
}
