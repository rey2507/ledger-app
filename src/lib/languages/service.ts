import "server-only";

import { all, newId, nowIso, run, transaction } from "../db";
import { isLanguageCode } from "../i18n/languages";
import {
  normaliseLanguageSelection,
  selectionFromRows,
  type LanguagePreferenceError,
  type LanguageSelection,
} from "./preferences";

/**
 * Language preferences, per person.
 *
 * A row is a declaration, not a promise: it says the person reads this
 * language. Which dictionary the interface loads is decided separately from
 * `interfaceLocale`, so declaring Santali never produces a broken half-English
 * screen.
 */

interface LanguageRow {
  locale: string;
  is_primary: number;
}

export async function getUserLanguages(userId: string): Promise<LanguageSelection | null> {
  const rows = await all<LanguageRow>(
    `SELECT locale, is_primary FROM user_languages
     WHERE user_id = ?
     ORDER BY is_primary DESC, created_at ASC`,
    [userId],
  );
  return selectionFromRows(rows);
}

/** The primary language, or null when the person has never chosen. */
export async function primaryLanguageFor(userId: string): Promise<string | null> {
  const row = await all<{ locale: string }>(
    `SELECT locale FROM user_languages WHERE user_id = ? AND is_primary = 1 LIMIT 1`,
    [userId],
  );
  const code = row[0]?.locale;
  return code && isLanguageCode(code) ? code : null;
}

export type SaveLanguagesResult =
  | ({ ok: true } & LanguageSelection)
  | { ok: false; reason: LanguagePreferenceError };

/**
 * Replaces the person's selection atomically.
 *
 * Delete-then-insert inside one batch is what makes "exactly one primary" hold:
 * the partial unique index would otherwise reject the new primary while the old
 * one still exists.
 */
export async function saveUserLanguages(
  userId: string,
  input: { primary?: string | null; languages?: (string | null | undefined)[] },
): Promise<SaveLanguagesResult> {
  const checked = normaliseLanguageSelection(input);
  if (!checked.ok) return checked;

  const at = nowIso();
  await transaction(() => {
    run(`DELETE FROM user_languages WHERE user_id = ?`, [userId]);
    for (const locale of checked.languages) {
      run(
        `INSERT INTO user_languages (id, user_id, locale, is_primary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [newId(), userId, locale, locale === checked.primary ? 1 : 0, at, at],
      );
    }
  });

  return checked;
}

/**
 * Makes one language the primary without touching the rest of the selection.
 *
 * Used by the simple language switcher, so changing the interface language from
 * anywhere is the same fact as changing the primary language. Returns false for
 * a code that is not on the Eighth Schedule list, rather than storing it.
 */
export async function setPrimaryLanguage(userId: string, locale: string): Promise<boolean> {
  const code = String(locale ?? "").trim().toLowerCase();
  if (!isLanguageCode(code)) return false;

  const at = nowIso();
  const existing = await all<{ id: string }>(
    `SELECT id FROM user_languages WHERE user_id = ? AND locale = ?`,
    [userId, code],
  );

  await transaction(() => {
    run(`UPDATE user_languages SET is_primary = 0, updated_at = ? WHERE user_id = ?`, [at, userId]);
    if (existing.length > 0) {
      run(`UPDATE user_languages SET is_primary = 1, updated_at = ? WHERE user_id = ? AND locale = ?`, [
        at,
        userId,
        code,
      ]);
    } else {
      run(
        `INSERT INTO user_languages (id, user_id, locale, is_primary, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)`,
        [newId(), userId, code, at, at],
      );
    }
  });
  return true;
}
