import Link from "next/link";
import { AccountDialog } from "@/components/account-dialog";
import { Icon } from "@/components/icons";
import { EmptyState, PageHeader, Panel, StatStrip } from "@/components/ui";
import { ACCOUNT_KIND_LABELS } from "@/lib/domain";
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
          <div className="overflow-x-auto">
            <table className="rule-table min-w-[520px]">
              <thead>
                <tr>
                  <th scope="col">{t("account.name")}</th>
                  <th scope="col" className="hidden w-[120px] sm:table-cell">
                    {t("account.kind")}
                  </th>
                  <th scope="col" className="hidden w-[150px] text-end md:table-cell">
                    {t("account.in")}
                  </th>
                  <th scope="col" className="hidden w-[150px] text-end md:table-cell">
                    {t("account.out")}
                  </th>
                  <th scope="col" className="w-[170px] text-end">
                    {t("account.balance")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((account) => (
                  <tr key={account.id} className="relative">
                    <td>
                      <Link
                        href={`/accounts/${account.id}`}
                        className="flex items-center gap-2.5 text-[13.5px] font-medium text-ink after:absolute after:inset-0 after:content-['']"
                      >
                        <span className="grid size-7 place-items-center rounded-field border border-line bg-paper text-ink-soft">
                          <Icon
                            name={account.kind === "bank" ? "bank" : "accounts"}
                            className="size-3.5"
                          />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate">{account.name}</span>
                          <span className="mt-0.5 block text-[10.5px] font-normal text-ink-faint">
                            {account.institution}
                            {account.institution && account.masked_number ? " " : ""}
                            {account.masked_number ? `••${account.masked_number}` : ""}
                          </span>
                        </span>
                      </Link>
                    </td>
                    <td className="hidden sm:table-cell">
                      <span className="rounded-full border border-line bg-paper px-2 py-[2px] text-[11px] text-ink-soft">
                        {t(`accountKind.${account.kind}`)}
                      </span>
                    </td>
                    <td className="hidden text-end nums text-[12.5px] text-positive md:table-cell">
                      +{formatMoney(account.inflow_minor, locale)}
                    </td>
                    <td className="hidden text-end nums text-[12.5px] text-negative md:table-cell">
                      −{formatMoney(account.outflow_minor, locale)}
                    </td>
                    <td className="text-end">
                      <span className="nums text-[13.5px] font-medium text-ink">
                        {formatMoney(account.balance_minor, locale)}
                      </span>
                      <span className="mt-0.5 block text-[10.5px] text-ink-faint">
                        {t("account.openingShort")} {formatMoney(account.opening_balance_minor, locale)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <p className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-ink-faint">
        <Icon name="bank" className="mt-[1px] size-3.5 shrink-0" />
        {t("account.notConnectedHint")}
      </p>
    </div>
  );
}
