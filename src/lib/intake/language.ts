/**
 * Script and language hints for acquisition.
 *
 * This module answers one narrow question: which script did this text use, and
 * which language is most likely? The answer drives two decisions — which OCR
 * language pack to load, and which speech-recognition language to start with —
 * and nothing else.
 *
 * It is a hint, never a claim. A Devanagari sentence can be Hindi, Marathi,
 * Konkani or Nepali, and the letters alone cannot always tell them apart. The
 * hint chooses a default; the person can override it, and the capability matrix
 * only claims a language when its own tests pass.
 *
 * Pure and dependency-free so the server extractor and the browser OCR/voice
 * code can share exactly the same ranges.
 */

export interface ScriptRange {
  script: string;
  /** Most likely ISO 639 language for text written in this script. */
  language: string;
  start: number;
  end: number;
}

export const SCRIPT_RANGES: ScriptRange[] = [
  { script: "Devanagari", language: "hi", start: 0x0900, end: 0x097f },
  { script: "Bengali", language: "bn", start: 0x0980, end: 0x09ff },
  { script: "Gurmukhi", language: "pa", start: 0x0a00, end: 0x0a7f },
  { script: "Gujarati", language: "gu", start: 0x0a80, end: 0x0aff },
  { script: "Odia", language: "or", start: 0x0b00, end: 0x0b7f },
  { script: "Tamil", language: "ta", start: 0x0b80, end: 0x0bff },
  { script: "Telugu", language: "te", start: 0x0c00, end: 0x0c7f },
  { script: "Kannada", language: "kn", start: 0x0c80, end: 0x0cff },
  { script: "Malayalam", language: "ml", start: 0x0d00, end: 0x0d7f },
  { script: "Ol Chiki", language: "sat", start: 0x1c50, end: 0x1c7f },
  { script: "Arabic", language: "ur", start: 0x0600, end: 0x06ff },
  { script: "Arabic Supplement", language: "ur", start: 0x0750, end: 0x077f },
];

export interface ScriptCount {
  script: string;
  language: string;
  count: number;
}

export interface LanguageHint {
  /** Most likely ISO 639 code, or null when the text has no letters. */
  code: string | null;
  /** Human-readable script name, or null. */
  script: string | null;
  /** Share of script letters written in the dominant script (0–1). */
  confidence: number;
  /** More than one script carried a meaningful share of the text. */
  mixed: boolean;
}

const LETTER = /[\p{L}\p{M}]/gu;

/** Counts letters per script. Latin, Cyrillic and the rest are not listed. */
export function countScripts(text: string): ScriptCount[] {
  const counts = new Map<string, ScriptCount>();
  for (const char of text.match(LETTER) ?? []) {
    const codePoint = char.codePointAt(0) ?? 0;
    const range = SCRIPT_RANGES.find((entry) => codePoint >= entry.start && codePoint <= entry.end);
    if (!range) continue;
    const existing = counts.get(range.script);
    if (existing) existing.count += 1;
    else counts.set(range.script, { script: range.script, language: range.language, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
}

/**
 * The likely language of a piece of text.
 *
 * Latin text is reported as English: Hinglish is detected by its vocabulary in
 * the extractor, not by its letters, and calling every Latin sentence "Hindi"
 * would be worse than calling it English.
 */
export function detectLanguage(text: string): LanguageHint {
  const input = text ?? "";
  const scripts = countScripts(input);
  const latin = (input.match(/[A-Za-z]/g) ?? []).length;
  const totalScriptLetters = scripts.reduce((sum, entry) => sum + entry.count, 0);
  const total = totalScriptLetters + latin;
  if (total === 0) return { code: null, script: null, confidence: 0, mixed: false };

  if (latin >= totalScriptLetters || scripts.length === 0) {
    return { code: "en", script: "Latin", confidence: latin / total, mixed: totalScriptLetters > 0 };
  }

  const [first, second] = scripts;
  const meaningful = totalScriptLetters * 0.15;
  return {
    code: first.language,
    script: first.script,
    confidence: first.count / totalScriptLetters,
    mixed: Boolean(second && second.count >= meaningful) || latin >= total * 0.15,
  };
}

/* -------------------------------------------------------------------------- */
/* OCR language packs                                                         */
/* -------------------------------------------------------------------------- */

/**
 * App language → tesseract traineddata. Only packs that ship in `public/ocr`
 * are listed: a mapping without the file would download a 404 and fail at the
 * worst possible moment.
 */
export const OCR_PACK_FOR_LANGUAGE: Record<string, string> = {
  en: "eng",
  hi: "hin",
  mr: "mar",
  ne: "nep",
  bn: "ben",
  as: "asm",
  gu: "guj",
  pa: "pan",
  or: "ori",
  ta: "tam",
  te: "tel",
  kn: "kan",
  ml: "mal",
  ur: "urd",
  sd: "snd",
};

/** Packs bundled with the app. Kept in sync with `public/ocr/*.traineddata`. */
export const OCR_PACKS = [
  "eng",
  "hin",
  "mar",
  "nep",
  "ben",
  "asm",
  "guj",
  "pan",
  "ori",
  "tam",
  "tel",
  "kan",
  "mal",
  "urd",
  "snd",
] as const;

export function hasOcrPack(language: string): boolean {
  return Boolean(OCR_PACK_FOR_LANGUAGE[language]);
}

/**
 * Builds the tesseract language string.
 *
 * At most two packs: recognition time and downloaded bytes grow with each one,
 * and a phone reading an invoice does not need nine scripts initialised. The
 * person's first matching preference is always included; English is added as a
 * fallback because invoice totals, tax labels and UPI handles are printed in
 * Latin even on an Indian-language invoice.
 */
export function ocrLanguageFor(languages: string[]): string {
  const packs: string[] = [];
  for (const language of languages) {
    const pack = OCR_PACK_FOR_LANGUAGE[language];
    if (pack && !packs.includes(pack)) packs.push(pack);
    if (packs.length >= 2) break;
  }
  if (packs.length === 0) packs.push("eng");
  if (!packs.includes("eng") && packs.length < 2) packs.push("eng");
  return packs.join("+");
}

/** Speech-recognition tags, matching the `lang` attribute the API expects. */
export const SPEECH_TAGS: Record<string, string> = {
  en: "en-IN",
  hi: "hi-IN",
  bn: "bn-IN",
  gu: "gu-IN",
  kn: "kn-IN",
  ml: "ml-IN",
  mr: "mr-IN",
  ne: "ne-IN",
  or: "or-IN",
  pa: "pa-IN",
  sd: "sd-IN",
  ta: "ta-IN",
  te: "te-IN",
  ur: "ur-IN",
};

export function speechTag(language: string): string {
  return SPEECH_TAGS[language] ?? "en-IN";
}
