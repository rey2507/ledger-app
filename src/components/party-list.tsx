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
  // The totals are computed from the rows above, not from a second read of the
  // same table.
  const totals = partyTotals(parties, kind);
  const basePath = kind === "customer" ? "/customers" : "/suppliers";
  const isCustomer = kind === "customer";
  const labelRole: Record<string, string> = {
    distributor: t("party.chipDistributor"),
    stockist: t("party.chipStockist"),
    other: t("party.chipOther"),
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t(isCustomer ? "party.customers" : "party.suppliers")}
        subtitle={t(isCustomer ? "party.customersHint" : "party.suppliersHint")}
        actions={
          <>
            <Link href={isCustomer ? "/suppliers" : "/customers"} className="btn-secondary">
              <Icon name={isCustomer ? "suppliers" : "customers"} className="size-4" />
              {t(isCustomer ? "party.suppliers" : "party.customers")}
            </Link>
            <PartyDialog
              kind={kind}
              locale={locale}
              trigger={{
                label: t(isCustomer ? "party.newCustomer" : "party.newSupplier"),
                variant: "primary",
              }}
            />
          </>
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
            label: t("party.people"),
            value: String(totals.count),
          },
          {
            label: t("party.settled"),
            value: String(
              parties.filter(
                (party) => outstandingOf(party, kind) === 0 && advanceOf(party, kind) === 0,
              ).length,
            ),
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
          <ul className="divide-y divide-line">
            {parties.map((party) => {
              const outstanding = outstandingOf(party, kind);
              const advance = advanceOf(party, kind);
              const extraRoles = party.roles.filter(
                (role) => role !== "customer" && role !== "supplier",
              );
              return (
                <li key={party.id}>
                  <Link
                    href={`${basePath}/${party.id}`}
                    className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-paper/50 active:bg-paper/70 sm:px-5"
                  >
                    <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full bg-sunken text-[11px] font-semibold text-ink-soft">
                      {initials(party.name)}
                    </span>

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-medium leading-snug text-ink">
                        {party.name}
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10.5px] text-ink-faint">
                        <span className={cn("truncate", !party.city && "italic")}>
                          {party.city ?? t("party.notKnown")}
                        </span>
                        {party.phone && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="nums">{party.phone}</span>
                          </>
                        )}
                        {extraRoles.map((role) => (
                          <span key={role} className="rounded-full border border-line px-1.5 py-[0.5px]">
                            {labelRole[role] ?? role}
                          </span>
                        ))}
                      </p>
                      <p className="mt-0.5 truncate text-[10.5px] text-ink-faint">
                        {party.gstin ?? "—"}
                        <span aria-hidden="true"> · </span>
                        {t("report.entries")} {party.entries}
                        {party.last_activity ? (
                          <>
                            <span aria-hidden="true"> · </span>
                            {formatDate(party.last_activity, locale)}
                          </>
                        ) : null}
                      </p>
                    </div>

                    <div className="shrink-0 text-end">
                      {outstanding > 0 ? (
                        <p
                          className={cn(
                            "nums whitespace-nowrap text-[13.5px] font-medium",
                            isCustomer ? "text-positive" : "text-negative",
                          )}
                        >
                          {formatMoney(outstanding, locale)}
                        </p>
                      ) : advance > 0 ? (
                        <p className="nums whitespace-nowrap text-[13.5px] font-medium text-accent-ink">
                          {formatMoney(advance, locale)}
                        </p>
                      ) : (
                        <p className="text-[12px] text-ink-faint">{t("party.settled")}</p>
                      )}
                      {advance > 0 && outstanding > 0 && (
                        <p className="mt-0.5 whitespace-nowrap text-[10.5px] text-accent-ink">
                          {t("party.advance")}
                        </p>
                      )}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}
