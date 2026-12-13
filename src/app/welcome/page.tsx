import { WelcomeForm } from "@/components/welcome-form";
import { HomeLogo } from "@/components/home-logo";
import { requireWorkspace } from "@/lib/auth/context";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";
import { PRODUCT_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

/** Step 3. Reached with a valid session; nothing here is required. */
export default async function WelcomePage() {
  const context = await requireWorkspace();
  const locale = await getLocale();
  const t = getTranslator(locale);

  return (
    <main className="grid min-h-dvh place-items-center bg-paper px-4 py-8">
      <div className="w-full max-w-[420px]">
        <HomeLogo
          label={t("nav.goHome")}
          className="mb-5 inline-flex items-center gap-2.5"
          markClassName="size-9"
        >
          <p className="font-display text-[19px] leading-tight text-ink">{PRODUCT_NAME}</p>
        </HomeLogo>

        <div className="panel px-5 py-6 sm:px-6">
          <h1 className="font-display text-[24px] leading-tight text-ink">{t("welcome.title")}</h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">{t("welcome.subtitle")}</p>
          <WelcomeForm
            locale={locale}
            defaultName={context.user.name}
            defaultBusiness={context.business.name}
          />
        </div>

        <p className="mt-4 px-1 text-[11px] leading-relaxed text-ink-faint">
          {t("legal.welcomeNote")}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11px] leading-relaxed">
          <a href="/privacy" className="text-ink-soft underline-offset-4 hover:text-ink hover:underline">
            {t("legal.privacy")}
          </a>
          <span aria-hidden="true" className="text-ink-faint">·</span>
          <a href="/terms" className="text-ink-soft underline-offset-4 hover:text-ink hover:underline">
            {t("legal.terms")}
          </a>
        </p>
      </div>
    </main>
  );
}
