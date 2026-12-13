"use client";

import { useActionState, useState, type FormEvent } from "react";
import { loginAction, type LoginState } from "@/lib/actions/auth";
import { validateEmail } from "@/lib/auth/credential-policy";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";
import type { DictKey } from "@/lib/i18n/en";
import { PasswordInput } from "./password-input";

const INITIAL: LoginState = { status: "idle" };

export function LoginForm({ locale, next }: { locale: Locale; next: string }) {
  const t = getTranslator(locale);
  const [state, formAction, pending] = useActionState(loginAction, INITIAL);
  const [clientError, setClientError] = useState<DictKey | null>(null);

  const serverMessage =
    state.status === "error"
      ? state.message === "locked"
        ? t("auth.locked")
        : state.message === "no_workspace"
          ? t("auth.noWorkspace")
          : state.message === "email_required"
            ? t("auth.emailRequired")
            : state.message === "email_too_long"
              ? t("auth.emailTooLong")
              : state.message === "email_invalid"
                ? t("auth.emailInvalid")
                : t("auth.invalid")
      : "";

  /**
   * Checked before the request and again on the server. The form is
   * `noValidate` so a browser-language bubble does not replace the product's
   * own message; without JavaScript the server still applies the same rule.
   */
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const emailResult = validateEmail(String(data.get("email") ?? ""));
    if (!emailResult.ok) {
      event.preventDefault();
      setClientError(
        emailResult.reason === "email_required"
          ? "auth.emailRequired"
          : emailResult.reason === "email_too_long"
            ? "auth.emailTooLong"
            : "auth.emailInvalid",
      );
      return;
    }
    if (!String(data.get("password") ?? "")) {
      event.preventDefault();
      setClientError("auth.passwordRequired");
      return;
    }

    setClientError(null);
    // Send the one normal form the server looks up, while the person can still
    // see what they typed, minus surrounding spaces.
    const emailField = event.currentTarget.elements.namedItem("email");
    if (emailField instanceof HTMLInputElement) emailField.value = emailResult.email;
  }

  const message = clientError ? t(clientError) : serverMessage;

  return (
    <form action={formAction} onSubmit={handleSubmit} noValidate className="mt-5 space-y-3">
      <input type="hidden" name="next" value={next} />

      <div>
        <label htmlFor="email" className="label">
          {t("auth.email")}
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          autoFocus
          aria-invalid={state.message?.startsWith("email_") ? "true" : undefined}
          className="field h-10"
        />
      </div>

      <div>
        <label htmlFor="password" className="label">
          {t("auth.password")}
        </label>
        <PasswordInput
          id="password"
          name="password"
          autoComplete="current-password"
          required
          showLabel={t("auth.showPassword")}
          hideLabel={t("auth.hidePassword")}
          inputClassName="h-10"
        />
      </div>

      {message && (
        <p
          role="alert"
          className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative"
        >
          {message}
        </p>
      )}

      <button type="submit" disabled={pending} className="btn-primary h-10 w-full justify-center">
        {pending ? t("auth.signingIn") : t("auth.submit")}
      </button>
    </form>
  );
}
