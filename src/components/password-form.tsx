"use client";

import { useActionState, useState, type FormEvent } from "react";
import { useFormStatus } from "react-dom";
import { changePasswordAction, type PasswordState } from "@/lib/actions/auth";
import { validatePassword, type PasswordProblem } from "@/lib/auth/credential-policy";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import { PasswordInput } from "./password-input";

const INITIAL: PasswordState = { status: "idle" };

const MESSAGES: Record<string, DictKey> = {
  invalid: "auth.passwordWrong",
  weak: "auth.passwordPolicy",
  same: "auth.passwordSame",
  mismatch: "auth.passwordMismatch",
  locked: "auth.locked",
  unauthenticated: "auth.invalid",
};

const PROBLEMS: Record<PasswordProblem, DictKey> = {
  password_required: "auth.passwordRequired",
  password_too_short: "auth.passwordTooShort",
  password_too_long: "auth.passwordTooLong",
  password_missing_uppercase: "auth.passwordNeedsUppercase",
  password_missing_lowercase: "auth.passwordNeedsLowercase",
  password_missing_digit: "auth.passwordNeedsNumber",
  password_missing_special: "auth.passwordNeedsSymbol",
};

export function PasswordForm({ locale }: { locale: Locale }) {
  const t = getTranslator(locale);
  const [state, formAction] = useActionState(changePasswordAction, INITIAL);
  const [clientError, setClientError] = useState<DictKey | null>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const nextPassword = String(data.get("newPassword") ?? "");
    const confirmPassword = String(data.get("confirmPassword") ?? "");

    const policy = validatePassword(nextPassword);
    if (!policy.ok) {
      event.preventDefault();
      setClientError(PROBLEMS[policy.reason]);
      return;
    }
    if (nextPassword !== confirmPassword) {
      event.preventDefault();
      setClientError("auth.passwordMismatch");
      return;
    }
    setClientError(null);
  }

  const serverError =
    state.status === "error"
      ? state.message === "weak" && state.problem
        ? t(PROBLEMS[state.problem])
        : t(MESSAGES[state.message] ?? "error.generic")
      : "";

  return (
    <details className="mt-3 border-t border-line pt-3">
      <summary className="cursor-pointer select-none text-[12px] font-medium text-ink-soft">
        {t("auth.changePassword")}
      </summary>
      <form action={formAction} onSubmit={handleSubmit} noValidate className="mt-3 space-y-2.5">
        <div>
          <label htmlFor="currentPassword" className="label">
            {t("auth.currentPassword")}
          </label>
          <PasswordInput
            id="currentPassword"
            name="currentPassword"
            autoComplete="current-password"
            required
            showLabel={t("auth.showPassword")}
            hideLabel={t("auth.hidePassword")}
            inputClassName="h-9"
          />
        </div>
        <div>
          <label htmlFor="newPassword" className="label">
            {t("auth.newPassword")}
          </label>
          <PasswordInput
            id="newPassword"
            name="newPassword"
            autoComplete="new-password"
            required
            showLabel={t("auth.showPassword")}
            hideLabel={t("auth.hidePassword")}
            describedBy="password-policy"
            invalid={
              (clientError !== null && clientError !== "auth.passwordMismatch") ||
              (state.status === "error" && state.message === "weak")
            }
            inputClassName="h-9"
          />
        </div>
        <div>
          <label htmlFor="confirmPassword" className="label">
            {t("auth.confirmPassword")}
          </label>
          <PasswordInput
            id="confirmPassword"
            name="confirmPassword"
            autoComplete="new-password"
            required
            showLabel={t("auth.showPassword")}
            hideLabel={t("auth.hidePassword")}
            inputClassName="h-9"
          />
        </div>
        <p id="password-policy" className="text-[11px] leading-relaxed text-ink-faint">
          {t("auth.passwordPolicy")}
        </p>
        <p className="text-[11px] leading-relaxed text-ink-faint">{t("auth.changePasswordHint")}</p>
        <div className="flex items-center gap-3">
          <SubmitButton label={t("auth.updatePassword")} pending={t("auth.updatingPassword")} />
          {state.status === "ok" && (
            <span role="status" className="text-[12px] text-positive">
              {t("auth.passwordUpdated")}
            </span>
          )}
        </div>
        {(clientError || serverError) && (
          <p role="alert" className="text-[12px] text-negative">
            {clientError ? t(clientError) : serverError}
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
