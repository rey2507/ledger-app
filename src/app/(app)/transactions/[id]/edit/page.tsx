import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { TransactionForm } from "@/components/transaction-form";
import { getTranslator } from "@/lib/i18n";
import { formFromTransaction } from "@/lib/ledger";
import { getFormOptions } from "@/lib/queries/form-options";
import { getTransaction } from "@/lib/queries/transactions";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";

export default async function EditTransactionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business } = await requireWorkspace("transaction:write");
  const transaction = await getTransaction(business.id, id);

  if (!transaction) notFound();
  if (transaction.status !== "posted" || transaction.type === "reversal") {
    redirect(`/transactions/${id}`);
  }

  const options = await getFormOptions(business.id);
  const initial = formFromTransaction(transaction, business.timezone);

  return (
    <div className="mx-auto max-w-[860px]">
      <PageHeader
        title={t("form.editTitle", { ref: transaction.ref })}
        subtitle={t("form.editSubtitle")}
      />
      <TransactionForm
        locale={locale}
        mode="edit"
        transactionId={transaction.id}
        initial={initial}
        accounts={options.accounts}
        customers={options.customers}
        suppliers={options.suppliers}
        categories={options.categories}
      />
    </div>
  );
}
