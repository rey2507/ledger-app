/**
 * Truecaller one-tap for mobile websites, implemented to Truecaller's
 * documented contract — nothing here is guessed.
 *
 * The protocol (docs.truecaller.com/truecaller-sdk/mobile-websites):
 *
 *   1. The page opens the custom-scheme deep link
 *      `truecallersdk://truesdk/web_verify?...` with a `requestNonce` we mint.
 *      Truecaller shows its own consent sheet. There is no JavaScript SDK
 *      bundle and no loader script to include.
 *   2. When the sheet opens on a device with Truecaller installed, Truecaller
 *      POSTs a handshake `{requestId, status:"flow_invoked"}` to the callback
 *      URL registered against the partner key. That handshake — not
 *      `document.hasFocus()` — is what proves the sheet actually opened.
 *   3. On consent it POSTs `{requestId, accessToken, endpoint}`; on refusal
 *      `{requestId, status:"user_rejected"}`. `endpoint` is sent WITHOUT a
 *      scheme — `profile4-noneu.truecaller.com/v1/default` — exactly as
 *      Truecaller's sample payloads and curl examples show it.
 *   4. The number is NOT in that payload. It is fetched from `endpoint` with
 *      `Authorization: Bearer <accessToken>`, and only the response's
 *      `phoneNumbers` is trusted.
 *   5. The callback is server-to-server, so the browser that started the flow
 *      learns the result by polling our own endpoint.
 *
 * Because of (5) the browser is bound to the request with a random secret kept
 * in an HttpOnly cookie; only the browser holding it can turn a completed
 * verification into a session. A stolen `requestId` is therefore not a login.
 *
 * What Truecaller does not document, and we therefore do not pretend to have:
 * there is no signature or shared secret on the callback. Authenticity rests on
 * the 192-bit unguessable nonce, the single use of the access token, the
 * 10-minute lifetime, and the fact that a phone number can only come from
 * Truecaller's own profile API with a token it issued. A forged POST can at
 * worst mark a request failed.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { one, run } from "../../db";
import { safeNextPath } from "../safe-path";
import { PRODUCT_NAME } from "../../brand";
import { consume } from "../throttle";
import {
  classifyTruecallerFailure,
  isValidTruecallerNonce,
  truecallerEndpoint,
  verifiedPhoneFromProfile,
  type TruecallerFailureClass,
  type TruecallerFailureCode,
  type TruecallerProfileBody,
} from "./truecaller-parse";

export {
  classifyTruecallerFailure,
  isValidTruecallerNonce,
  truecallerEndpoint,
  verifiedPhoneFromProfile,
};
export type { TruecallerFailureClass, TruecallerFailureCode };

/** Truecaller's access token lives 10 minutes; the request matches that. */
const REQUEST_TTL_MS = 10 * 60 * 1000;
/** Consent sheet auto-dismiss. Truecaller clamps anything below 8s to 8s. */
const SHEET_TTL_MS = 60_000;
const START_PER_IP_PER_HOUR = 30;
const MAX_TOKEN_LENGTH = 4096;

export const TRUECALLER_BINDING_COOKIE = "khata_tc";

/** Locales Truecaller can render its consent sheet in (from its docs). */
const TRUECALLER_LANGS = new Set([
  "en", "en-US", "am", "ar", "as", "bn", "bg", "zh-CN", "zh-TW", "hr", "cs", "da", "nl", "tl",
  "fi", "fr", "de", "el", "gu", "iw", "he", "hi", "hu", "in", "id", "it", "ja", "kn", "ko", "ms",
  "ml", "mr", "ne", "nb", "or", "om", "fa", "pl", "pt", "pa", "ro", "ru", "es", "es-MX", "sw",
  "sv", "ta", "te", "th", "tr", "uk", "ur", "vi",
]);

export interface TruecallerStatus {
  /** True only when a partner key exists: the button must stay hidden otherwise. */
  available: boolean;
  partnerKey: boolean;
  partnerName: string;
  callbackPath: string;
}

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

export function truecallerStatus(): TruecallerStatus {
  const partnerKey = Boolean(env("TRUECALLER_PARTNER_KEY"));
  return {
    available: partnerKey,
    partnerKey,
    partnerName: env("TRUECALLER_PARTNER_NAME") ?? PRODUCT_NAME,
    callbackPath: "/login/truecaller/callback",
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * A correlation handle for one attempt.
 *
 * Twelve hex characters of a SHA-256 over a 192-bit random nonce: stable enough
 * to match the log line, the database row and the browser in a support report,
 * and revealing nothing about the nonce itself. The nonce is never logged.
 */
export function truecallerRequestRef(nonce: string): string {
  return sha256(nonce).slice(0, 12);
}

function bindingMatches(binding: string, storedHash: string): boolean {
  if (!binding || !storedHash) return false;
  const candidate = sha256(binding);
  if (candidate.length !== storedHash.length) return false;
  return timingSafeEqual(Buffer.from(candidate), Buffer.from(storedHash));
}

function safeLang(lang: string): string {
  return TRUECALLER_LANGS.has(lang) ? lang : "en";
}

// Internal paths only; the rule lives in ../safe-path because the OTP and
// password sign-in paths need exactly the same one.
export { safeNextPath };

function buildDeepLink(nonce: string, lang: string, partnerName: string): string {
  const params = new URLSearchParams({
    type: "btmsheet",
    requestNonce: nonce,
    partnerKey: env("TRUECALLER_PARTNER_KEY") ?? "",
    partnerName,
    lang: safeLang(lang),
    loginPrefix: "getstarted",
    loginSuffix: "loginsignup",
    ctaPrefix: "continuewith",
    skipOption: "useanothermethod",
    ttl: String(SHEET_TTL_MS),
  });
  // Optional, documented, and only used when the deployment actually has pages.
  const privacyUrl = env("TRUECALLER_PRIVACY_URL");
  const termsUrl = env("TRUECALLER_TERMS_URL");
  if (privacyUrl) params.set("privacyUrl", privacyUrl);
  if (termsUrl) params.set("termsUrl", termsUrl);
  return `truecallersdk://truesdk/web_verify?${params.toString()}`;
}

export type BeginResult =
  | { ok: true; nonce: string; binding: string; deepLink: string; expiresAt: string; ref: string }
  | { ok: false; reason: "unavailable" }
  | { ok: false; reason: "throttled"; retryAfterSeconds: number };

/**
 * Mints a request: an unguessable correlation nonce for Truecaller, and a
 * separate browser secret that never leaves the HttpOnly cookie.
 */
export async function beginTruecallerRequest(input: {
  nextPath: string;
  lang: string;
  ip?: string | null;
}): Promise<BeginResult> {
  const status = truecallerStatus();
  if (!status.available) return { ok: false, reason: "unavailable" };

  const ip = input.ip ?? "unknown";
  const gate = await consume(`truecaller:start:${ip}`, START_PER_IP_PER_HOUR, 3600);
  if (!gate.allowed) {
    return { ok: false, reason: "throttled", retryAfterSeconds: gate.retryAfterSeconds };
  }

  // Hex, not base64url: the nonce travels inside a custom-scheme URL and comes
  // back as Truecaller's `requestId`, so an alphanumeric-only alphabet removes
  // every chance of a character being re-encoded or escaped on the way through
  // the Truecaller app. It is still 24 random bytes (192 bits).
  const nonce = randomBytes(24).toString("hex");
  const binding = randomBytes(32).toString("base64url");
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + REQUEST_TTL_MS).toISOString();

  // Unclaimed requests are useless after they expire; keeping them would only
  // grow the table. One day of slack leaves room for diagnosis.
  await run(`DELETE FROM truecaller_requests WHERE expires_at < ?`, [
    new Date(now - 24 * 60 * 60 * 1000).toISOString(),
  ]);
  await run(
    `INSERT INTO truecaller_requests
       (nonce, browser_hash, next_path, status, created_at, expires_at, request_ip)
     VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
    [nonce, sha256(binding), safeNextPath(input.nextPath), createdAt, expiresAt, ip],
  );

  return {
    ok: true,
    nonce,
    binding,
    deepLink: buildDeepLink(nonce, input.lang, status.partnerName),
    expiresAt,
    ref: truecallerRequestRef(nonce),
  };
}

interface ExchangeOutcome {
  ok: boolean;
  phoneE164?: string;
  reason?: TruecallerFailureCode;
  httpStatus?: number;
}

async function fetchTruecallerProfile(
  accessToken: string,
  endpoint: URL,
): Promise<ExchangeOutcome> {
  let response: Response;
  try {
    response = await fetch(endpoint.toString(), {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "cache-control": "no-cache",
      },
      // Truecaller expects the callback itself to be acknowledged within three
      // seconds; the exchange runs after that acknowledgement (see the callback
      // route), so this budget only bounds a hung upstream.
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    return { ok: false, reason: "profile.unreachable" };
  }
  if (!response.ok) {
    return {
      ok: false,
      reason: `profile.http_${response.status}` as TruecallerFailureCode,
      httpStatus: response.status,
    };
  }

  const body = (await response.json().catch(() => null)) as TruecallerProfileBody | null;
  if (!body) return { ok: false, reason: "profile.malformed" };

  const phoneE164 = verifiedPhoneFromProfile(body);
  if (!phoneE164) return { ok: false, reason: "profile.no_usable_phone" };
  return { ok: true, phoneE164 };
}

function logFailure(
  code: TruecallerFailureCode,
  context: { nonce?: string; httpStatus?: number } = {},
): void {
  console.warn(
    JSON.stringify({
      evt: "truecaller.failure",
      code,
      failure: classifyTruecallerFailure(code),
      ref: context.nonce ? truecallerRequestRef(context.nonce) : undefined,
      httpStatus: context.httpStatus,
    }),
  );
}

interface RequestRow {
  nonce: string;
  browser_hash: string;
  next_path: string;
  status: string;
  phone_e164: string | null;
  failure_reason: string | null;
  expires_at: string;
  flow_invoked_at: string | null;
}

async function loadRequest(nonce: string): Promise<RequestRow | null> {
  if (!isValidTruecallerNonce(nonce)) return null;
  return one<RequestRow>(
    `SELECT nonce, browser_hash, next_path, status, phone_e164, failure_reason, expires_at, flow_invoked_at
     FROM truecaller_requests WHERE nonce = ?`,
    [nonce],
  );
}

export type CallbackOutcome =
  | { accepted: true; state: "pending" }
  | { accepted: true; state: "verified" }
  | { accepted: true; state: "rejected" | "failed" }
  | { accepted: false; reason: string };

/**
 * Records a Truecaller callback. Always resolves: the callback endpoint must
 * answer Truecaller quickly and must not leak whether a nonce exists.
 *
 * Every transition is conditional on the current state, so a replayed or
 * out-of-order callback cannot overwrite a finished verification.
 */
export async function recordTruecallerCallback(payload: unknown): Promise<CallbackOutcome> {
  if (!payload || typeof payload !== "object") {
    logFailure("callback.payload_invalid");
    return { accepted: false, reason: "empty" };
  }
  const body = payload as Record<string, unknown>;
  const nonce = typeof body.requestId === "string" ? body.requestId : "";
  // Truecaller documents lowercase status values; older integrations in the wild
  // saw `flow_rejected` as an alias for a dismissal. Both only ever mark the
  // request as not-verified, so accepting the alias cannot grant anything.
  const status = (typeof body.status === "string" ? body.status : "").toLowerCase();

  const request = await loadRequest(nonce);
  if (!request) {
    logFailure("callback.unknown_request", { nonce });
    return { accepted: false, reason: "unknown_request" };
  }
  if (request.expires_at <= new Date().toISOString()) {
    logFailure("callback.expired", { nonce });
    await run(`UPDATE truecaller_requests SET status = 'expired' WHERE nonce = ? AND status IN ('pending','exchanging')`, [nonce]);
    return { accepted: false, reason: "expired" };
  }

  // Handshake: the sheet opened on a device with Truecaller installed. This is
  // the documented signal the browser uses to tell "waiting for consent" from
  // "the app never opened".
  if (status === "flow_invoked") {
    const marked = await run(
      `UPDATE truecaller_requests SET flow_invoked_at = ?
       WHERE nonce = ? AND status = 'pending' AND flow_invoked_at IS NULL`,
      [new Date().toISOString(), nonce],
    );
    if (marked.changes > 0) {
      console.info(JSON.stringify({ evt: "truecaller.handshake", ref: truecallerRequestRef(nonce) }));
    }
    return { accepted: true, state: "pending" };
  }

  if (status === "user_rejected" || status === "flow_rejected") {
    await run(
      `UPDATE truecaller_requests SET status = 'rejected', completed_at = ?
       WHERE nonce = ? AND status = 'pending'`,
      [new Date().toISOString(), nonce],
    );
    console.info(JSON.stringify({ evt: "truecaller.rejected", ref: truecallerRequestRef(nonce) }));
    return { accepted: true, state: "rejected" };
  }

  const accessToken = typeof body.accessToken === "string" ? body.accessToken.trim() : "";
  const endpointRaw = typeof body.endpoint === "string" ? body.endpoint : "";
  // Two separate checks so the code says which half of the payload was wrong.
  // The endpoint is accepted with or without a scheme (Truecaller omits it).
  const endpoint = truecallerEndpoint(endpointRaw);
  const shapeProblem: TruecallerFailureCode | null =
    !accessToken || accessToken.length > MAX_TOKEN_LENGTH
      ? "callback.missing_token"
      : endpoint
        ? null
        : "callback.endpoint_untrusted";
  if (shapeProblem || !endpoint) {
    const code = shapeProblem ?? "callback.endpoint_untrusted";
    logFailure(code, { nonce });
    await run(
      `UPDATE truecaller_requests SET status = 'failed', failure_reason = ?
       WHERE nonce = ? AND status = 'pending'`,
      [code, nonce],
    );
    return { accepted: true, state: "failed" };
  }

  // Claim the token and the request in one conditional write. The UNIQUE index
  // on access_token_hash is the replay guard: a second callback carrying the
  // same token fails this statement and is ignored.
  try {
    const claimed = await run(
      `UPDATE truecaller_requests
       SET status = 'exchanging', access_token_hash = ?
       WHERE nonce = ? AND status = 'pending' AND access_token_hash IS NULL`,
      [sha256(accessToken), nonce],
    );
    if (claimed.changes !== 1) {
      logFailure("callback.not_pending", { nonce });
      return { accepted: false, reason: "not_pending" };
    }
  } catch {
    logFailure("callback.token_replayed", { nonce });
    // The token belongs to another request. Fail this one too instead of
    // leaving the browser polling a request that can never complete.
    await run(
      `UPDATE truecaller_requests SET status = 'failed', failure_reason = 'callback.token_replayed', completed_at = ?
       WHERE nonce = ? AND status = 'pending'`,
      [new Date().toISOString(), nonce],
    );
    return { accepted: false, reason: "token_replayed" };
  }

  const outcome = await fetchTruecallerProfile(accessToken, endpoint);
  const completedAt = new Date().toISOString();
  if (outcome.ok && outcome.phoneE164) {
    await run(
      `UPDATE truecaller_requests SET status = 'verified', phone_e164 = ?, completed_at = ?
       WHERE nonce = ? AND status = 'exchanging'`,
      [outcome.phoneE164, completedAt, nonce],
    );
    console.info(JSON.stringify({ evt: "truecaller.verified", ref: truecallerRequestRef(nonce) }));
    return { accepted: true, state: "verified" };
  }

  const code = outcome.reason ?? "profile.no_usable_phone";
  logFailure(code, { nonce, httpStatus: outcome.httpStatus });
  await run(
    `UPDATE truecaller_requests SET status = 'failed', failure_reason = ?, completed_at = ?
     WHERE nonce = ? AND status = 'exchanging'`,
    [code, completedAt, nonce],
  );
  return { accepted: true, state: "failed" };
}

export interface TruecallerSnapshot {
  status: "pending" | "verified" | "rejected" | "failed" | "expired" | "exchanging" | "claimed";
  nextPath: string;
  /** True once Truecaller announced the consent sheet opened on the device. */
  flowInvoked: boolean;
  /** Coarse, non-sensitive reason the browser may show. Null while pending. */
  failure: TruecallerFailureClass | null;
  /** Correlation reference for support and logs. */
  ref: string;
}

function failureClassFor(
  status: string,
  reason: string | null,
): TruecallerFailureClass | null {
  if (status === "expired") return "expired";
  if (status === "rejected") return "cancelled";
  if (status === "claimed") return "replayed";
  if (status === "failed") return classifyTruecallerFailure(reason);
  return null;
}

/** The browser's view. A wrong or missing binding secret is simply "unknown". */
export async function readTruecallerRequest(
  nonce: string,
  binding: string,
): Promise<TruecallerSnapshot | null> {
  const request = await loadRequest(nonce);
  if (!request || !bindingMatches(binding, request.browser_hash)) return null;

  const ref = truecallerRequestRef(nonce);

  if (
    request.expires_at <= new Date().toISOString() &&
    (request.status === "pending" || request.status === "exchanging")
  ) {
    await run(
      `UPDATE truecaller_requests SET status = 'expired' WHERE nonce = ? AND status IN ('pending','exchanging')`,
      [nonce],
    );
    return { status: "expired", nextPath: request.next_path, flowInvoked: Boolean(request.flow_invoked_at), failure: "expired", ref };
  }

  return {
    status: request.status as TruecallerSnapshot["status"],
    nextPath: request.next_path,
    flowInvoked: Boolean(request.flow_invoked_at),
    failure: failureClassFor(request.status, request.failure_reason),
    ref,
  };
}

export type ClaimResult =
  | { ok: true; phoneE164: string; nextPath: string }
  | { ok: false; reason: "invalid" | "expired" | "not_ready" };

/**
 * Atomically consumes a completed verification. Exactly one poll can win this
 * update, so two racing tabs cannot both mint a session from one approval.
 */
export async function claimTruecallerRequest(
  nonce: string,
  binding: string,
): Promise<ClaimResult> {
  const request = await loadRequest(nonce);
  if (!request || !bindingMatches(binding, request.browser_hash)) {
    return { ok: false, reason: "invalid" };
  }
  if (request.expires_at <= new Date().toISOString()) {
    await run(
      `UPDATE truecaller_requests SET status = 'expired' WHERE nonce = ? AND status IN ('pending','exchanging')`,
      [nonce],
    );
    return { ok: false, reason: "expired" };
  }
  if (request.status !== "verified" || !request.phone_e164) {
    return { ok: false, reason: "not_ready" };
  }

  const consumed = await run(
    `UPDATE truecaller_requests SET status = 'claimed', claimed_at = ?
     WHERE nonce = ? AND status = 'verified'`,
    [new Date().toISOString(), nonce],
  );
  if (consumed.changes !== 1) return { ok: false, reason: "invalid" };
  return { ok: true, phoneE164: request.phone_e164, nextPath: request.next_path };
}

/** Puts a consumed request back if session issuance failed, so a retry works. */
export async function releaseTruecallerClaim(nonce: string): Promise<void> {
  await run(
    `UPDATE truecaller_requests SET status = 'verified', claimed_at = NULL
     WHERE nonce = ? AND status = 'claimed'`,
    [nonce],
  );
}
