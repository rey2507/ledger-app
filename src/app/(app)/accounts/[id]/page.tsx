import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icons";
import { EmptyState, PageHeader, Panel, StatStrip } from "@/components/ui";
import { TransactionList } from "@/components/transaction-list";
import { ACCOUNT_KIND_LABELS } from "@/lib/domain";
import { addDays } from "@/lib/format";
import { businessDate } from "@/lib/timezone";
import { formatDate, getTranslator } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { getAccount } from "@/lib/queries/accounts";
import { listTransactionsForAccount } from "@/lib/queries/transactions";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";

export default async function AccountDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business } = await requireWorkspace();
  const today = businessDate(new Date(), business.timezone);
  const from = addDays(today, -29);
  const account = await getAccount(business.id, id, from, today);
  if (!account) notFound();

  const transactions = await listTransactionsForAccount(business.id, account.id, 60);

  return (
    <div className="space-y-5">
      <Link href="/accounts" className="btn-ghost -ms-2">
        <Icon name="arrowLeft" className="size-3.5 rtl:-scale-x-100" />
        {t("account.title")}
      </Link>

      <PageHeader
        title={account.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2">
            <span>{t(`accountKind.${account.kind}`)}</span>
            {account.institution && <span>{account.institution}</span>}
            {account.masked_number && <span className="nums">••{account.masked_number}</span>}
            <span className="rounded-full border border-line bg-surface px-2 py-[1px] text-[10.5px] text-ink-faint">
              {t("account.notConnected")}
            </span>
          </span>
        }
        actions={
          <Link href="/transactions/new?type=transfer" className="btn-secondary h-9">
            <Icon name="transfer" className="size-4" />
            {t("account.transfer")}
          </Link>
        }
      />

      <div className="panel flex flex-wrap items-end justify-between gap-4 px-5 py-5">
        <div>
          <p className="text-[12px] text-ink-faint">{t("account.balance")}</p>
          <p className="mt-1 nums font-display text-[38px] leading-none text-ink">
            {formatMoney(account.balance_minor, locale)}
          </p>
          <p className="mt-2 text-[11.5px] text-ink-faint">
            {t("account.opening")} {formatMoney(account.opening_balance_minor, locale)}
            {account.opening_date ? ` — ${formatDate(account.opening_date, locale, "medium")}` : ""}
          </p>
        </div>
        <div className="flex items-start gap-1.5 rounded-field border border-line bg-paper px-3 py-2 text-[11px] leading-relaxed text-ink-faint">
          <Icon name="bank" className="mt-[1px] size-3.5 shrink-0" />
          <span className="max-w-[34ch]">{t("account.notConnectedHint")}</span>
        </div>
      </div>

      <StatStrip
        items={[
          {
            label: `${t("account.in")} · 30d`,
            value: formatMoney(account.inflow_minor, locale, { decimals: false }),
            tone: "positive",
          },
          {
            label: `${t("account.out")} · 30d`,
            value: formatMoney(account.outflow_minor, locale, { decimals: false }),
            tone: "negative",
          },
          {
            label: t("report.entries"),
            value: String(account.entries),
            note: `${formatDate(from, locale, "short")} – ${formatDate(today, locale, "short")}`,
          },
          {
            label: t("account.total"),
            value: formatMoney(account.balance_minor, locale, { decimals: false }),
          },
        ]}
      />

      <Panel title={t("account.activity")} flush>
        {transactions.length === 0 ? (
          <EmptyState title={t("tx.nothing")} body={t("tx.noneHint")} />
        ) : (
          <TransactionList rows={transactions} locale={locale} showAccount={false} />
        )}
      </Panel>
    </div>
  );
}
