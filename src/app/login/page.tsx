import { redirect } from "next/navigation";
import { Icon } from "@/components/icons";
import { getWorkspace } from "@/lib/auth/context";
import { getTranslator } from "@/lib/i18n";
import { LOCALES, LOCALE_META } from "@/lib/i18n/config";
import { setSignupLocaleAction } from "@/lib/actions/phone-auth";
import { getLocale } from "@/lib/workspace";
import { verificationMethods } from "@/lib/auth/verification/service";
import { AuthMethodBar } from "@/components/auth-method-bar";
import { PhoneForm } from "@/components/phone-form";
import { TruecallerButton } from "@/components/truecaller-button";
import { HomeLogo } from "@/components/home-logo";
import { PRODUCT_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);

  const context = await getWorkspace();
  if (context) redirect("/");

  const next = typeof params.next === "string" ? params.next : "/";
  const recovered = params.recovered === "1";
  const methods = await verificationMethods();

  return (
    <main className="grid min-h-dvh place-items-center bg-paper px-4 py-8">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 flex items-center justify-between gap-2.5">
          <HomeLogo
            label={t("nav.goHome")}
            className="inline-flex items-center gap-2.5"
            markClassName="size-9"
          >
            <p className="font-display text-[19px] leading-tight text-ink">{PRODUCT_NAME}</p>
          </HomeLogo>

          <form action={setSignupLocaleAction} className="flex items-center gap-1">
            <input type="hidden" name="back" value="/login" />
            <label htmlFor="signup-locale" className="sr-only">
              {t("auth.language")}
            </label>
            <select
              id="signup-locale"
              name="locale"
              defaultValue={locale}
              className="rounded-field border border-line bg-surface px-2 py-1.5 text-[12px] text-ink-soft"
            >
              {LOCALES.map((code) => (
                <option key={code} value={code}>
                  {LOCALE_META[code].native}
                </option>
              ))}
            </select>
            <button type="submit" className="rounded-field px-1.5 py-1 text-[12px] text-brand">
              ✓
            </button>
          </form>
        </div>

        <div className="panel px-5 py-6 sm:px-6">
          <AuthMethodBar locale={locale} active="phone" next={next} />

          <h1 className="mt-5 font-display text-[24px] leading-tight text-ink">{t("auth.phoneTitle")}</h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">{t("auth.phoneSubtitle")}</p>

          {recovered && (
            <p className="mt-4 rounded-field border border-line bg-paper px-3 py-2 text-[12px] leading-relaxed text-ink-soft">
              {t("auth.recovered")}
            </p>
          )}

          <TruecallerButton
            locale={locale}
            next={next}
            available={methods.truecaller.available}
          />

          {!methods.otp.ready && (
            <p className="mt-4 rounded-field border border-line bg-paper px-3 py-2 text-[12px] leading-relaxed text-ink-soft">
              {t("auth.smsUnavailable")}
            </p>
          )}

          <PhoneForm locale={locale} next={next} />
        </div>

        <p className="mt-4 flex items-start gap-1.5 px-1 text-[11px] leading-relaxed text-ink-faint">
          <Icon name="lock" className="mt-[1px] size-3.5 shrink-0" />
          {t("auth.securityHint")}
        </p>
        <p className="mt-2 px-1 text-[11px] leading-relaxed text-ink-faint">
          <a href="/recover" className="underline-offset-4 hover:underline">
            {t("recover.title")}
          </a>
        </p>
        <p className="mt-3 px-1 text-[11px] leading-relaxed text-ink-faint">
          {t("legal.loginNote")}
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
