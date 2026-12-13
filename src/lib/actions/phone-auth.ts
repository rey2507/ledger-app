"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { one } from "@/lib/db";
import { getWorkspace } from "@/lib/auth/context";
import { clearedSessionCookieSettings, sessionCookieSettings } from "@/lib/auth/cookie";
import {
  SESSION_COOKIE,
  deleteSessionByToken,
  revokeSessionForUser,
} from "@/lib/auth/session-store";
import { completeBusinessProfile, setDisplayName } from "@/lib/onboarding";
import { LOCALE_COOKIE, isLocale, type Locale } from "@/lib/i18n/config";
import { logAudit } from "@/lib/ledger";
import {
  completeOtp,
  completeRecovery,
  confirmPhoneChange,
  startOtp,
  startPhoneChange,
  startRecovery,
  type SignInResult,
  type StartResult,
} from "@/lib/auth/verification/service";
import { issueRecoveryCodes } from "@/lib/auth/recovery";
import { normalizeIndianMobile } from "@/lib/auth/phone";
import { safeNextPath } from "@/lib/auth/safe-path";

/** Resend: a new code to the number this challenge already belongs to. */
export async function resendCodeAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const { challengePhone } = await import("@/lib/auth/verification/otp");
  const challengeId = String(formData.get("challengeId") ?? "");
  const phone = await challengePhone(challengeId);
  if (!phone) return { status: "error", message: "expired" };
  const headerBag = await headers();
  const result = await startOtp({ phone, ip: requestMeta(headerBag).ip });
  if (!result.ok) return failureFromStart(result);
  return { status: "idle", challengeId: result.challengeId };
}

/** Language is a choice on the sign-up screen, never inferred from the number. */
export async function setSignupLocaleAction(formData: FormData): Promise<void> {
  const raw = String(formData.get("locale") ?? "");
  const back = safeNextPath(String(formData.get("back") ?? "/login"), "/login");
  if (isLocale(raw)) {
    (await cookies()).set(LOCALE_COOKIE, raw, { path: "/", maxAge: 31_536_000, sameSite: "lax" });
  }
  redirect(back);
}

export type FailureCode =
  | "invalid_phone"
  | "throttled"
  | "sms_unavailable"
  | "invalid"
  | "expired"
  | "locked"
  | "unverified"
  | "unauthenticated";

export interface FormState {
  status: "idle" | "error";
  message?: FailureCode;
  retryAfterSeconds?: number;
  /** Returned when the next step needs to confirm a code on a new number. */
  challengeId?: string;
}

function requestMeta(headerBag: Awaited<ReturnType<typeof headers>>) {
  return {
    userAgent: headerBag.get("user-agent"),
    ip: headerBag.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
  };
}

function failureFromStart(result: StartResult): FormState {
  if (result.ok) return { status: "idle" };
  if (result.reason === "throttled") {
    return { status: "error", message: "throttled", retryAfterSeconds: result.retryAfterSeconds };
  }
  if (result.reason === "sms_unavailable") return { status: "error", message: "sms_unavailable" };
  return { status: "error", message: "invalid_phone" };
}

function failureFromSignIn(result: SignInResult): FormState {
  if (result.ok) return { status: "idle" };
  if (result.reason === "unverified") return { status: "error", message: "unverified" };
  return { status: "error", message: result.reason };
}

async function setSessionToken(token: string, expiresAt: string): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, token, sessionCookieSettings(new Date(expiresAt)));
}

/**
 * Step 1 → step 2. The challenge id is opaque, not a credential.
 *
 * Purpose `signin` is explicit: the service sends a code only when that number
 * already belongs to an account, and answers identically when it does not.
 */
export async function startPhoneAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const headerBag = await headers();
  const result = await startOtp({
    phone: String(formData.get("phone") ?? ""),
    country: String(formData.get("country") ?? "IN"),
    purpose: "signin",
    ip: requestMeta(headerBag).ip,
  });
  if (!result.ok) return failureFromStart(result);
  const next = safeNextPath(String(formData.get("next") ?? "/"));
  redirect(`/login/code?c=${encodeURIComponent(result.challengeId)}&next=${encodeURIComponent(next)}`);
}

/** Step 2 → signed in. The cookie is written only after the code verifies. */
export async function verifyCodeAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const headerBag = await headers();
  const result = await completeOtp({
    challengeId: String(formData.get("challengeId") ?? ""),
    code: String(formData.get("code") ?? ""),
    meta: requestMeta(headerBag),
  });
  if (!result.ok) return failureFromSignIn(result);

  await setSessionToken(result.token, result.expiresAt);
  revalidatePath("/", "layout");
  const next = safeNextPath(String(formData.get("next") ?? "/"));
  redirect(result.isNewAccount || next === "/" ? "/welcome" : next);
}

/** One-tap path: the button is only rendered when the adapter is configured. */
export async function signOutPhoneAction(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await deleteSessionByToken(token);
  store.set(SESSION_COOKIE, "", clearedSessionCookieSettings());
  redirect("/login");
}

/**
 * Step 3: welcome. Name, business name and language are all optional and can be
 * skipped — the starter workspace already posts entries with its defaults.
 */
export async function welcomeAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const context = await getWorkspace();
  if (!context) return { status: "error", message: "unauthenticated" };

  const name = String(formData.get("name") ?? "");
  const businessName = String(formData.get("businessName") ?? "");
  const localeRaw = String(formData.get("locale") ?? "");
  const locale: Locale | undefined = isLocale(localeRaw) ? localeRaw : undefined;

  if (name.trim()) await setDisplayName(context.user.id, name);
  if (businessName.trim() || locale) {
    await completeBusinessProfile(context.business.id, context.user.id, {
      name: businessName,
      locale,
      businessType: String(formData.get("businessType") ?? ""),
    });
  }
  await logAudit(
    context.business.id,
    "user",
    context.user.id,
    "onboarding_completed",
    context.user.id,
    "Welcome screen completed",
    { name: Boolean(name.trim()), businessName: Boolean(businessName.trim()), locale: locale ?? null },
  );

  if (locale) {
    (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", maxAge: 31_536_000, sameSite: "lax" });
  }
  revalidatePath("/", "layout");
  // The language step follows the welcome screen. It is a separate page so a
  // person can take it in after reading what the business details are for.
  redirect("/onboarding/languages");
}

export async function skipWelcomeAction(): Promise<void> {
  const context = await getWorkspace();
  if (context) {
    await logAudit(
      context.business.id,
      "user",
      context.user.id,
      "onboarding_skipped",
      context.user.id,
      "Welcome screen skipped",
      {},
    );
  }
  redirect("/onboarding/languages");
}

// ---------------------------------------------------------------------------
// Recovery (SIM lost) and phone change (signed in)
// ---------------------------------------------------------------------------

export async function startRecoveryAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const headerBag = await headers();
  const result = await startRecovery({
    oldPhone: String(formData.get("oldPhone") ?? ""),
    newPhone: String(formData.get("newPhone") ?? ""),
    ip: requestMeta(headerBag).ip,
  });
  if (!result.ok) return failureFromStart(result);
  redirect(`/recover/code?r=${encodeURIComponent(result.requestId)}`);
}

export async function completeRecoveryAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const result = await completeRecovery({
    requestId: String(formData.get("requestId") ?? ""),
    code: String(formData.get("code") ?? ""),
    recoveryCode: String(formData.get("recoveryCode") ?? ""),
  });
  if (!result.ok) return { status: "error", message: "invalid" };
  redirect("/login?recovered=1");
}

/** Starts the OTP to the new number and returns the challenge for the next step. */
export async function startPhoneChangeAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const context = await getWorkspace();
  if (!context) return { status: "error", message: "unauthenticated" };
  const headerBag = await headers();
  const result = await startPhoneChange({
    userId: context.user.id,
    newPhone: String(formData.get("newPhone") ?? ""),
    ip: requestMeta(headerBag).ip,
  });
  if (!result.ok) return failureFromStart(result);
  return { status: "idle", challengeId: result.challengeId };
}

export async function confirmPhoneChangeAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const context = await getWorkspace();
  if (!context) return { status: "error", message: "unauthenticated" };
  const result = await confirmPhoneChange({
    userId: context.user.id,
    currentSessionId: context.sessionId,
    challengeId: String(formData.get("challengeId") ?? ""),
    code: String(formData.get("code") ?? ""),
  });
  if (!result.ok) return { status: "error", message: "invalid" };
  revalidatePath("/settings");
  return { status: "idle" };
}

/** Device revocation. Scoped to the signed-in user inside the session store. */
export async function revokeSessionAction(formData: FormData): Promise<void> {
  const context = await getWorkspace();
  if (!context) return;
  const sessionId = String(formData.get("sessionId") ?? "");
  if (sessionId) await revokeSessionForUser(context.user.id, sessionId);
  revalidatePath("/settings");
}

/** Shown once, then never again: only keyed hashes are stored. */
export async function generateRecoveryCodesAction(): Promise<{ codes: string[] }> {
  const context = await getWorkspace();
  if (!context) return { codes: [] };
  const codes = await issueRecoveryCodes(context.user.id);
  await logAudit(
    context.business.id,
    "user",
    context.user.id,
    "recovery_codes_issued",
    context.user.id,
    "Recovery codes generated",
    { count: codes.length },
  );
  return { codes };
}

/** An existing email account can attach a phone; the number is proven by OTP. */
export async function startAttachPhoneAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const context = await getWorkspace();
  if (!context) return { status: "error", message: "unauthenticated" };
  const phone = normalizeIndianMobile(String(formData.get("phone") ?? ""));
  if (!phone) return { status: "error", message: "invalid_phone" };

  const taken = await one<{ user_id: string }>(
    `SELECT user_id FROM phone_identities WHERE phone_e164 = ?`,
    [phone],
  );
  if (taken) return { status: "error", message: "invalid" };

  const headerBag = await headers();
  const result = await startOtp({ phone, purpose: "phone_change", ip: requestMeta(headerBag).ip });
  if (!result.ok) return failureFromStart(result);
  return { status: "idle", challengeId: result.challengeId };
}
