"use client";

import { useActionState } from "react";
import { loginAction, type LoginState } from "@/lib/actions/auth";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";

const INITIAL: LoginState = { status: "idle" };

export function LoginForm({ locale, next }: { locale: Locale; next: string }) {
  const t = getTranslator(locale);
  const [state, formAction, pending] = useActionState(loginAction, INITIAL);

  const message =
    state.status === "error"
      ? state.message === "locked"
        ? t("auth.locked")
        : state.message === "no_workspace"
          ? t("auth.noWorkspace")
          : t("auth.invalid")
      : "";

  return (
    <form action={formAction} className="mt-5 space-y-3">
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
          className="field h-10"
        />
      </div>

      <div>
        <label htmlFor="password" className="label">
          {t("auth.password")}
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          minLength={10}
          className="field h-10"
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
