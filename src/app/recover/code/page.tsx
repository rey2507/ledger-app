import { redirect } from "next/navigation";
import { RecoverConfirmForm } from "@/components/recover-forms";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export default async function RecoverCodePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const requestId = typeof params.r === "string" ? params.r : "";
  if (!requestId) redirect("/recover");

  return (
    <main className="grid min-h-dvh place-items-center bg-paper px-4 py-8">
      <div className="w-full max-w-[400px]">
        <div className="panel px-5 py-6 sm:px-6">
          <h1 className="font-display text-[24px] leading-tight text-ink">{t("recover.codeTitle")}</h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
            {t("recover.hint")}
          </p>
          <RecoverConfirmForm locale={locale} requestId={requestId} />
        </div>
      </div>
    </main>
  );
}
