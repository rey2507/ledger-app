import { LOCALE_TAGS, type Locale } from "./i18n/config";

const CURRENCY = "INR";

/**
 * Money is held as integer minor units (paise).
 * Parsing is string based: no number ever passes through a float on the way in
 * or out, so ₹1,23,456.78 is exact.
 */

const MAX_MINOR = 90_00_00_00_00_000; // ₹900 crore in paise

export type AmountParseResult =
  | { ok: true; minor: number }
  | { ok: false; error: "empty" | "invalid" | "too_many_decimals" | "too_large" | "not_positive" };

export function parseAmount(raw: string): AmountParseResult {
  const cleaned = (raw ?? "")
    .replace(/[\u20B9\u00A0\s]/g, "")
    .replace(/,/g, "");
  if (!cleaned) return { ok: false, error: "empty" };
  if (!/^\d+(\.\d*)?$/.test(cleaned)) return { ok: false, error: "invalid" };
  const [whole, fraction = ""] = cleaned.split(".");
  if (fraction.length > 2) return { ok: false, error: "too_many_decimals" };
  const minor = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  if (!Number.isSafeInteger(minor)) return { ok: false, error: "too_large" };
  if (minor > MAX_MINOR) return { ok: false, error: "too_large" };
  if (minor <= 0) return { ok: false, error: "not_positive" };
  return { ok: true, minor };
}

export function minorToInput(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.round(minor));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function formatMoney(
  minor: number,
  locale: Locale = "en",
  options: { withSymbol?: boolean; decimals?: boolean } = {},
): string {
  const { withSymbol = true, decimals = true } = options;
  const value = Math.abs(Math.round(minor)) / 100;
  const formatted = new Intl.NumberFormat(LOCALE_TAGS[locale] ?? "en-IN", {
    minimumFractionDigits: decimals ? 2 : 0,
    maximumFractionDigits: decimals ? 2 : 0,
  }).format(value);
  return withSymbol ? `₹${formatted}` : formatted;
}

export function formatMoneySigned(minor: number, locale: Locale = "en"): string {
  const prefix = minor > 0 ? "+" : minor < 0 ? "−" : "";
  return `${prefix}${formatMoney(minor, locale)}`;
}

/** Lakh / crore short form for headline figures, e.g. ₹12.4 L */
export function formatMoneyCompact(minor: number, locale: Locale = "en"): string {
  const rupees = Math.abs(Math.round(minor)) / 100;
  const sign = minor < 0 ? "−" : "";
  if (rupees >= 1_00_00_000) return `${sign}₹${trim(rupees / 1_00_00_000)} Cr`;
  if (rupees >= 1_00_000) return `${sign}₹${trim(rupees / 1_00_000)} L`;
  if (rupees >= 1_000) return `${sign}₹${trim(rupees / 1_000)}k`;
  return formatMoney(minor, locale, { decimals: false });
}

function trim(value: number): string {
  return value
    .toFixed(2)
    .replace(/\.00$/, "")
    .replace(/(\.\d)0$/, "$1");
}

/** For axis labels and dense tables. */
export function formatMoneyShort(minor: number): string {
  return formatMoneyCompact(minor);
}

export { CURRENCY };
