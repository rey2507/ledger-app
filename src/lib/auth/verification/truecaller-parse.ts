/**
 * Pure Truecaller protocol helpers: no database, no network, no environment.
 *
 * These are split out of `truecaller.ts` so the parsing, allowlist and
 * failure-classification rules can be unit tested directly against the shapes
 * Truecaller's documentation shows, without standing up a server, a database or
 * a partner key.
 *
 * Sources (docs.truecaller.com/truecaller-sdk/mobile-websites, read December
 * 2026):
 *
 *   callback payload   {"requestId":"…","accessToken":"…","endpoint":"profile4-noneu.truecaller.com/v1/default"}
 *   handshake payload  {"requestId":"…","status":"flow_invoked"}
 *   rejection payload  {"requestId":"…","status":"user_rejected"}
 *   profile request    GET <endpoint>  Authorization: Bearer <accessToken>  Cache-Control: no-cache
 *   profile response   {"phoneNumbers":["919999999999"], …}
 *
 * `endpoint` has NO scheme in every documented payload and in Truecaller's own
 * curl example, while `new URL()` rejects a bare host. That difference is what
 * broke real approvals once already, so the normalisation below is deliberate
 * and is covered by `qa/truecaller-units.mjs`.
 */
import { normalizeIndianMobile } from "../phone";

const MAX_ENDPOINT_LENGTH = 512;

/** Nonce bounds from Truecaller's initialisation docs (8–64 characters). */
const NONCE_MIN = 8;
const NONCE_MAX = 64;
const NONCE_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * Structured failure codes, one vocabulary for every stage.
 *
 * These are the only record of why a verification failed: they are written to
 * `truecaller_requests.failure_reason` and emitted as one log line, so the next
 * failure names its stage instead of leaving us guessing. No token, phone
 * number, partner key or profile field is ever part of a code.
 */
export type TruecallerFailureCode =
  | "callback.payload_invalid"
  | "callback.unknown_request"
  | "callback.expired"
  | "callback.missing_token"
  | "callback.endpoint_untrusted"
  | "callback.token_replayed"
  | "callback.not_pending"
  | `profile.http_${number}`
  | "profile.unreachable"
  | "profile.malformed"
  | "profile.no_usable_phone";

/**
 * The coarse classes the browser is allowed to see.
 *
 * One login screen, six sentences: the user learns whether they cancelled, the
 * app never opened, the request expired, the site is misconfigured, or
 * Truecaller itself could not confirm the number. The raw code stays on the
 * server and in the logs; only this enum crosses the wire, and only to the
 * browser that holds the flow's binding cookie.
 */
export type TruecallerFailureClass =
  | "cancelled"
  | "expired"
  | "replayed"
  | "configuration"
  | "verification"
  | "unknown";

export function classifyTruecallerFailure(
  code: string | null | undefined,
): TruecallerFailureClass {
  if (!code) return "unknown";
  if (code === "callback.expired") return "expired";
  if (code === "callback.token_replayed" || code === "callback.not_pending") return "replayed";
  // Every other callback-stage code means the payload did not match what we
  // expect: a wrong callback URL, an unregistered partner key, a nonce this
  // deployment never issued, or a lost access token. That is a setup problem,
  // not a user problem, and the message says so.
  if (code.startsWith("callback.")) return "configuration";
  if (code.startsWith("profile.")) return "verification";
  return "unknown";
}

/** Truecaller's `requestNonce` rules: unique, 8–64 characters, URL-safe. */
export function isValidTruecallerNonce(nonce: string): boolean {
  if (typeof nonce !== "string") return false;
  if (nonce.length < NONCE_MIN || nonce.length > NONCE_MAX) return false;
  return NONCE_PATTERN.test(nonce);
}

/**
 * The profile endpoint arrives in the callback body, so it is attacker
 * controlled. Only https hosts under truecaller.com are fetched: without this,
 * the callback would be an SSRF primitive.
 *
 * A scheme-less value is normalised to https because that is exactly what
 * Truecaller sends. A value that already declares a scheme is validated as
 * written, which keeps `http://` refused rather than silently upgraded.
 */
export function truecallerEndpoint(raw: string): URL | null {
  if (!raw || raw.length > MAX_ENDPOINT_LENGTH) return null;
  const value = raw.trim();
  // Whitespace, backslashes and a leading slash would either be stripped by the
  // URL parser (so the host it sees is not the one written here) or turn the
  // value into a path. None of them is a legitimate Truecaller endpoint.
  if (!value || /[\s\\]/.test(value) || value.startsWith("/")) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (host !== "truecaller.com" && !host.endsWith(".truecaller.com")) return null;
  return url;
}

export interface TruecallerProfileBody {
  phoneNumbers?: unknown;
}

/**
 * Exactly one verified Indian mobile is required. Two different numbers in one
 * profile is ambiguous, and guessing which one owns the account is how duplicate
 * or wrong-account sign-ins happen.
 */
export function verifiedPhoneFromProfile(body: TruecallerProfileBody): string | null {
  const raw = Array.isArray(body.phoneNumbers) ? body.phoneNumbers : [];
  const valid = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const normalized = normalizeIndianMobile(entry);
    if (normalized) valid.add(normalized);
  }
  return valid.size === 1 ? [...valid][0] : null;
}
