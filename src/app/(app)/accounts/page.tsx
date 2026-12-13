import Link from "next/link";
import { AccountDialog } from "@/components/account-dialog";
import { Icon } from "@/components/icons";
import { EmptyState, PageHeader, Panel, StatStrip } from "@/components/ui";
import { addDays } from "@/lib/format";
import { businessDate } from "@/lib/timezone";
import { getTranslator } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { listAccounts } from "@/lib/queries/accounts";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";

export default async function AccountsPage() {
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business } = await requireWorkspace();
  const today = businessDate(new Date(), business.timezone);
  const from = addDays(today, -29);
  const accounts = await listAccounts(business.id, from, today);

  const total = accounts.reduce((sum, account) => sum + Number(account.balance_minor), 0);
  const cash = accounts
    .filter((account) => account.kind === "cash")
    .reduce((sum, account) => sum + Number(account.balance_minor), 0);
  const bank = total - cash;

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("account.title")}
        subtitle={t("account.hint")}
        actions={<AccountDialog locale={locale} />}
      />

      <StatStrip
        items={[
          { label: t("account.total"), value: formatMoney(total, locale, { decimals: false }) },
          { label: t("dash.cash"), value: formatMoney(cash, locale, { decimals: false }) },
          { label: t("dash.bank"), value: formatMoney(bank, locale, { decimals: false }) },
          {
            label: t("account.count", { n: accounts.length }),
            value: String(accounts.length),
            note: t("account.notConnected"),
          },
        ]}
      />

      <Panel flush>
        {accounts.length === 0 ? (
          <EmptyState
            icon="accounts"
            title={t("account.empty")}
            body={t("account.newHint")}
            action={<AccountDialog locale={locale} />}
          />
        ) : (
          <ul className="divide-y divide-line">
            {accounts.map((account) => (
              <li key={account.id}>
                <Link
                  href={`/accounts/${account.id}`}
                  className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-paper/50 active:bg-paper/70 sm:px-5"
                >
                  <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-field border border-line bg-paper text-ink-soft">
                    <Icon
                      name={account.kind === "bank" ? "bank" : "accounts"}
                      className="size-4"
                    />
                  </span>

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-medium leading-snug text-ink">
                      {account.name}
                    </p>
                    <p className="mt-0.5 truncate text-[10.5px] text-ink-faint">
                      {t(`accountKind.${account.kind}`)}
                      {account.institution ? ` · ${account.institution}` : ""}
                      {account.masked_number ? ` ·••${account.masked_number}` : ""}
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-3 text-[10.5px]">
                      <span className="nums text-positive">
                        +{formatMoney(account.inflow_minor, locale)}
                      </span>
                      <span className="nums text-negative">
                        −{formatMoney(account.outflow_minor, locale)}
                      </span>
                    </p>
                  </div>

                  <div className="shrink-0 text-end">
                    <p className="nums whitespace-nowrap text-[13.5px] font-medium text-ink">
                      {formatMoney(account.balance_minor, locale)}
                    </p>
                    <p className="mt-0.5 whitespace-nowrap text-[10.5px] text-ink-faint">
                      {t("account.openingShort")}{" "}
                      {formatMoney(account.opening_balance_minor, locale)}
                    </p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <p className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-ink-faint">
        <Icon name="bank" className="mt-[1px] size-3.5 shrink-0" />
        {t("account.notConnectedHint")}
      </p>
    </div>
  );
}
