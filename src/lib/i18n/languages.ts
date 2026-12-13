/**
 * The 22 languages of the Eighth Schedule.
 *
 * This list is deliberately separate from `LOCALES`. `LOCALES` answers "which
 * interface dictionary exists"; this answers "which languages may a person
 * declare". They are not the same set: a person can speak Santali and read the
 * books in English, and we must be able to record that without pretending a
 * Santali interface exists.
 *
 * `interfaceLocale` is non-null only when a dictionary for that language is
 * wired. `interfaceComplete` is true only when that dictionary has been
 * reviewed end to end. Nothing in the UI may claim a language is supported
 * beyond what these two fields say.
 */
import { LOCALE_META, type Locale } from "./config";

export interface IndianLanguage {
  /** ISO 639 code stored with the account. */
  code: string;
  english: string;
  native: string;
  script: string;
  /** The interface dictionary this language maps to, when one exists. */
  interfaceLocale: Locale | null;
  /** True only for a dictionary whose strings have all been translated. */
  interfaceComplete: boolean;
}

function entry(
  code: string,
  english: string,
  native: string,
  script: string,
  interfaceLocale: Locale | null,
): IndianLanguage {
  return {
    code,
    english,
    native,
    script,
    interfaceLocale,
    interfaceComplete: interfaceLocale ? LOCALE_META[interfaceLocale].complete : false,
  };
}

/** Constitutional order of the Eighth Schedule. */
export const INDIAN_LANGUAGES: IndianLanguage[] = [
  entry("as", "Assamese", "অসমীয়া", "Bengali–Assamese", null),
  entry("bn", "Bengali", "বাংলা", "Bengali–Assamese", "bn"),
  entry("brx", "Bodo", "बड़ो", "Devanagari", null),
  entry("doi", "Dogri", "डोगरी", "Devanagari", null),
  entry("gu", "Gujarati", "ગુજરાતી", "Gujarati", "gu"),
  entry("hi", "Hindi", "हिन्दी", "Devanagari", "hi"),
  entry("kn", "Kannada", "ಕನ್ನಡ", "Kannada", "kn"),
  entry("ks", "Kashmiri", "کٲشُر", "Perso-Arabic", null),
  entry("kok", "Konkani", "कोंकणी", "Devanagari", null),
  entry("mai", "Maithili", "मैथिली", "Devanagari", null),
  entry("ml", "Malayalam", "മലയാളം", "Malayalam", "ml"),
  entry("mni", "Manipuri", "মৈতৈলোন্", "Bengali–Assamese", null),
  entry("mr", "Marathi", "मराठी", "Devanagari", "mr"),
  entry("ne", "Nepali", "नेपाली", "Devanagari", null),
  entry("or", "Odia", "ଓଡ଼ିଆ", "Odia", "or"),
  entry("pa", "Punjabi", "ਪੰਜਾਬੀ", "Gurmukhi", "pa"),
  entry("sa", "Sanskrit", "संस्कृतम्", "Devanagari", null),
  entry("sat", "Santali", "ᱥᱟᱱᱛᱟᱲᱤ", "Ol Chiki", null),
  entry("sd", "Sindhi", "سنڌي", "Perso-Arabic", null),
  entry("ta", "Tamil", "தமிழ்", "Tamil", "ta"),
  entry("te", "Telugu", "తెలుగు", "Telugu", "te"),
  entry("ur", "Urdu", "اردو", "Perso-Arabic", "ur"),
];

export const LANGUAGE_CODES: string[] = INDIAN_LANGUAGES.map((language) => language.code);

const BY_CODE = new Map(INDIAN_LANGUAGES.map((language) => [language.code, language]));

export function isLanguageCode(value: unknown): value is string {
  return typeof value === "string" && BY_CODE.has(value);
}

export function languageByCode(value: string): IndianLanguage | null {
  return BY_CODE.get(value) ?? null;
}

/** The dictionary to load for a declared language, or null when none exists. */
export function interfaceLocaleFor(code: string): Locale | null {
  return BY_CODE.get(code)?.interfaceLocale ?? null;
}

/** A label that never overstates what is translated. */
export function languageSupportLabel(
  language: IndianLanguage,
  t: (key: "language.ready" | "language.interfacePartial" | "language.savedOnly") => string,
): string {
  if (language.interfaceComplete) return t("language.ready");
  if (language.interfaceLocale) return t("language.interfacePartial");
  return t("language.savedOnly");
}
