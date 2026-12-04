"use client";

import { useActionState } from "react";
import { startPhoneAction, type FormState } from "@/lib/actions/phone-auth";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";

const INITIAL: FormState = { status: "idle" };

function messageFor(state: FormState, t: ReturnType<typeof getTranslator>): string {
  if (state.status !== "error") return "";
  if (state.message === "throttled") {
    return t("auth.throttled", { seconds: state.retryAfterSeconds ?? 60 });
  }
  if (state.message === "sms_unavailable") return t("auth.smsUnavailable");
  return t("auth.phoneHint");
}

export function PhoneForm({ locale, next }: { locale: Locale; next: string }) {
  const t = getTranslator(locale);
  const [state, formAction, pending] = useActionState(startPhoneAction, INITIAL);
  const message = messageFor(state, t);

  return (
    <form action={formAction} className="mt-5 space-y-4">
      <input type="hidden" name="next" value={next} />
      <div>
        <label htmlFor="phone" className="label">
          {t("auth.phoneLabel")}
        </label>
        <div className="flex items-stretch gap-2">
          <span className="grid h-12 shrink-0 place-items-center rounded-field border border-line bg-paper px-3 text-[15px] text-ink-soft">
            +91
          </span>
          <input
            id="phone"
            name="phone"
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            enterKeyHint="go"
            required
            autoFocus
            placeholder="98765 43210"
            aria-describedby="phone-hint"
            className="field h-12 flex-1 text-[17px] tracking-wide"
          />
        </div>
        <p id="phone-hint" className="mt-1.5 text-[11.5px] leading-relaxed text-ink-faint">
          {t("auth.phoneHint")}
        </p>
      </div>

      {message && (
        <p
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
