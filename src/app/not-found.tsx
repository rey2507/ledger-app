import Link from "next/link";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";

export default async function NotFound() {
  const locale = await getLocale();
  const t = getTranslator(locale);

  return (
    <main className="grid min-h-screen place-items-center px-6">
      <div className="max-w-[420px] text-center">
        <p className="font-display text-[52px] leading-none text-line-strong">404</p>
        <h1 className="mt-3 font-display text-[26px] text-ink">{t("empty.notFound")}</h1>
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">{t("empty.notFoundHint")}</p>
        <Link href="/" className="btn-primary mt-5 inline-flex">
          {t("empty.goHome")}
        </Link>
      </div>
    </main>
  );
}
