import { redirect } from "next/navigation";
import { OtpForm } from "@/components/otp-form";
import { HomeLogo } from "@/components/home-logo";
import { getWorkspace } from "@/lib/auth/context";
import { challengeInfo } from "@/lib/auth/verification/otp";
import { maskPhone } from "@/lib/auth/phone";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";
import { PRODUCT_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

export default async function CodePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);

  const context = await getWorkspace();
  if (context) redirect("/");

  const challengeId = typeof params.c === "string" ? params.c : "";
  const next = typeof params.next === "string" ? params.next : "/";
  const challenge = challengeId ? await challengeInfo(challengeId) : null;
  if (!challenge) redirect("/login");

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
          <h1 className="font-display text-[24px] leading-tight text-ink">{t("auth.codeTitle")}</h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
            {t("auth.codeSubtitle", { phone: maskPhone(challenge.phoneE164) })}
          </p>
          <OtpForm locale={locale} challengeId={challengeId} next={next} resendIn={0} />
        </div>
      </div>
    </main>
  );
}
