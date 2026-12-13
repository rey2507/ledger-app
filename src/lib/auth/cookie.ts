/**
 * Session cookie attributes, in one place so they can be tested without a
 * browser.
 *
 * - httpOnly: script cannot read the token, so XSS cannot exfiltrate a session.
 * - SameSite=Lax: a cross-site POST never carries the cookie; combined with the
 *   server-action origin check this blocks CSRF on every write.
 * - Secure: automatic in production. KHATA_COOKIE_SECURE=0 exists only for
 *   local HTTP test runs and is ignored outside production.
 * - Path=/: the whole application is authenticated.
 */
import "server-only";

export const SESSION_COOKIE_NAME = "khata_session";

export interface SessionCookieEnv {
  nodeEnv?: string | null;
  secureOverride?: string | null;
}

export interface SessionCookieSettings {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  expires: Date;
}

export function sessionCookieSettings(
  expiresAt: Date,
  env: SessionCookieEnv = {},
): SessionCookieSettings {
  const nodeEnv = env.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const override = env.secureOverride ?? process.env.KHATA_COOKIE_SECURE;
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: nodeEnv === "production" && override !== "0",
    path: "/",
    expires: expiresAt,
  };
}

/** An already-expired cookie with identical flags, used by sign-out. */
export function clearedSessionCookieSettings(env: SessionCookieEnv = {}): SessionCookieSettings {
  return sessionCookieSettings(new Date(0), env);
}

export interface ShortLivedCookieSettings {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: string;
  maxAge: number;
}

/**
 * The Truecaller browser-binding cookie: same flags as the session cookie, but
 * scoped to the login routes and short-lived. It is not a credential on its
 * own — it only proves the poll comes from the browser that started the flow.
 */
export function shortLivedCookieSettings(
  maxAgeSeconds: number,
  path = "/",
  env: SessionCookieEnv = {},
): ShortLivedCookieSettings {
  const nodeEnv = env.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const override = env.secureOverride ?? process.env.KHATA_COOKIE_SECURE;
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: nodeEnv === "production" && override !== "0",
    path,
    maxAge: maxAgeSeconds,
  };
}
