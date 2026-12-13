import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthMethodBar } from "@/components/auth-method-bar";
import { LoginForm } from "@/components/login-form";
import { HomeLogo } from "@/components/home-logo";
import { getWorkspace } from "@/lib/auth/context";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";
import { PRODUCT_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

/**
 * Secondary sign-in for accounts that still use email and password (staff
 * accounts created before phone sign-in, and the operator's own login). New
 * accounts never see this screen.
 */
export default async function PasswordLoginPage({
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

  return (
    <main className="grid min-h-dvh place-items-center bg-paper px-4 py-8">
      <div className="w-full max-w-[400px]">
        <HomeLogo
          label={t("nav.goHome")}
          className="mb-6 inline-flex items-center gap-2.5"
          markClassName="size-9"
        >
          <p className="font-display text-[19px] leading-tight text-ink">{PRODUCT_NAME}</p>
        </HomeLogo>

        <div className="panel px-5 py-6 sm:px-6">
          <AuthMethodBar locale={locale} active="email" next={next} />

          <h1 className="mt-5 font-display text-[24px] leading-tight text-ink">{t("auth.title")}</h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">{t("auth.subtitle")}</p>
          <LoginForm locale={locale} next={next} />
          <p className="mt-5 border-t border-line pt-4 text-[12px] leading-relaxed text-ink-soft">
            {t("auth.emailSignupHint")}{" "}
            <Link
              href={`/login${next && next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}`}
              className="text-brand underline-offset-4 hover:underline"
            >
              {t("auth.usePhone")}
            </Link>
          </p>
        </div>
      </div>
    </main>
  );
}
