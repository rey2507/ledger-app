import type { DictKey, Translator } from "../i18n";

/**
 * Maps a stable failure code from the UPI service to a sentence.
 *
 * The service never returns a database message; this is the single place a code
 * becomes user-facing text, and an unknown code falls back to the generic
 * sentence rather than showing an internal identifier.
 */
export function upiErrorText(t: Translator, code: string): string {
  const key = `error.${code}` as DictKey;
  const text = t(key);
  return text === key ? t("error.generic") : text;
}
