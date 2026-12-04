/**
 * UPI identifiers, URIs and Android intents.
 *
 * The UPI URI scheme (`upi://pay?...`) is a public, documented handoff between
 * apps. Building one needs no registration, gateway or credentials: the merchant
 * enters their own UPI ID and this module turns it into the standard URI.
 *
 * What this deliberately is not: there is no NPCI connection, no PSP credential,
 * no collect request and no settlement. Opening a UPI app and pressing pay is
 * the customer's action, in the customer's app, and the result is only known to
 * this ledger when the merchant imports their own bank statement.
 */

/** A VPA is `handle@psp`. Handles are letters, digits and a few separators. */
const VPA_LOCAL_PART = /^[a-z0-9](?:[a-z0-9._-]{0,58}[a-z0-9])?$/;
const VPA_PSP = /^[a-z][a-z0-9]{1,30}$/;

export type VpaResult =
  | { ok: true; vpa: string }
  | { ok: false; reason: "empty" | "length" | "format" };

/**
 * Normalises and validates a merchant/customer UPI ID.
 *
 * Lower-cased because UPI handles are case-insensitive and the same ID typed
 * twice must not become two records. The PSP part is restricted to letters and
 * digits: a dot in the handle is how lookalike domains are made, and no Indian
 * PSP issues handles shaped like that.
 */
export function normaliseVpa(raw: string): VpaResult {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return { ok: false, reason: "empty" };
  if (value.length > 100) return { ok: false, reason: "length" };
  if (value.split("@").length !== 2) return { ok: false, reason: "format" };
  const [local, psp] = value.split("@");
  if (!VPA_LOCAL_PART.test(local)) return { ok: false, reason: "format" };
  if (/\.\.|\.-|-\./.test(local)) return { ok: false, reason: "format" };
  if (!VPA_PSP.test(psp)) return { ok: false, reason: "format" };
  return { ok: true, vpa: value };
}

/** True when a string looks like a VPA, without throwing or normalising. */
export function looksLikeVpa(value: string): boolean {
  return normaliseVpa(value).ok;
}

/** UPI amounts are decimal rupees with at most two places. */
export function upiAmount(minor: number): string {
  const rounded = Math.max(0, Math.round(minor));
  return `${Math.floor(rounded / 100)}.${String(rounded % 100).padStart(2, "0")}`;
}

export interface UpiTarget {
  /** Payee VPA, e.g. shop@okhdfcbank */
  vpa: string;
  /** Payee name shown by the UPI app. */
  payeeName: string;
  /** Amount in paise. Omit or 0 to let the payer enter it. */
  amountMinor?: number;
  /** Merchant transaction reference, kept to 35 alphanumerics by the scheme. */
  reference?: string;
  /** Short note shown in the payer's app. */
  note?: string;
  /** Merchant category code, only when the merchant actually has one. */
  merchantCode?: string;
}

function cleanReference(value: string | undefined): string {
  return String(value ?? "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 35);
}

function cleanNote(value: string | undefined): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 50);
}

function query(target: UpiTarget): string {
  const params: [string, string][] = [
    ["pa", target.vpa],
    ["pn", String(target.payeeName ?? "").trim().slice(0, 50)],
  ];
  if (target.merchantCode?.trim()) params.push(["mc", target.merchantCode.trim()]);
  const reference = cleanReference(target.reference);
  if (reference) params.push(["tr", reference]);
  const note = cleanNote(target.note);
  if (note) params.push(["tn", note]);
  if (target.amountMinor && target.amountMinor > 0) {
    params.push(["am", upiAmount(target.amountMinor)]);
  }
  params.push(["cu", "INR"]);
  return params
    .filter(([, value]) => value !== "")
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
}

/**
 * The standard UPI payment URI. Parameter order is fixed so the same request
 * always produces byte-identical links and QRs, which is what makes a printed
 * QR and a shared link comparable.
 */
export function buildUpiUri(target: UpiTarget): string {
  return `upi://pay?${query(target)}`;
}

export interface UpiApp {
  id: string;
  label: string;
  packageName: string;
  playStoreId: string;
}

/**
 * Publicly documented UPI app packages. Only these may be addressed by an
 * intent: a package name arriving from a request would otherwise let a link
 * launch any installed app.
 */
export const UPI_APPS: UpiApp[] = [
  {
    id: "gpay",
    label: "Google Pay",
    packageName: "com.google.android.apps.nbu.paisa.user",
    playStoreId: "com.google.android.apps.nbu.paisa.user",
  },
  {
    id: "phonepe",
    label: "PhonePe",
    packageName: "com.phonepe.app",
    playStoreId: "com.phonepe.app",
  },
  {
    id: "paytm",
    label: "Paytm",
    packageName: "net.one97.paytm",
    playStoreId: "net.one97.paytm",
  },
  {
    id: "bhim",
    label: "BHIM",
    packageName: "in.org.npci.upiapp",
    playStoreId: "in.org.npci.upiapp",
  },
];

export function findUpiApp(packageName: string): UpiApp | null {
  return UPI_APPS.find((app) => app.packageName === packageName) ?? null;
}

/**
 * Android intent that opens one named UPI app, with the Play Store as the
 * browser fallback when the app is not installed. Returns null for a package
 * that is not on the allowlist rather than building an arbitrary intent.
 */
export function buildUpiIntent(target: UpiTarget, packageName: string): string | null {
  const app = findUpiApp(packageName);
  if (!app) return null;
  const fallback = `https://play.google.com/store/apps/details?id=${encodeURIComponent(app.playStoreId)}`;
  const body = query(target);
  return (
    `intent://pay?${body}#Intent;scheme=upi;package=${app.packageName};` +
    `S.browser_fallback_url=${encodeURIComponent(fallback)};end`
  );
}

/** A plain `upi://` link, used as the "any UPI app" option. */
export function buildUpiLink(target: UpiTarget): string {
  return buildUpiUri(target);
}

/** Days a request stays payable, clamped so a link cannot be issued forever. */
export const MIN_REQUEST_DAYS = 1;
export const MAX_REQUEST_DAYS = 90;

export function clampRequestDays(days: number): number {
  if (!Number.isFinite(days)) return 7;
  return Math.min(MAX_REQUEST_DAYS, Math.max(MIN_REQUEST_DAYS, Math.round(days)));
}

/** Expiry timestamp from an issue date and a number of days. */
export function expiryFrom(issuedOn: Date, days: number): string {
  const expiry = new Date(issuedOn.getTime() + clampRequestDays(days) * 86_400_000);
  return expiry.toISOString();
}

/** Random, unguessable token for a public payment link (not a sequential id). */
export function shareToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
