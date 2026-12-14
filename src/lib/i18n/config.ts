/**
 * Locale architecture from day one.
 *
 * The interface is written for Indian businesses first: INR grouping, Indian
 * date habits and a script that renders every major Indian language. Only
 * English is complete today. Hindi is partly translated; the remaining locales
 * have no dictionary yet and fall back to English string by string, so
 * translation can proceed without code changes. `complete` is a claim about the
 * dictionary, not about the language.
 */
export const LOCALES = [
  "en",
  "hi",
  "ta",
  "te",
  "bn",
  "mr",
  "gu",
  "kn",
  "ml",
  "pa",
  "ur",
  "or",
] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";

export interface LocaleMeta {
  code: Locale;
  native: string;
  english: string;
  tag: string;
  dir: "ltr" | "rtl";
  complete: boolean;
}

export const LOCALE_META: Record<Locale, LocaleMeta> = {
  en: { code: "en", native: "English", english: "English", tag: "en-IN", dir: "ltr", complete: true },
  hi: { code: "hi", native: "हिन्दी", english: "Hindi", tag: "hi-IN", dir: "ltr", complete: false },
  ta: { code: "ta", native: "தமிழ்", english: "Tamil", tag: "ta-IN", dir: "ltr", complete: false },
  te: { code: "te", native: "తెలుగు", english: "Telugu", tag: "te-IN", dir: "ltr", complete: false },
  bn: { code: "bn", native: "বাংলা", english: "Bengali", tag: "bn-IN", dir: "ltr", complete: false },
  mr: { code: "mr", native: "मराठी", english: "Marathi", tag: "mr-IN", dir: "ltr", complete: false },
  gu: { code: "gu", native: "ગુજરાતી", english: "Gujarati", tag: "gu-IN", dir: "ltr", complete: false },
  kn: { code: "kn", native: "ಕನ್ನಡ", english: "Kannada", tag: "kn-IN", dir: "ltr", complete: false },
  ml: { code: "ml", native: "മലയാളം", english: "Malayalam", tag: "ml-IN", dir: "ltr", complete: false },
  pa: { code: "pa", native: "ਪੰਜਾਬੀ", english: "Punjabi", tag: "pa-IN", dir: "ltr", complete: false },
  ur: { code: "ur", native: "اردو", english: "Urdu", tag: "ur-IN", dir: "rtl", complete: false },
  or: { code: "or", native: "ଓଡ଼ିଆ", english: "Odia", tag: "or-IN", dir: "ltr", complete: false },
};

export const LOCALE_TAGS: Record<Locale, string> = Object.fromEntries(
  LOCALES.map((code) => [code, LOCALE_META[code].tag]),
) as Record<Locale, string>;

export const LOCALE_COOKIE = "khata_locale";

export function isLocale(value: string | undefined | null): value is Locale {
  return !!value && (LOCALES as readonly string[]).includes(value);
}

export function localeDir(locale: Locale): "ltr" | "rtl" {
  return LOCALE_META[locale].dir;
}
