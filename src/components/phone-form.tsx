"use client";

import { useActionState, useRef, useState } from "react";
import type { CountryCode } from "libphonenumber-js";
import { startPhoneAction, type FormState } from "@/lib/actions/phone-auth";
import { parsePhone } from "@/lib/auth/phone";
import { CountryPicker } from "@/components/country-picker";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";

const INITIAL: FormState = { status: "idle" };
type Validation = "" | "required" | "invalid";

function messageFor(
  state: FormState,
  validation: Validation,
  t: ReturnType<typeof getTranslator>,
): string {
  if (validation === "required") return t("auth.phoneRequired");
  if (validation === "invalid") return t("auth.phoneInvalid");
  if (state.status !== "error") return "";
  if (state.message === "invalid_phone") return t("auth.phoneInvalid");
  if (state.message === "throttled") {
    return t("auth.throttled", { seconds: state.retryAfterSeconds ?? 60 });
  }
  if (state.message === "sms_unavailable") return t("auth.smsUnavailable");
  return t("auth.phoneHint");
}

export function PhoneForm({ locale, next }: { locale: Locale; next: string }) {
  const t = getTranslator(locale);
  const [state, formAction, pending] = useActionState(startPhoneAction, INITIAL);
  const [country, setCountry] = useState<CountryCode>("IN");
  const [phone, setPhone] = useState("");
  const [validation, setValidation] = useState<Validation>("");
  const phoneRef = useRef<HTMLInputElement>(null);
  const message = messageFor(state, validation, t);
  const phoneError =
    Boolean(validation) || (state.status === "error" && state.message === "invalid_phone");

  function changePhone(nextPhone: string) {
    setPhone(nextPhone);
    setValidation("");
    const trimmed = nextPhone.trim();
    if (trimmed.startsWith("+")) {
      const parsed = parsePhone(trimmed);
      if (parsed?.country) setCountry(parsed.country);
    }
  }

  function changeCountry(nextCountry: CountryCode) {
    // Keep the number, not the old dialling code. A pasted +91 value becomes
    // its national digits before it is read under the new country's rules.
    if (phone.trim().startsWith("+")) {
      const parsed = parsePhone(phone, country);
      if (parsed) setPhone(parsed.nationalNumber);
    }
    setCountry(nextCountry);
    setValidation("");
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    if (!phone.trim()) {
      event.preventDefault();
      setValidation("required");
      requestAnimationFrame(() => phoneRef.current?.focus());
      return;
    }
    if (!parsePhone(phone, country)) {
      event.preventDefault();
      setValidation("invalid");
      requestAnimationFrame(() => phoneRef.current?.focus());
    }
  }

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="mt-5 space-y-4">
      <input type="hidden" name="next" value={next} />
      <input type="hidden" name="country" value={country} />
      <div>
        <label htmlFor="phone" className="label">
          {t("auth.phoneLabel")}
          <span aria-hidden="true" className="ml-0.5 text-negative">
            *
          </span>
          <span className="sr-only"> {t("form.required")}</span>
        </label>
        <div className="flex items-stretch gap-2">
          <CountryPicker locale={locale} value={country} onChange={changeCountry} />
          <input
            ref={phoneRef}
            id="phone"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            enterKeyHint="go"
            required
            aria-required="true"
            aria-invalid={phoneError || undefined}
            aria-describedby={phoneError ? "phone-hint phone-error" : "phone-hint"}
            autoFocus
            maxLength={24}
            value={phone}
            onChange={(event) => changePhone(event.target.value)}
            onBlur={() => {
              if (phone.trim() && !parsePhone(phone, country)) setValidation("invalid");
            }}
            placeholder={t("auth.phonePlaceholder")}
            className="field h-12 min-w-0 flex-1 text-[17px] tracking-wide"
          />
        </div>
        <p id="phone-hint" className="mt-1.5 text-[11.5px] leading-relaxed text-ink-faint">
          {t("auth.phoneHint")}
        </p>
      </div>

      {message && (
        <p
          id={phoneError ? "phone-error" : undefined}
          role="alert"
          className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] leading-relaxed text-negative"
        >
          {message}
        </p>
      )}

      <button type="submit" disabled={pending} className="btn-primary h-12 w-full justify-center text-[15px]">
        {pending ? t("auth.sending") : t("auth.continue")}
      </button>
    </form>
  );
}
