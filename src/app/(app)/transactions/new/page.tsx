import { PageHeader } from "@/components/ui";
import { TransactionForm } from "@/components/transaction-form";
import { isEditableTxType } from "@/lib/domain";
import { emptyForm } from "@/lib/ledger";
import { getTranslator } from "@/lib/i18n";
import { getFormOptions } from "@/lib/queries/form-options";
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
  const options = await getFormOptions(business.id);

  const initial = emptyForm(business.timezone);
  const requested = typeof params.type === "string" ? params.type : "";
  if (isEditableTxType(requested)) initial.type = requested;

  return (
    <div className="mx-auto max-w-[860px]">
      <PageHeader title={t("form.newTitle")} subtitle={t("form.newSubtitle")} />
      <TransactionForm
        locale={locale}
        mode="create"
        initial={initial}
        accounts={options.accounts}
        customers={options.customers}
        suppliers={options.suppliers}
        categories={options.categories}
      />
    </div>
  );
}
