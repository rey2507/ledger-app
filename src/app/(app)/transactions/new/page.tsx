import Link from "next/link";
import { PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { TransactionForm } from "@/components/transaction-form";
import { isEditableTxType, METHOD_FOR_ACCOUNT_KIND } from "@/lib/domain";
import { emptyForm } from "@/lib/ledger";
import { getTranslator } from "@/lib/i18n";
import { getFormOptions } from "@/lib/queries/form-options";
import { recentFormDefaults } from "@/lib/queries/recent";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";

export default async function NewTransactionPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business } = await requireWorkspace("transaction:write");
  const [options, recent] = await Promise.all([
    getFormOptions(business.id),
    recentFormDefaults(business.id),
  ]);

  const initial = emptyForm(business.timezone);
  const text = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");

  const requested = text("type");
  if (isEditableTxType(requested)) initial.type = requested;

  // A draft handed over from the review screen arrives already filled.
  if (text("amount")) initial.amount = text("amount").slice(0, 20);
  if (text("date") && /^\d{4}-\d{2}-\d{2}$/.test(text("date"))) initial.date = text("date");
  if (text("description")) initial.description = text("description").slice(0, 200);
  if (text("partyId")) initial.partyId = text("partyId");
  if (text("referenceNo")) initial.referenceNo = text("referenceNo").slice(0, 40);

  // Smart defaults: the account and category this business used last, so the
  // two questions most likely to be repeated are already answered.
  if (!initial.accountId && recent.accountId) initial.accountId = recent.accountId;
  const account = options.accounts.find((entry) => entry.id === initial.accountId);
  if (account) initial.method = METHOD_FOR_ACCOUNT_KIND[account.kind];
  const categorySide =
    initial.type === "income" || initial.type === "credit_sale" ? "income" : "expense";
  if (!initial.categoryId && recent.categoryByKind[categorySide]) {
    initial.categoryId = recent.categoryByKind[categorySide] as string;
  }

  const prefilled =
    Boolean(text("amount")) ||
    Boolean(recent.accountId) ||
    Boolean(initial.categoryId) ||
    initial.date !== emptyForm(business.timezone).date;

  return (
    <div className="mx-auto max-w-[860px]">
      <PageHeader
        title={t("form.newTitle")}
        subtitle={t("form.newSubtitle")}
        actions={
          <Link href="/intake" className="btn-secondary h-9">
            <Icon name="sparkle" className="size-4" />
            {t("intake.title")}
          </Link>
        }
      />
      {prefilled && (
        <p className="mb-3 flex items-center gap-2 rounded-field border border-brand/20 bg-brand-soft/50 px-3 py-2 text-[11.5px] text-brand">
          <Icon name="sparkle" className="size-3.5 shrink-0" />
          {t("form.prefilled")}
        </p>
      )}
      <TransactionForm
        locale={locale}
        mode="create"
        initial={initial}
        accounts={options.accounts}
        customers={options.customers}
        suppliers={options.suppliers}
        categories={options.categories}
        recentDescriptions={recent.descriptions}
      />
    </div>
  );
}
