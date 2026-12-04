import { RecoverStartForm } from "@/components/recover-forms";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export default async function RecoverPage() {
  const locale = await getLocale();
  const t = getTranslator(locale);

  return (
    <main className="grid min-h-dvh place-items-center bg-paper px-4 py-8">
      <div className="w-full max-w-[400px]">
        <div className="panel px-5 py-6 sm:px-6">
          <h1 className="font-display text-[24px] leading-tight text-ink">{t("recover.title")}</h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">{t("recover.subtitle")}</p>
          <RecoverStartForm locale={locale} />
          <div className="mt-5 border-t border-line pt-4 text-center">
            <a href="/login" className="text-[12px] text-brand underline-offset-4 hover:underline">
              {t("auth.phoneTitle")}
            </a>
          </div>
        </div>
      </div>
    </main>
  );
}
