import Link from "next/link";
import { Icon } from "./icons";
import { PartyDialog } from "./party-dialog";
import { EmptyState, PageHeader, Panel, StatStrip } from "./ui";
import { cn, initials } from "@/lib/format";
import { formatDate, getTranslator, type Locale } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { listParties, partyTotals, outstandingOf, advanceOf } from "@/lib/queries/parties";

export async function PartyList({
  businessId,
  kind,
  locale,
  search,
}: {
  businessId: string;
  kind: "customer" | "supplier";
  locale: Locale;
  search: string;
}) {
  const t = getTranslator(locale);
  const parties = await listParties(businessId, kind, search);
  const totals = await partyTotals(businessId, kind);
  const basePath = kind === "customer" ? "/customers" : "/suppliers";
  const isCustomer = kind === "customer";

  return (
    <div className="space-y-5">
      <PageHeader
        title={t(isCustomer ? "party.customers" : "party.suppliers")}
        subtitle={t(isCustomer ? "party.customersHint" : "party.suppliersHint")}
        actions={
          <PartyDialog
            kind={kind}
            locale={locale}
            trigger={{
              label: t(isCustomer ? "party.newCustomer" : "party.newSupplier"),
              variant: "primary",
            }}
          />
        }
      />

      <StatStrip
        items={[
          {
            label: isCustomer ? t("dash.customersOwe") : t("dash.youOwe"),
            value: formatMoney(totals.outstanding, locale, { decimals: false }),
            tone: isCustomer ? "positive" : "negative",
          },
          {
            label: t("party.advance"),
            value: formatMoney(totals.advances, locale, { decimals: false }),
          },
          {
            label: t("party.count", { n: totals.count }),
            value: String(totals.count),
          },
          {
            label: t("party.settled"),
            value: String(
              parties.filter((party) => outstandingOf(party) === 0 && advanceOf(party) === 0).length,
            ),
            note: t("dash.recordedNote"),
          },
        ]}
      />

      <form
        method="get"
        action={basePath}
        className="panel flex flex-wrap items-center gap-2 px-4 py-3"
      >
        <div className="relative min-w-[200px] flex-1">
          <Icon
            name="search"
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint"
          />
          <input
            name="q"
            defaultValue={search}
            placeholder={t("party.searchPlaceholder")}
            aria-label={t("party.searchPlaceholder")}
            className="field h-9 ps-9"
          />
        </div>
        <button type="submit" className="btn-secondary h-9">
          {t("action.apply")}
        </button>
        {search && (
          <Link href={basePath} className="btn-ghost h-9">
            {t("action.clear")}
          </Link>
        )}
      </form>

      <Panel flush>
        {parties.length === 0 ? (
          <EmptyState
            icon="customers"
            title={t(isCustomer ? "party.empty" : "party.emptySupplier")}
            body={t("party.emptyHint")}
            action={
              <PartyDialog
                kind={kind}
                locale={locale}
                trigger={{
                  label: t(isCustomer ? "party.newCustomer" : "party.newSupplier"),
                  variant: "primary",
                }}
              />
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="rule-table min-w-[520px]">
              <thead>
                <tr>
                  <th scope="col">{t("party.name")}</th>
                  <th scope="col" className="hidden sm:table-cell">
                    {t("party.phone")}
                  </th>
                  <th scope="col" className="w-[150px] text-end">
                    {t("party.outstanding")}
                  </th>
                  <th scope="col" className="hidden w-[100px] text-end md:table-cell">
                    {t("report.entries")}
                  </th>
                  <th scope="col" className="hidden w-[130px] lg:table-cell">
                    {t("tx.column.date")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {parties.map((party) => {
                  const outstanding = outstandingOf(party);
                  const advance = advanceOf(party);
                  return (
                    <tr key={party.id} className="relative">
                      <td>
                        <div className="flex items-center gap-2.5">
                          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-sunken text-[10.5px] font-semibold text-ink-soft">
                            {initials(party.name)}
                          </span>
                          <div className="min-w-0">
                            <Link
                              href={`${basePath}/${party.id}`}
                              className="block truncate text-[13.5px] font-medium text-ink after:absolute after:inset-0 after:content-['']"
                            >
                              {party.name}
                            </Link>
                            {party.gstin && (
                              <span className="mt-0.5 block truncate font-mono text-[10px] text-ink-faint">
                                {party.gstin}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="hidden text-[12.5px] text-ink-soft sm:table-cell">
                        {party.phone ?? "—"}
                      </td>
                      <td className="text-end">
                        {outstanding > 0 ? (
                          <span
                            className={cn(
                              "nums text-[13px] font-medium",
                              isCustomer ? "text-positive" : "text-negative",
                            )}
                          >
                            {formatMoney(outstanding, locale)}
                          </span>
                        ) : advance > 0 ? (
                          <span className="nums text-[13px] text-accent-ink">
                            {formatMoney(advance, locale)}
                          </span>
                        ) : (
                          <span className="text-[12px] text-ink-faint">{t("party.settled")}</span>
                        )}
                        {advance > 0 && outstanding > 0 && (
                          <span className="mt-0.5 block text-[10.5px] text-accent-ink">
                            {t("party.advance")}
                          </span>
                        )}
                      </td>
                      <td className="hidden text-end nums text-[12.5px] text-ink-soft md:table-cell">
                        {party.entries}
                      </td>
                      <td className="hidden text-[12px] text-ink-faint lg:table-cell">
                        {party.last_activity ? formatDate(party.last_activity, locale) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
