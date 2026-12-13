"use client";

import { useActionState } from "react";
import { skipWelcomeAction, welcomeAction, type FormState } from "@/lib/actions/phone-auth";
import { getTranslator, type Locale } from "@/lib/i18n";

const INITIAL: FormState = { status: "idle" };

export function WelcomeForm({
  locale,
  defaultName,
  defaultBusiness,
}: {
  locale: Locale;
  defaultName: string;
  defaultBusiness: string;
}) {
  const t = getTranslator(locale);
  const [state, formAction, pending] = useActionState(welcomeAction, INITIAL);

  return (
    <div className="mt-6">
      <form action={formAction} className="space-y-5">
        <div>
          <label htmlFor="name" className="label">
            {t("welcome.name")}
          </label>
          <input
            id="name"
            name="name"
            type="text"
            autoComplete="name"
            defaultValue={defaultName === "Owner" ? "" : defaultName}
            placeholder="Meera"
            className="field h-12 text-[16px]"
          />
        </div>

        <div>
          <label htmlFor="businessName" className="label">
            {t("welcome.businessName")}
          </label>
          <input
            id="businessName"
            name="businessName"
            type="text"
            autoComplete="organization"
            defaultValue={defaultBusiness === "My business" ? "" : defaultBusiness}
            placeholder="Kaveri Electricals"
            className="field h-12 text-[16px]"
          />
        </div>

        {/* The language question is asked once, on the language step that
            follows this screen. Asking again here would be the same question
            twice, so this form leaves the language and the optional business
            type to that step and to Settings. */}
        <details className="rounded-field border border-line bg-paper/40 px-3 py-2">
          <summary className="cursor-pointer text-[12px] font-medium text-ink-soft">
            {t("welcome.businessType")}
          </summary>
          <select
            id="businessType"
            name="businessType"
            defaultValue=""
            aria-label={t("welcome.businessType")}
            className="field mt-2 h-11 text-[14px]"
          >
            <option value="">{t("welcome.type.skip")}</option>
            <option value="retail">{t("welcome.type.retail")}</option>
            <option value="wholesale">{t("welcome.type.wholesale")}</option>
            <option value="services">{t("welcome.type.services")}</option>
            <option value="manufacturing">{t("welcome.type.manufacturing")}</option>
            <option value="food">{t("welcome.type.food")}</option>
            <option value="other">{t("welcome.type.other")}</option>
          </select>
        </details>

        {state.status === "error" && (
          <p role="alert" className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative">
            {t("auth.invalid")}
          </p>
        )}

        <button type="submit" disabled={pending} className="btn-primary h-12 w-full justify-center text-[15px]">
          {t("welcome.finish")}
        </button>
        <button
          type="submit"
          formAction={skipWelcomeAction}
          className="min-h-12 w-full px-2 text-[13px] text-ink-soft underline-offset-4 hover:underline"
        >
          {t("welcome.skip")}
        </button>
      </form>

      <p className="mt-3 text-[11.5px] leading-relaxed text-ink-faint">{t("welcome.hint")}</p>
    </div>
  );
}
