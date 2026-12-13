import Link from "next/link";
import { HomeLogo } from "@/components/home-logo";
import { Icon } from "@/components/icons";
import { PRODUCT_NAME } from "@/lib/brand";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";

/**
 * The public front door for a visitor with no session.
 *
 * `/` shows this page when nobody is signed in and the dashboard when someone
 * is, so the logo can always point at the same address. Nothing here reads a
 * ledger row; the only way in is the explicit sign-in link.
 */
export async function LandingPage() {
  const locale = await getLocale();
  const t = getTranslator(locale);

  return (
    <main className="grid min-h-dvh place-items-center bg-paper px-4 py-10">
      <div className="w-full max-w-[420px]">
        <HomeLogo
          label={t("nav.goHome")}
          className="mb-8 inline-flex items-center gap-2.5"
          markClassName="size-10"
        >
          <span className="font-display text-[21px] leading-tight text-ink">{PRODUCT_NAME}</span>
        </HomeLogo>

        <p className="eyebrow">{t("landing.eyebrow")}</p>
        <h1 className="mt-2 font-display text-[38px] leading-[1.04] tracking-[-0.02em] text-ink">
          {t("landing.title")}
        </h1>
        <p className="mt-3 text-[14px] leading-relaxed text-ink-soft">{t("landing.body")}</p>

        <div className="mt-7">
          <Link href="/login" className="btn-primary h-11 w-full">
            {t("landing.cta")}
          </Link>
          <p className="mt-2.5 px-1 text-[11.5px] leading-relaxed text-ink-faint">
            {t("landing.hint")}
          </p>
        </div>

        <div className="mt-8 flex items-start gap-1.5 border-t border-line pt-4 text-[11px] leading-relaxed text-ink-faint">
          <Icon name="lock" className="mt-[1px] size-3.5 shrink-0" />
          {t("auth.securityHint")}
        </div>

        <footer className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] leading-relaxed">
          <Link href="/privacy" className="text-ink-soft underline-offset-4 hover:text-ink hover:underline">
            {t("legal.privacy")}
          </Link>
          <span aria-hidden="true" className="text-ink-faint">·</span>
          <Link href="/terms" className="text-ink-soft underline-offset-4 hover:text-ink hover:underline">
            {t("legal.terms")}
          </Link>
          <span aria-hidden="true" className="text-ink-faint">·</span>
          <span className="text-ink-faint">{t("app.descriptor")}</span>
        </footer>
      </div>
    </main>
  );
}
