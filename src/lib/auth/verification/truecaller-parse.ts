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
import "server-only";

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
  | ProfilePhoneFailureCode;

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
 * Why a profile did not yield exactly one Indian mobile.
 *
 * Four different things used to collapse into one opaque code. They need
 * different answers — a missing field is a partner-scope or API-version
 * problem, a non-Indian list is Truecaller returning a number this product
 * cannot serve, and two numbers is a question for the person, not a guess for
 * the server — so each gets its own name.
 *
 * These codes carry no number, no profile field and no token: they are the only
 * thing written to the database and the log.
 */
export type ProfilePhoneFailureCode =
  | "profile.phones_missing"
  | "profile.phones_not_strings"
  | "profile.phones_non_indian"
  | "profile.phones_ambiguous";

/**
 * Counts, never contents.
 *
 * `entries` is how many items the profile listed, `strings` how many of them
 * were strings, `indian` how many distinct Indian mobiles survived
 * normalisation. Together they say exactly where a profile was refused without
 * carrying a single digit of anybody's number.
 */
export interface ProfilePhoneCounts {
  entries: number;
  strings: number;
  indian: number;
}

/**
 * The shape of the list a profile carried, never its contents.
 *
 * `types` is the JSON type of each `phoneNumbers` entry (deduplicated, sorted)
 * and `keys` the field names an object entry had. Together they answer the one
 * question `failure_reason` cannot: when a profile was refused because its
 * entries were not the strings the docs show, what were they? Real-device
 * evidence on 5 December 2026 was exactly this — `profile.phones_not_strings`
 * with no way to see the list's shape (see §2.5 of the integration doc).
 */
export interface ProfilePhoneShape {
  types: string[];
  keys: string[];
}

export type ProfilePhoneResult =
  | { ok: true; phoneE164: string; counts: ProfilePhoneCounts; shape: ProfilePhoneShape }
  | {
      ok: false;
      reason: ProfilePhoneFailureCode;
      counts: ProfilePhoneCounts;
      shape: ProfilePhoneShape;
    };

/**
 * The field names a phone number is published under.
 *
 * Truecaller's samples show `phoneNumbers: ["919999999999"]`, and that is read
 * first. A partner profile can also carry each number as an object — the
 * documented mobile SDK profile has `phoneNumber` plus `countryCode`, and the
 * drop-call verification endpoint returns the same pair as a single object — so
 * those field names are read too instead of refusing the whole profile. A field
 * this list does not name is never guessed at by key.
 */
const PHONE_FIELDS = [
  "phoneNumber",
  "phone_number",
  "number",
  "phone",
  "msisdn",
  "e164",
  "nationalNumber",
  "national_number",
  "value",
] as const;

/** Case-insensitive, so `PhoneNumber` and `phoneNumber` are the same field. */
const PHONE_FIELD_SET = new Set<string>(PHONE_FIELDS.map((field) => field.toLowerCase()));

/** Enough to identify a shape in a support report; not a schema dump. */
const MAX_SHAPE_KEYS = 8;

/**
 * A string, or a JSON number that holds the same digits.
 *
 * `919999999999` serialised as a number is exactly representable (far inside
 * the safe-integer range), so accepting it cannot change which number was
 * verified; refusing it merely because it is not quoted would.
 */
function asPhoneString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return null;
}

/**
 * The Indian mobiles inside a value, walking arrays and objects to `depth`.
 *
 * This is a fallback for shapes this code cannot name, never the first choice: a
 * value is kept only if `normalizeIndianMobile` accepts it, so a city, a name or
 * a zip code is discarded rather than misread.
 */
function indianMobilesWithin(value: unknown, depth: number): string[] {
  const found: string[] = [];
  const walk = (node: unknown, level: number): void => {
    if (level < 0 || node === null || node === undefined) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, level - 1);
      return;
    }
    if (typeof node === "object") {
      for (const item of Object.values(node as Record<string, unknown>)) walk(item, level - 1);
      return;
    }
    const text = asPhoneString(node);
    if (text && normalizeIndianMobile(text)) found.push(text);
  };
  walk(value, depth);
  return found;
}

interface ExtractedPhoneValues {
  values: string[];
  types: string[];
  keys: string[];
}

/**
 * Everything in a `phoneNumbers` list that could be a number, in entry order.
 *
 * Never a guess: a string entry is taken as written, a number entry as its
 * digits, a one-level array is flattened, and an object is read through
 * `PHONE_FIELDS`. Only when an object has none of those fields is a value taken
 * because it already satisfies the Indian mobile rule — so an unrelated field
 * (a city, a name, a zip code) can never become a phone number here.
 */
function extractPhoneValues(raw: unknown[]): ExtractedPhoneValues {
  const values: string[] = [];
  const types = new Set<string>();
  const keys = new Set<string>();

  for (const entry of raw) {
    if (Array.isArray(entry)) {
      types.add("array");
      for (const inner of entry) {
        const value = asPhoneString(inner);
        if (value) values.push(value);
      }
      continue;
    }
    if (entry && typeof entry === "object") {
      types.add("object");
      const record = entry as Record<string, unknown>;
      const own = Object.keys(record).filter((key) => /^[A-Za-z0-9_]{1,24}$/.test(key));
      for (const key of own.slice(0, MAX_SHAPE_KEYS)) keys.add(key);

      let named: string[] = [];
      for (const key of own) {
        if (!PHONE_FIELD_SET.has(key.toLowerCase())) continue;
        const value = asPhoneString(record[key]);
        if (value) named.push(value);
      }
      if (named.length === 0) {
        // No field this code names. Take only values that already satisfy the
        // Indian mobile rule, two levels in, so a nested payload still reads and
        // a non-phone value can never become a number.
        named = indianMobilesWithin(record, 2);
      }
      values.push(...named);
      continue;
    }
    types.add(entry === null ? "null" : typeof entry);
    const value = asPhoneString(entry);
    if (value) values.push(value);
  }

  return { values, types: [...types].sort(), keys: [...keys].sort() };
}

/**
 * Exactly one verified Indian mobile is required.
 *
 * Two different numbers in one profile is ambiguous, and guessing which one owns
 * the account is how duplicate or wrong-account sign-ins happen. The caller gets
 * a discriminated result instead of null, so the failure names its cause.
 */
export function verifiedPhoneFromProfile(body: TruecallerProfileBody): ProfilePhoneResult {
  const raw = Array.isArray(body?.phoneNumbers) ? body.phoneNumbers : [];
  const extracted = extractPhoneValues(raw);
  const shape: ProfilePhoneShape = { types: extracted.types, keys: extracted.keys };
  const counts: ProfilePhoneCounts = {
    entries: raw.length,
    strings: raw.filter((entry) => typeof entry === "string").length,
    indian: 0,
  };
  const valid = new Set<string>();
  for (const value of extracted.values) {
    const normalized = normalizeIndianMobile(value);
    if (normalized) valid.add(normalized);
  }
  counts.indian = valid.size;

  if (counts.entries === 0) {
    return { ok: false, reason: "profile.phones_missing", counts, shape };
  }
  // Entries exist but nothing in them could be read as a number at all — not a
  // string, not a numeric field of an object, not a JSON number.
  if (extracted.values.length === 0) {
    return { ok: false, reason: "profile.phones_not_strings", counts, shape };
  }
  if (counts.indian === 0) {
    return { ok: false, reason: "profile.phones_non_indian", counts, shape };
  }

  const numbers = [...valid].sort();
  if (numbers.length > 1) {
    return { ok: false, reason: "profile.phones_ambiguous", counts, shape };
  }
  return { ok: true, phoneE164: numbers[0], counts, shape };
}

/**
 * The distinct Indian mobiles a profile did carry, for the case where the choice
 * belongs to the person rather than to us.
 *
 * Sorted, so the index a browser shows is stable for the life of the request.
 * This is the only function that hands the numbers back, and its caller stores
 * digests rather than the numbers themselves.
 */
export function distinctIndianNumbers(body: TruecallerProfileBody): string[] {
  const raw = Array.isArray(body?.phoneNumbers) ? body.phoneNumbers : [];
  const valid = new Set<string>();
  for (const value of extractPhoneValues(raw).values) {
    const normalized = normalizeIndianMobile(value);
    if (normalized) valid.add(normalized);
  }
  return [...valid].sort();
}
