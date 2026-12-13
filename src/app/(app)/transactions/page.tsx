import Link from "next/link";
import { Icon } from "@/components/icons";
import { EmptyState, PageHeader, Panel } from "@/components/ui";
import { TransactionList } from "@/components/transaction-list";
import {
  METHOD_LABELS,
  PAYMENT_METHODS,
  TX_META,
  VERIFICATION_STATUSES,
  isEditableTxType,
} from "@/lib/domain";
import { getTranslator, type DictKey } from "@/lib/i18n";
import { parseAmount } from "@/lib/money";
import {
  accountOptionsQuery,
  categoryOptionsQuery,
  partyOptionsQuery,
  type AccountOption,
  type CategoryOption,
  type PartyOption,
} from "@/lib/queries/form-options";
import {
  transactionsPageFromRows,
  transactionsQueries,
  type TxFilters,
} from "@/lib/queries/transactions";
import { readQueries } from "@/lib/db";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";

export const dynamic = "force-dynamic";

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business } = await requireWorkspace();

  const get = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
  const min = get("min") ? parseAmount(get("min")) : null;
  const max = get("max") ? parseAmount(get("max")) : null;

  const filters: TxFilters = {
    q: get("q"),
    from: get("from"),
    to: get("to"),
    type: get("type"),
    method: get("method"),
    partyId: get("party"),
    accountId: get("account"),
    categoryId: get("category"),
    status: get("status"),
    verification: get("verification"),
    minMinor: min?.ok ? min.minor : null,
    maxMinor: max?.ok ? max.minor : null,
    page: Number(get("page")) || 1,
    pageSize: 25,
  };

  // The page rows, the count and the three filter lists in one database
  // request. Everything here is independent; none of it uses another's result.
  const queries = transactionsQueries(business.id, filters);
  const data = await readQueries({
    total: queries.total,
    pageRows: queries.rows,
    accounts: accountOptionsQuery(business.id),
    parties: partyOptionsQuery(business.id),
    categories: categoryOptionsQuery(business.id),
  });
  const result = transactionsPageFromRows(filters, data.total[0], data.pageRows);
  const accounts = data.accounts as unknown as AccountOption[];
  const parties = data.parties as unknown as PartyOption[];
  const categories = data.categories as unknown as CategoryOption[];
  // A search is not a reason to unfold the advanced panel: it is opened by a
  // filter the person actually chose there.
  const advancedFilters = Boolean(
    filters.from ||
      filters.to ||
      filters.type ||
      filters.method ||
      filters.partyId ||
      filters.accountId ||
      filters.categoryId ||
      filters.status ||
      filters.verification ||
      filters.minMinor ||
      filters.maxMinor,
  );
  const hasFilters = Boolean(filters.q) || advancedFilters;

  const pageHref = (page: number) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === "string" && value) next.set(key, value);
    }
    next.set("page", String(page));
    return `/transactions?${next.toString()}`;
  };

  const start = result.total === 0 ? 0 : (result.page - 1) * result.pageSize + 1;
  const end = Math.min(result.total, result.page * result.pageSize);
  const totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));

  return (
    <div className="space-y-4 sm:space-y-5">
      <PageHeader
        title={t("tx.title")}
        actions={
          <Link href="/transactions/new" className="btn-primary h-10 sm:h-9">
            <Icon name="plus" className="size-4" />
            {t("tx.new")}
          </Link>
        }
      />

      {/* The search field lives once, in the header. Kept here as a hidden field
          so applying a filter does not drop the text the person already typed. */}
      <form method="get" action="/transactions" className="panel px-3 py-3 sm:px-4">
        {filters.q && <input type="hidden" name="q" defaultValue={filters.q} />}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="col-span-2 sm:col-span-1">
            <label htmlFor="type" className="label">
              {t("tx.column.type")}
            </label>
            <select id="type" name="type" defaultValue={filters.type} className="field h-10 sm:h-9">
              <option value="">{t("tx.allTypes")}</option>
              {Object.entries(TX_META)
                .filter(([key]) => isEditableTxType(key) || key === "reversal")
                .map(([key]) => (
                  <option key={key} value={key}>
                    {t(`type.${key}` as DictKey)}
                  </option>
                ))}
            </select>
          </div>
          <div className="col-span-2 min-[360px]:col-span-1">
            <label htmlFor="from" className="label">
              {t("tx.from")}
            </label>
            <input
              id="from"
              type="date"
              name="from"
              defaultValue={filters.from}
              className="field h-10 sm:h-9"
            />
          </div>
          <div className="col-span-2 min-[360px]:col-span-1">
            <label htmlFor="to" className="label">
              {t("tx.to")}
            </label>
            <input
              id="to"
              type="date"
              name="to"
              defaultValue={filters.to}
              className="field h-10 sm:h-9"
            />
          </div>
          <div className="col-span-2 flex items-end gap-2 sm:col-span-1">
            <button type="submit" className="btn-secondary h-10 flex-1 sm:h-9">
              {t("action.apply")}
            </button>
            {hasFilters && (
              <Link href="/transactions" className="btn-ghost h-10 sm:h-9">
                {t("action.clear")}
              </Link>
            )}
          </div>
        </div>

        <details className="mt-3 border-t border-line pt-3" open={advancedFilters}>
          <summary className="flex min-h-[36px] cursor-pointer list-none items-center gap-1.5 text-[12px] font-medium text-ink-soft [&::-webkit-details-marker]:hidden">
            <Icon name="settings" className="size-3.5" />
            {t("action.filters")}
          </summary>
          <div className="mt-2 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            <div>
              <label htmlFor="method" className="label">
                {t("form.method")}
              </label>
              <select id="method" name="method" defaultValue={filters.method} className="field h-10 sm:h-9">
                <option value="">{t("tx.allMethods")}</option>
                {PAYMENT_METHODS.filter((method) => method !== "credit").map((method) => (
                  <option key={method} value={method}>
                    {METHOD_LABELS[method]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="account" className="label">
                {t("tx.column.account")}
              </label>
              <select id="account" name="account" defaultValue={filters.accountId} className="field h-10 sm:h-9">
                <option value="">{t("tx.allAccounts")}</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="party" className="label">
                {t("party.name")}
              </label>
              <select id="party" name="party" defaultValue={filters.partyId} className="field h-10 sm:h-9">
                <option value="">{t("tx.allParties")}</option>
                {parties.map((party) => (
                  <option key={party.id} value={party.id}>
                    {party.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="category" className="label">
                {t("form.category")}
              </label>
              <select id="category" name="category" defaultValue={filters.categoryId} className="field h-10 sm:h-9">
                <option value="">{t("tx.allCategories")}</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="verification" className="label">
                {t("tx.column.status")}
              </label>
              <select
                id="verification"
                name="verification"
                defaultValue={filters.verification}
                className="field h-10 sm:h-9"
              >
                <option value="">{t("tx.allVerification")}</option>
                {VERIFICATION_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {t(`verify.${status}`)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="status" className="label">
                {t("status.posted")}
              </label>
              <select id="status" name="status" defaultValue={filters.status} className="field h-10 sm:h-9">
                <option value="">{t("tx.allStatuses")}</option>
                <option value="posted">{t("status.posted")}</option>
                <option value="reversed">{t("status.reversed")}</option>
              </select>
            </div>
            <div>
              <label htmlFor="min" className="label">
                {t("tx.amountMin")}
              </label>
              <input
                id="min"
                name="min"
                defaultValue={get("min")}
                inputMode="decimal"
                className="field h-10 nums sm:h-9"
                placeholder="0"
              />
            </div>
            <div>
              <label htmlFor="max" className="label">
                {t("tx.amountMax")}
              </label>
              <input
                id="max"
                name="max"
                defaultValue={get("max")}
                inputMode="decimal"
                className="field h-10 nums sm:h-9"
                placeholder="100000"
              />
            </div>
          </div>
        </details>
      </form>

      <Panel flush>
        {result.rows.length === 0 ? (
          <EmptyState
            title={t("tx.none")}
            body={hasFilters ? t("tx.noneHint") : t("dash.emptyBody")}
            action={
              hasFilters ? (
                <Link href="/transactions" className="btn-secondary">
                  {t("tx.clearFilters")}
                </Link>
              ) : (
                <Link href="/transactions/new" className="btn-primary">
                  <Icon name="plus" className="size-4" />
                  {t("action.addEntry")}
                </Link>
              )
            }
          />
        ) : (
          <TransactionList rows={result.rows} locale={locale} />
        )}

        {result.rows.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3">
            <p className="text-[11.5px] text-ink-faint">
              {start}–{end} / {result.total}
            </p>
            <div className="flex items-center gap-2">
              {result.page > 1 && (
                <Link href={pageHref(result.page - 1)} className="btn-secondary h-9 px-2.5 text-[12px]">
                  <Icon name="arrowLeft" className="size-3.5 rtl:-scale-x-100" />
                  {t("tx.from")}
                </Link>
              )}
              <span className="nums text-[11.5px] text-ink-faint">
                {result.page} / {totalPages}
              </span>
              {result.page < totalPages && (
                <Link href={pageHref(result.page + 1)} className="btn-secondary h-9 px-2.5 text-[12px]">
                  {t("tx.to")}
                  <Icon name="arrowRight" className="size-3.5 rtl:-scale-x-100" />
                </Link>
              )}
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
