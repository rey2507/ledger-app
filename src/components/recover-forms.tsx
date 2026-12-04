"use client";

import { useActionState } from "react";
import {
  completeRecoveryAction,
  startRecoveryAction,
  type FormState,
} from "@/lib/actions/phone-auth";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";

const INITIAL: FormState = { status: "idle" };

function errorText(state: FormState, t: ReturnType<typeof getTranslator>): string {
  if (state.status !== "error") return "";
  if (state.message === "sms_unavailable") return t("auth.smsUnavailable");
  if (state.message === "throttled") {
    return t("auth.throttled", { seconds: state.retryAfterSeconds ?? 60 });
  }
  if (state.message === "invalid_phone") return t("auth.phoneHint");
  return t("auth.invalidCode");
}

function PhoneField({
  id,
  name,
  label,
  autoComplete,
}: {
  id: string;
  name: string;
  label: string;
  autoComplete: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="label">
        {label}
      </label>
      <div className="flex items-stretch gap-2">
        <span className="grid h-12 shrink-0 place-items-center rounded-field border border-line bg-paper px-3 text-[15px] text-ink-soft">
          +91
        </span>
        <input
          id={id}
          name={name}
          type="tel"
          inputMode="numeric"
          autoComplete={autoComplete}
          required
          placeholder="98765 43210"
          className="field h-12 flex-1 text-[17px] tracking-wide"
        />
      </div>
    </div>
  );
}

export function RecoverStartForm({ locale }: { locale: Locale }) {
  const t = getTranslator(locale);
  const [state, formAction, pending] = useActionState(startRecoveryAction, INITIAL);
  const message = errorText(state, t);

  return (
    <form action={formAction} className="mt-5 space-y-4">
      <PhoneField id="oldPhone" name="oldPhone" label={t("recover.oldPhone")} autoComplete="tel" />
      <PhoneField id="newPhone" name="newPhone" label={t("recover.newPhone")} autoComplete="tel" />
      {message && (
        <p role="alert" className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] leading-relaxed text-negative">
          {message}
        </p>
      )}
      <button type="submit" disabled={pending} className="btn-primary h-12 w-full justify-center text-[15px]">
        {pending ? t("auth.sending") : t("recover.start")}
      </button>
      <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("recover.hint")}</p>
    </form>
  );
}

export function RecoverConfirmForm({ locale, requestId }: { locale: Locale; requestId: string }) {
  const t = getTranslator(locale);
  const [state, formAction, pending] = useActionState(completeRecoveryAction, INITIAL);
  const message = errorText(state, t);

  return (
    <form action={formAction} className="mt-5 space-y-4">
      <input type="hidden" name="requestId" value={requestId} />
      <div>
        <label htmlFor="code" className="label">
          {t("auth.codeLabel")}
        </label>
        <input
          id="code"
          name="code"
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="one-time-code"
          maxLength={6}
          required
          autoFocus
          className="field h-14 w-full text-center text-[26px] tracking-[0.35em] tabular-nums"
        />
      </div>
      <div>
        <label htmlFor="recoveryCode" className="label">
          {t("recover.recoveryCode")}
        </label>
        <input
          id="recoveryCode"
          name="recoveryCode"
          type="text"
          autoComplete="off"
          autoCapitalize="characters"
          placeholder="ABCD-EFGH"
          required
          className="field h-12 w-full text-[16px] uppercase tracking-wider"
        />
      </div>
      {message && (
        <p role="alert" className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] leading-relaxed text-negative">
          {message}
        </p>
      )}
      <button type="submit" disabled={pending} className="btn-primary h-12 w-full justify-center text-[15px]">
        {pending ? t("auth.verifying") : t("recover.confirm")}
      </button>
      <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("recover.hint")}</p>
    </form>
  );
}
