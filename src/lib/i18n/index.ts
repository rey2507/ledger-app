import { en, type DictKey, type Dictionary } from "./en";
import { hi } from "./hi";
import { DEFAULT_LOCALE, LOCALE_META, LOCALE_TAGS, type Locale } from "./config";

const PARTIAL: Partial<Record<Locale, Partial<Dictionary>>> = { hi };

export type Translator = (key: DictKey, vars?: Record<string, string | number>) => string;

export function getDictionary(locale: Locale): Dictionary {
  const overrides = PARTIAL[locale];
  return overrides ? ({ ...en, ...overrides } as Dictionary) : en;
}

export function getTranslator(locale: Locale): Translator {
  const dictionary = getDictionary(locale);
  return (key, vars) => {
    const template = dictionary[key] ?? en[key] ?? key;
    if (!vars) return template;
    return template.replace(/\{(\w+)\}/g, (match, name: string) =>
      vars[name] === undefined ? match : String(vars[name]),
    );
  };
}

export function isCompleteLocale(locale: Locale): boolean {
  return LOCALE_META[locale].complete;
}

/** Accepts YYYY-MM-DD or a full ISO timestamp; renders in the reader's locale. */
export function formatDate(
  value: string,
  locale: Locale = DEFAULT_LOCALE,
  style: "short" | "medium" | "long" | "day" = "medium",
  timeZone?: string,
): string {
  if (!value) return "";
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return value;
  const tag = LOCALE_TAGS[locale] ?? "en-IN";
  // A bare YYYY-MM-DD is already a business-local date; a full timestamp is
  // rendered in the business's zone when one is supplied.
  const zone = value.length === 10 || !timeZone ? {} : { timeZone };
  if (style === "short") {
    return new Intl.DateTimeFormat(tag, { day: "2-digit", month: "short", ...zone }).format(date);
  }
  if (style === "day") {
    return new Intl.DateTimeFormat(tag, { weekday: "short", ...zone }).format(date);
  }
  if (style === "long") {
    return new Intl.DateTimeFormat(tag, {
      day: "numeric",
      month: "long",
      year: "numeric",
      ...zone,
    }).format(date);
  }
  return new Intl.DateTimeFormat(tag, {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...zone,
  }).format(date);
}

export function formatTime(
  value: string,
  locale: Locale = DEFAULT_LOCALE,
  timeZone?: string,
): string {
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(LOCALE_TAGS[locale] ?? "en-IN", {
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

export function formatMonth(value: string, locale: Locale = DEFAULT_LOCALE): string {
  const date = new Date(`${value.slice(0, 7)}-01T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(LOCALE_TAGS[locale] ?? "en-IN", {
    month: "long",
    year: "numeric",
  }).format(date);
}

export * from "./config";
export type { DictKey };
