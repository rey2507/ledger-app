import { LanguagePicker } from "@/components/language-picker";
import { HomeLogo } from "@/components/home-logo";
import { saveLanguagesAction } from "@/lib/actions/languages";
import { requireWorkspace } from "@/lib/auth/context";
import { getTranslator } from "@/lib/i18n";
import { getUserLanguages } from "@/lib/languages/service";
import { getLocale } from "@/lib/workspace";
import { PRODUCT_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

/**
 * The language step, immediately after the welcome screen.
 *
 * Reached with a session, never in the middle of authentication: a language is
 * a preference attached to an account that already exists, so nothing here can
 * leave a half-created account behind.
 */
export default async function OnboardingLanguagesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const context = await requireWorkspace();
  const locale = await getLocale();
  const t = getTranslator(locale);
  const initial = await getUserLanguages(context.user.id);
  const errorCode = typeof params.error === "string" ? params.error : null;

  return (
    <main className="grid min-h-dvh place-items-center bg-paper px-4 py-8">
      <div className="w-full max-w-[520px]">
        <HomeLogo
          label={t("nav.goHome")}
          className="mb-5 inline-flex items-center gap-2.5"
          markClassName="size-9"
        >
          <div className="min-w-0">
            <p className="font-display text-[19px] leading-tight text-ink">{PRODUCT_NAME}</p>
            <p className="text-[11px] text-ink-faint">{t("language.stepProgress")}</p>
          </div>
        </HomeLogo>

        <div className="panel px-5 py-6 sm:px-6">
          <h1 className="font-display text-[24px] leading-tight text-ink">
            {t("language.stepTitle")}
          </h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
            {t("language.stepSubtitle")}
          </p>

          <LanguagePicker
            locale={locale}
            initial={initial}
            action={saveLanguagesAction}
            back="/onboarding/languages"
            next="/"
            submitLabel={t("language.onboardingNext")}
            errorCode={errorCode}
          />
        </div>

        <p className="mt-4 px-1 text-[11px] leading-relaxed text-ink-faint">
          {t("language.primaryHint")}
        </p>
      </div>
    </main>
  );
}
