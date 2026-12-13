"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  changeOwnPassword,
  signInWithPassword,
  signOutCurrentSession,
  switchBusinessForSession,
} from "@/lib/auth/context";
import { clearedSessionCookieSettings, sessionCookieSettings } from "@/lib/auth/cookie";
import { safeNextPath } from "@/lib/auth/safe-path";
import { validateEmail, validatePassword, type PasswordProblem } from "@/lib/auth/credential-policy";
import { SESSION_COOKIE, deleteSessionByToken } from "@/lib/auth/session-store";

export interface LoginState {
  status: "idle" | "error";
  message?:
    | "invalid"
    | "locked"
    | "no_workspace"
    | "email_required"
    | "email_too_long"
    | "email_invalid";
}

export type PasswordState =
  | { status: "idle" }
  | { status: "ok" }
  | {
      status: "error";
      message: "invalid" | "weak" | "same" | "mismatch" | "locked" | "unauthenticated";
      problem?: PasswordProblem;
    };

function requestMeta(headerBag: Awaited<ReturnType<typeof headers>>) {
  return {
    userAgent: headerBag.get("user-agent"),
    ip: headerBag.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
  };
}

export async function loginAction(
  _previous: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");

  // Syntax is checked here as well as in the form, so a direct request cannot
  // skip it. The reason is about shape only; it never says whether an account
  // exists.
  const emailCheck = validateEmail(email);
  if (!emailCheck.ok) {
    return { status: "error", message: emailCheck.reason };
  }
  // Only same-site paths, so a crafted ?next= cannot bounce the user off-site.
  const next = safeNextPath(String(formData.get("next") ?? "/"));

  const headerBag = await headers();
  const store = await cookies();

  // Session fixation: a token that existed before authentication is discarded,
  // so a cookie planted by someone else can never be promoted to a real session.
  const presented = store.get(SESSION_COOKIE)?.value;
  if (presented) deleteSessionByToken(presented);

  const result = await signInWithPassword(emailCheck.email, password, requestMeta(headerBag));

  if (!result.ok) {
    return { status: "error", message: result.reason };
  }

  store.set(
    SESSION_COOKIE,
    result.token,
    sessionCookieSettings(new Date(result.expiresAt)),
  );

  revalidatePath("/", "layout");
  redirect(next);
}

export async function logoutAction(): Promise<void> {
  await signOutCurrentSession();
  const store = await cookies();
  store.set(SESSION_COOKIE, "", clearedSessionCookieSettings());
  revalidatePath("/", "layout");
  redirect("/login");
}

/**
 * Rotates the signed-in user's password. The session is replaced rather than
 * kept: every device is signed out, including this one, and this browser gets a
 * new token. See changeOwnPassword for the full policy.
 */
export async function changePasswordAction(
  _previous: PasswordState,
  formData: FormData,
): Promise<PasswordState> {
  const currentPassword = String(formData.get("currentPassword") ?? "");
  const nextPassword = String(formData.get("newPassword") ?? "");
  const confirmPassword = String(formData.get("confirmPassword") ?? "");

  if (nextPassword !== confirmPassword) return { status: "error", message: "mismatch" };

  // Repeated on the server; the form runs the identical rule before sending.
  const policy = validatePassword(nextPassword);
  if (!policy.ok) {
    return { status: "error", message: "weak", problem: policy.reason };
  }

  const headerBag = await headers();
  const result = await changeOwnPassword(currentPassword, nextPassword, requestMeta(headerBag));

  if (!result.ok) {
    return { status: "error", message: result.reason, problem: result.problem };
  }

  const store = await cookies();
  store.set(
    SESSION_COOKIE,
    result.token,
    sessionCookieSettings(new Date(result.expiresAt)),
  );

  revalidatePath("/", "layout");
  return { status: "ok" };
}

/**
 * Switching is a server decision: the requested id is looked up in this user's
 * memberships, and an id they do not hold is refused without changing anything.
 */
export async function switchBusinessAction(formData: FormData): Promise<void> {
  const businessId = String(formData.get("businessId") ?? "");
  const result = await switchBusinessForSession(businessId);

  if (result === "unauthenticated") {
    redirect("/login");
  }
  if (result === "forbidden") {
    redirect("/settings?switch=denied");
  }

  revalidatePath("/", "layout");
  redirect("/");
}
