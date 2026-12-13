import { ReportForm } from "@/components/report-form";
import { PageHeader } from "@/components/ui";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";

/**
 * The one screen for a problem report. The form is short on purpose: a person
 * who is already confused by a fault should not have to classify it further.
 * The business, the person and the browser come from the session and the
 * request, so the form asks for none of them.
 */
export default async function ReportProblemPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const requested = typeof params.screen === "string" ? params.screen : undefined;

  return (
    <div className="mx-auto w-full max-w-[560px]">
      <PageHeader title={t("problem.title")} subtitle={t("problem.subtitle")} />
      <ReportForm locale={locale} defaultScreen={requested} />
    </div>
  );
}
