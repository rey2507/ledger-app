"use client";

import { useActionState } from "react";
import { resendCodeAction, verifyCodeAction, type FormState } from "@/lib/actions/phone-auth";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";

const INITIAL: FormState = { status: "idle" };

function messageFor(state: FormState, t: ReturnType<typeof getTranslator>): string {
  if (state.status !== "error") return "";
  switch (state.message) {
    case "throttled":
      return t("auth.throttled", { seconds: state.retryAfterSeconds ?? 60 });
    case "sms_unavailable":
      return t("auth.smsUnavailable");
    case "expired":
      return t("auth.expiredCode");
    case "locked":
      return t("auth.lockedCode");
    default:
      return t("auth.invalidCode");
  }
}

export function OtpForm({
  locale,
  challengeId,
  next,
  resendIn,
}: {
  locale: Locale;
  challengeId: string;
  next: string;
  resendIn: number;
}) {
  const t = getTranslator(locale);
  const [state, formAction, pending] = useActionState(verifyCodeAction, INITIAL);
  const [resendState, resendAction, resending] = useActionState(resendCodeAction, INITIAL);
  const message = messageFor(state, t) || messageFor(resendState, t);
  // A resend issues a fresh challenge, so the form must verify against that one
  // rather than the id in the URL. Otherwise the newly sent code never matches.
  const activeChallengeId = resendState.challengeId ?? challengeId;

  return (
    <div className="mt-5">
      <form action={formAction} className="space-y-4">
        <input type="hidden" name="challengeId" value={activeChallengeId} />
        <input type="hidden" name="next" value={next} />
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
            enterKeyHint="done"
            maxLength={6}
            required
            autoFocus
            placeholder="123456"
            className="field h-14 w-full text-center text-[26px] tracking-[0.35em] tabular-nums"
          />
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
          {pending ? t("auth.verifying") : t("auth.verify")}
        </button>
      </form>

      <div className="mt-4 flex flex-col items-center gap-2 text-[12.5px]">
        <form action={resendAction}>
          <input type="hidden" name="challengeId" value={activeChallengeId} />
          <button
            type="submit"
            disabled={resending || resendIn > 0}
            className="min-h-11 px-2 text-brand underline-offset-4 hover:underline disabled:text-ink-faint disabled:no-underline"
          >
            {resendIn > 0 ? t("auth.resendIn", { seconds: resendIn }) : t("auth.resend")}
          </button>
        </form>
        <a href="/login" className="min-h-11 px-2 leading-[44px] text-ink-soft underline-offset-4 hover:underline">
          {t("auth.changeNumber")}
        </a>
      </div>
    </div>
  );
}
