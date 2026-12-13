/**
 * Language preference rules, with no database and no React.
 *
 * Kept pure so the exact rules the server enforces are the ones the test suite
 * exercises: at least one language, exactly one of them primary, and no
 * unknown code silently dropped.
 */
import { isLanguageCode, LANGUAGE_CODES } from "../i18n/languages";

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
 * a person chose is how a preference gets lost without anyone noticing.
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
    if (!isLanguageCode(code)) return { ok: false, reason: "unknown_language" };
    if (seen.has(code)) continue;
    seen.add(code);
    languages.push(code);
  }

  if (languages.length === 0) return { ok: false, reason: "no_language" };
  if (languages.length > LANGUAGE_CODES.length) return { ok: false, reason: "too_many" };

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
  const valid = rows.filter((row) => isLanguageCode(row.locale));
  if (valid.length === 0) return null;
  const primary = valid.find((row) => Number(row.is_primary) === 1)?.locale ?? valid[0].locale;
  return { primary, languages: valid.map((row) => row.locale) };
}
