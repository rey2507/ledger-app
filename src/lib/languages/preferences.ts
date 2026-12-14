/**
 * Language preference rules, with no database and no React.
 *
 * Kept pure so the exact rules the server enforces are the ones the test suite
 * exercises: at least one language, exactly one of them primary, and no
 * unknown code silently dropped.
 */
import { isAccountLanguage, PICKER_LANGUAGES } from "../i18n/languages";

export type LanguagePreferenceError =
  | "no_language"
  | "no_primary"
  | "primary_not_selected"
  | "unknown_language"
  | "too_many";

export interface LanguageSelection {
  /** The interface language. Always one of `languages`. */
  primary: string;
  /** Every selected language, primary first, without duplicates. */
  languages: string[];
}

export type LanguageSelectionResult =
  | ({ ok: true } & LanguageSelection)
  | { ok: false; reason: LanguagePreferenceError };

/**
 * Normalises a submission from the picker.
 *
 * Unknown codes are refused rather than filtered: silently dropping a language
 * a person chose is how a preference gets lost without anyone noticing. English
 * is an account language like any other, so it round-trips through the picker.
 */
export function normaliseLanguageSelection(input: {
  primary?: string | null;
  languages?: (string | null | undefined)[];
}): LanguageSelectionResult {
  const seen = new Set<string>();
  const languages: string[] = [];

  for (const raw of input.languages ?? []) {
    const code = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (!code) continue;
    if (!isAccountLanguage(code)) return { ok: false, reason: "unknown_language" };
    if (seen.has(code)) continue;
    seen.add(code);
    languages.push(code);
  }

  if (languages.length === 0) return { ok: false, reason: "no_language" };
  // The ceiling counts English too, or a full picker selection would be refused.
  if (languages.length > PICKER_LANGUAGES.length) return { ok: false, reason: "too_many" };

  const primary = String(input.primary ?? "").trim().toLowerCase();
  if (!primary) return { ok: false, reason: "no_primary" };
  if (!seen.has(primary)) return { ok: false, reason: "primary_not_selected" };

  return {
    ok: true,
    primary,
    // Primary first keeps the stored order meaningful without a sort column.
    languages: [primary, ...languages.filter((code) => code !== primary)],
  };
}

/** Languages to keep in the picker when someone reopens it. */
export function selectionFromRows(
  rows: { locale: string; is_primary: number }[],
): LanguageSelection | null {
  // A stored English row must survive a reload; dropping it here would silently
  // change the person's primary language the next time they saved the form.
  const valid = rows.filter((row) => isAccountLanguage(row.locale));
  if (valid.length === 0) return null;
  const primary = valid.find((row) => Number(row.is_primary) === 1)?.locale ?? valid[0].locale;
  return { primary, languages: valid.map((row) => row.locale) };
}
