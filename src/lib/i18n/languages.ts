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
 * wired. `interfaceComplete` comes from the capability table, never from a
 * wish: it is true only when the dictionary is fully translated. Nothing in the
 * UI may claim a language is supported beyond what that table says.
 */
import { type Locale } from "./config";
import { capabilitiesFor } from "../languages/capabilities";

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
    // The dictionary is only "complete" when the capability table says so; a
    // locale being selectable is not the same claim.
    interfaceComplete: interfaceLocale
      ? capabilitiesFor(code)?.interfaceTranslation === "supported"
      : false,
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

/**
 * English is the base dictionary.
 *
 * It can be a person's account language, but it is not on the Eighth Schedule
 * list, so `isLanguageCode` alone must not decide what may be stored.
 */
export const ENGLISH_LANGUAGE_CODE = "en";

/**
 * English as a pickable language.
 *
 * Kept out of `INDIAN_LANGUAGES` on purpose: the honesty counts are about the
 * 22 scheduled languages, and adding English there would inflate them. English
 * has its own complete dictionary, so it is its own row.
 */
export const ENGLISH_LANGUAGE: IndianLanguage = {
  code: ENGLISH_LANGUAGE_CODE,
  english: "English",
  native: "English",
  script: "Latin",
  interfaceLocale: "en",
  interfaceComplete: true,
};

/** Every language a person may pick: the Eighth Schedule, plus English. */
export const PICKER_LANGUAGES: IndianLanguage[] = [ENGLISH_LANGUAGE, ...INDIAN_LANGUAGES];

/** A code an account may store: the 22 languages, plus English. */
export function isAccountLanguage(value: unknown): value is string {
  return value === ENGLISH_LANGUAGE_CODE || isLanguageCode(value);
}

/** The dictionary an account language renders, or null when none exists. */
export function dictionaryLocaleFor(code: string): Locale | null {
  if (code === ENGLISH_LANGUAGE_CODE) return "en";
  return interfaceLocaleFor(code);
}

/**
 * The numbers behind the honesty sentence, counted from the capability table.
 * Nothing here is typed by hand, so the sentence cannot drift from the table.
 */
export function languageStatusCounts() {
  let interfaceReady = 0;
  let interfacePartial = 0;
  let savedOnly = 0;
  let typedTested = 0;
  let speechInputReady = 0;
  let speechOutputReady = 0;
  for (const language of INDIAN_LANGUAGES) {
    const row = capabilitiesFor(language.code);
    if (!row) continue;
    if (row.interfaceTranslation === "supported") interfaceReady += 1;
    else if (row.interfaceTranslation === "partial") interfacePartial += 1;
    else savedOnly += 1;
    if (row.typedUnderstanding === "supported" || row.typedUnderstanding === "partial") {
      typedTested += 1;
    }
    if (row.speechInput === "supported" || row.speechInput === "partial") speechInputReady += 1;
    if (row.speechOutput === "supported" || row.speechOutput === "partial") speechOutputReady += 1;
  }
  return {
    total: INDIAN_LANGUAGES.length,
    interfaceReady,
    interfacePartial,
    savedOnly,
    typedTested,
    speechInputReady,
    speechOutputReady,
  };
}

/** Variables for `language.honesty`, read from the capability table. */
export function languageHonestyVars(): Record<string, number> {
  return { ...languageStatusCounts() };
}

/** A label that never overstates what is translated. */
export function languageSupportLabel(
  language: IndianLanguage,
  t: (key: "language.ready" | "language.interfacePartial" | "language.savedOnly") => string,
): string {
  // English is the base dictionary; the capability table covers the 22
  // scheduled languages only, so it has no row to read here.
  if (language.code === ENGLISH_LANGUAGE_CODE) return t("language.ready");
  const state = capabilitiesFor(language.code)?.interfaceTranslation;
  if (state === "supported") return t("language.ready");
  if (state === "partial") return t("language.interfacePartial");
  return t("language.savedOnly");
}
