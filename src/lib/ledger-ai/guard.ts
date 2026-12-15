/**
 * Gates between a model reply and the screen.
 *
 * The ledger calculates every figure. A model may explain those figures in
 * words; it may not introduce a new one. This module checks the numeric
 * content of a reply against the exact values the server computed, and rejects
 * the reply when anything does not match. The caller then shows the
 * deterministic answer instead.
 *
 * It is deliberately strict: a wrong rupee figure is worse than a plain
 * sentence, and a rejected reply costs nothing.
 */

export interface Grounding {
  /** Money values in minor units (paise). */
  moneyMinor: number[];
  /** Counts, days and other whole numbers that may be spoken. */
  counts: number[];
  /** Years that may appear in a date, e.g. 2026. */
  years: number[];
}

/** Plain numeric tokens, with Indian or Western grouping, and ₹. */
const NUMBER = /(?:₹|Rs\.?|INR)?\s?-?\d[\d,]*(?:\.\d{1,2})?/gi;

export function numericTokens(text: string): string[] {
  return (text.match(NUMBER) ?? []).map((token) => token.replace(/[^\d.,-]/g, "")).filter(Boolean);
}

function valueOf(token: string): number | null {
  const cleaned = token.replace(/,/g, "");
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/**
 * True when every number in `text` is one the caller supplied.
 *
 * A money value may be written with paise or without, and with any grouping.
 * Counts must match exactly. A number that matches nothing means the model has
 * done arithmetic of its own or invented a figure, so the reply is refused.
 */
export function replyIsGrounded(text: string, grounding: Grounding): boolean {
  const tokens = numericTokens(text);
  if (tokens.length === 0) return true;

  const money = new Set<number>();
  for (const minor of grounding.moneyMinor) {
    const rupees = Math.abs(minor) / 100;
    money.add(rupees);
  }
  const counts = new Set(grounding.counts.map((value) => Math.abs(value)));
  const years = new Set(grounding.years);

  for (const token of tokens) {
    const value = valueOf(token);
    if (value === null) return false;
    const absolute = Math.abs(value);
    if (money.has(absolute)) continue;
    if (counts.has(absolute)) continue;
    if (years.has(absolute)) continue;
    return false;
  }
  return true;
}

/**
 * A short reply guard: an answer is a few sentences, not an essay, and it must
 * not contain markup that the panel cannot render.
 */
export function replyShapeOk(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2 || trimmed.length > 700) return false;
  if (/```|<script|<[a-z][^>]*>/i.test(trimmed)) return false;
  if (trimmed.split(/\n{2,}/).length > 3) return false;
  return true;
}

/**
 * True when a reply claims to have changed the books.
 *
 * The app is read-only for the assistant. A model that says it recorded,
 * matched, edited or deleted something is wrong even when every number is
 * grounded, so the reply is refused and the fixed sentence is used.
 */
export function replyClaimsAction(text: string): boolean {
  return /\b(?:i (?:have |'ve )?(?:recorded|posted|added|matched|reconciled|edited|updated|deleted|removed|reversed)|(?:has|have) been (?:recorded|posted|matched|deleted)|i will (?:record|post|match|delete|reverse))\b/i.test(
    text,
  );
}

/** Removes a leading label such as "Answer:" that a model sometimes adds. */
export function cleanReply(text: string): string {
  return text
    .replace(/^(?:answer|ledger ai|assistant)\s*:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}
