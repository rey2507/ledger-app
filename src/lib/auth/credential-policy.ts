/**
 * Email and password policy.
 *
 * Browser-safe on purpose: the same rules run in the form and on the server, so
 * a person sees the reason before a request, and a crafted request that skips
 * the browser is still refused. Nothing here touches the database, the files
 * system or any secret.
 *
 * Email is an identifier, never proof of ownership. Passing this check only
 * says the address is well formed; it does not say the mailbox exists or that
 * the person can read it. Ownership still depends on the existing verification
 * mechanisms (phone OTP and Truecaller).
 */

/** RFC 5321 limits: 254 characters for the whole address, 64 for the local part. */
export const EMAIL_MAX_LENGTH = 254;
export const EMAIL_LOCAL_MAX_LENGTH = 64;
export const EMAIL_DOMAIN_MAX_LENGTH = 253;

export type EmailProblem = "email_required" | "email_too_long" | "email_invalid";

export type EmailResult =
  | { ok: true; email: string }
  | { ok: false; reason: EmailProblem };

/**
 * One normal form for every lookup, creation and comparison: trimmed, then
 * lower-cased. The local part is case-insensitive here on purpose, matching the
 * existing `lower(email)` lookup, so `Meera@Example.com` and
 * `meera@example.com` are the same account.
 */
export function normalizeEmail(input: string): string {
  return String(input ?? "").trim().toLowerCase();
}

// Dot-atom local part, ASCII only. The existing mail infrastructure (no IDN
// handling, no outbound mail on the sign-in path) does not support
// internationalized addresses, so they are refused with a clear message
// instead of being half-supported.
const LOCAL_PART = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TOP_LEVEL_LABEL = /^[a-z]{2,63}$/;

export function validateEmail(input: string): EmailResult {
  const email = normalizeEmail(input);

  if (!email) return { ok: false, reason: "email_required" };
  if (email.length > EMAIL_MAX_LENGTH) return { ok: false, reason: "email_too_long" };
  // Any interior whitespace, tab or newline means it was never one address.
  if (/\s/.test(email)) return { ok: false, reason: "email_invalid" };

  const at = email.indexOf("@");
  // Exactly one "@", with something on both sides. Quoted local parts that
  // contain "@" are not used by this product and are refused rather than
  // guessed at.
  if (at <= 0 || at !== email.lastIndexOf("@")) return { ok: false, reason: "email_invalid" };

  const local = email.slice(0, at);
  const domain = email.slice(at + 1);

  if (local.length > EMAIL_LOCAL_MAX_LENGTH || !LOCAL_PART.test(local)) {
    return { ok: false, reason: "email_invalid" };
  }
  if (!domain || domain.length > EMAIL_DOMAIN_MAX_LENGTH) {
    return { ok: false, reason: "email_invalid" };
  }

  const labels = domain.split(".");
  // A domain needs at least one dot: "user@localhost" is not an email address
  // this product can look up.
  if (labels.length < 2) return { ok: false, reason: "email_invalid" };
  if (!TOP_LEVEL_LABEL.test(labels[labels.length - 1])) return { ok: false, reason: "email_invalid" };
  if (!labels.every((label) => DOMAIN_LABEL.test(label))) return { ok: false, reason: "email_invalid" };

  return { ok: true, email };
}

/** New passwords only. Existing hashes are never rewritten to fit this. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
/**
 * Sign-in sanity limit, deliberately higher than the creation limit: an account
 * made before this policy may hold a longer password, and it must still be able
 * to sign in. This only stops absurd payloads from reaching the hasher.
 */
export const PASSWORD_SIGN_IN_MAX_LENGTH = 1024;

export type PasswordProblem =
  | "password_required"
  | "password_too_short"
  | "password_too_long"
  | "password_missing_uppercase"
  | "password_missing_lowercase"
  | "password_missing_digit"
  | "password_missing_special";

export type PasswordResult = { ok: true } | { ok: false; reason: PasswordProblem };

/** Counts characters, not UTF-16 units, so an emoji counts once. */
export function passwordCharacterCount(password: string): number {
  return [...String(password ?? "")].length;
}

const UPPERCASE = /[A-Z]/;
const LOWERCASE = /[a-z]/;
const DIGIT = /[0-9]/;
// A space is allowed inside a password but does not satisfy the symbol rule:
// a deliberate non-alphanumeric character is required.
const SPECIAL = /[^A-Za-z0-9\s]/;

export function validatePassword(password: string): PasswordResult {
  const value = String(password ?? "");
  const length = passwordCharacterCount(value);

  if (length === 0) return { ok: false, reason: "password_required" };
  if (length < PASSWORD_MIN_LENGTH) return { ok: false, reason: "password_too_short" };
  if (length > PASSWORD_MAX_LENGTH) return { ok: false, reason: "password_too_long" };
  if (!UPPERCASE.test(value)) return { ok: false, reason: "password_missing_uppercase" };
  if (!LOWERCASE.test(value)) return { ok: false, reason: "password_missing_lowercase" };
  if (!DIGIT.test(value)) return { ok: false, reason: "password_missing_digit" };
  if (!SPECIAL.test(value)) return { ok: false, reason: "password_missing_special" };

  return { ok: true };
}
