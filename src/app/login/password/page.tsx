import { redirect } from "next/navigation";
import { LoginForm } from "@/components/login-form";
import { Icon } from "@/components/icons";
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
        <div className="mb-6 flex items-center gap-2.5">
          <span className="grid size-9 place-items-center rounded-field border border-line bg-surface text-brand">
            <Icon name="overview" className="size-4.5" />
          </span>
          <p className="font-display text-[19px] leading-tight text-ink">{PRODUCT_NAME}</p>
        </div>

        <div className="panel px-5 py-6 sm:px-6">
          <h1 className="font-display text-[24px] leading-tight text-ink">{t("auth.title")}</h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">{t("auth.subtitle")}</p>
          <LoginForm locale={locale} next={next} />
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
