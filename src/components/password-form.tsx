"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { changePasswordAction, type PasswordState } from "@/lib/actions/auth";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";

const INITIAL: PasswordState = { status: "idle" };

const MESSAGES: Record<string, DictKey> = {
  invalid: "auth.passwordWrong",
  weak: "auth.passwordTooShort",
  same: "auth.passwordSame",
  mismatch: "auth.passwordMismatch",
  locked: "auth.locked",
  unauthenticated: "auth.invalid",
};

export function PasswordForm({ locale }: { locale: Locale }) {
  const t = getTranslator(locale);
  const [state, formAction] = useActionState(changePasswordAction, INITIAL);

  return (
    <details className="mt-3 border-t border-line pt-3">
      <summary className="cursor-pointer select-none text-[12px] font-medium text-ink-soft">
        {t("auth.changePassword")}
      </summary>
      <form action={formAction} className="mt-3 space-y-2.5">
        <div>
          <label htmlFor="currentPassword" className="label">
            {t("auth.currentPassword")}
          </label>
          <input
            id="currentPassword"
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
            className="field h-9"
          />
        </div>
        <div>
          <label htmlFor="newPassword" className="label">
            {t("auth.newPassword")}
          </label>
          <input
            id="newPassword"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            className="field h-9"
          />
        </div>
        <div>
          <label htmlFor="confirmPassword" className="label">
            {t("auth.confirmPassword")}
          </label>
          <input
            id="confirmPassword"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            className="field h-9"
          />
        </div>
        <p className="text-[11px] leading-relaxed text-ink-faint">{t("auth.changePasswordHint")}</p>
        <div className="flex items-center gap-3">
          <SubmitButton label={t("auth.updatePassword")} pending={t("auth.updatingPassword")} />
          {state.status === "ok" && (
            <span role="status" className="text-[12px] text-positive">
              {t("auth.passwordUpdated")}
            </span>
          )}
        </div>
        {state.status === "error" && (
          <p role="alert" className="text-[12px] text-negative">
            {t(MESSAGES[state.message] ?? "error.generic")}
          </p>
        )}
      </form>
    </details>
  );
}

function SubmitButton({ label, pending }: { label: string; pending: string }) {
  const { pending: isPending } = useFormStatus();
  return (
    <button type="submit" disabled={isPending} className="btn-secondary h-9">
      {isPending ? pending : label}
    </button>
  );
}
