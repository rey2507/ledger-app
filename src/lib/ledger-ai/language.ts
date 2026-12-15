/**
 * Which language did the person speak?
 *
 * Two signals are available before any model call:
 *
 *   script   the Unicode block of the letters. Devanagari is Hindi or Marathi,
 *            Tamil is Tamil, and so on. This is reliable for written scripts.
 *   words    romanised Hindi. "kitna paisa aaya is mahine" has no Devanagari at
 *            all, yet it is Hindi spoken aloud. A small vocabulary check is the
 *            only honest way to notice it without a language model.
 *
 * The result is a hint. When it is weak, the caller asks the person to repeat
 * instead of silently answering in the wrong language.
 */

import { countScripts, detectLanguage } from "../intake/language";

export interface SpokenLanguage {
  /** ISO 639 code, or "hi-Latn" for romanised Hindi. */
  code: string;
  /** ISO tag to send to speech synthesis, e.g. hi-IN. */
  tag: string;
  /** True when the words were Latin script but the vocabulary was Hindi. */
  romanized: boolean;
  confidence: number;
  /** Too little text or no clear signal. Ask for a repeat. */
  uncertain: boolean;
  /** Name shown in the panel, e.g. हिन्दी. */
  label: string;
}

const HINGLISH = new Set([
  "aaj",
  "abhi",
  "aaya",
  "aya",
  "aaye",
  "bata",
  "batao",
  "bataiye",
  "baki",
  "bakaya",
  "dena",
  "dena",
  "hai",
  "hain",
  "hafte",
  "hafta",
  "is",
  "iss",
  "kal",
  "kamai",
  "kaisa",
  "kaise",
  "kahan",
  "kaun",
  "kya",
  "kitna",
  "kitne",
  "kitni",
  "kharch",
  "kharcha",
  "lena",
  "mahine",
  "mahina",
  "mera",
  "mere",
  "meri",
  "mila",
  "milna",
  "munafa",
  "nafa",
  "paisa",
  "paise",
  "pichle",
  "pichhle",
  "sabse",
  "se",
  "tha",
  "the",
  "udhaar",
  "udhar",
  "vasool",
  "zyada",
  "jyada",
  "hisaab",
  "hisab",
  "ka",
  "ki",
  "ko",
  "ne",
  "par",
  "kitna",
  "rupaye",
  "rupees",
]);

const TAGS: Record<string, string> = {
  en: "en-IN",
  hi: "hi-IN",
  "hi-Latn": "hi-IN",
  bn: "bn-IN",
  gu: "gu-IN",
  kn: "kn-IN",
  ml: "ml-IN",
  mr: "mr-IN",
  or: "or-IN",
  pa: "pa-IN",
  ta: "ta-IN",
  te: "te-IN",
  ur: "ur-IN",
};

export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  hi: "Hindi",
  "hi-Latn": "Hindi written in Latin letters (Hinglish)",
  bn: "Bengali",
  gu: "Gujarati",
  kn: "Kannada",
  ml: "Malayalam",
  mr: "Marathi",
  or: "Odia",
  pa: "Punjabi",
  ta: "Tamil",
  te: "Telugu",
  ur: "Urdu",
};

const LABELS: Record<string, string> = {
  en: "English",
  hi: "हिन्दी",
  "hi-Latn": "हिन्दी · Hinglish",
  bn: "বাংলা",
  gu: "ગુજરાતી",
  kn: "ಕನ್ನಡ",
  ml: "മലയാളം",
  mr: "मराठी",
  or: "ଓଡ଼ିଆ",
  pa: "ਪੰਜਾਬੀ",
  ta: "தமிழ்",
  te: "తెలుగు",
  ur: "اردو",
};

export function speechTagFor(code: string): string {
  return TAGS[code] ?? TAGS.en;
}

export function languageNameFor(code: string): string {
  return LANGUAGE_NAMES[code] ?? "English";
}

export function detectQuestionLanguage(text: string): SpokenLanguage {
  const input = (text ?? "").trim();
  const hint = detectLanguage(input);
  const words = input.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const hindiWords = words.filter((word) => HINGLISH.has(word)).length;
  const latin = (input.match(/[A-Za-z]/g) ?? []).length;

  // Romanised Hindi wins over "Latin means English" when enough of the words
  // are Hindi. One stray word is not enough.
  if (latin > 0 && hint.script === "Latin" && hindiWords > 0) {
    const share = hindiWords / Math.max(words.length, 1);
    if (hindiWords >= 2 || share >= 0.34) {
      return {
        code: "hi-Latn",
        tag: TAGS["hi-Latn"],
        romanized: true,
        confidence: Math.min(1, 0.4 + share),
        uncertain: false,
        label: LABELS["hi-Latn"],
      };
    }
  }

  if (!hint.code) {
    return {
      code: "en",
      tag: TAGS.en,
      romanized: false,
      confidence: 0,
      uncertain: true,
      label: LABELS.en,
    };
  }

  // Mixed-language text can have more Latin letters than native letters, so
  // the script hint may say English. A meaningful native share still wins the
  // answer language hint. One native word in an English sentence is not enough.
  let code = hint.code;
  if (code === "en") {
    const scripts = countScripts(input);
    const dominant = scripts[0];
    const nativeLetters = scripts.reduce((sum, entry) => sum + entry.count, 0);
    const totalLetters = nativeLetters + latin;
    if (dominant && nativeLetters > 0 && dominant.count / Math.max(totalLetters, 1) >= 0.15) {
      code = dominant.language;
    }
  }
  const short = words.length < 2 || input.length < 6;
  return {
    code,
    tag: TAGS[code] ?? TAGS.en,
    romanized: false,
    confidence: hint.confidence,
    uncertain: short || (code === "en" && hint.confidence < 0.5 && words.length < 4),
    label: LABELS[code] ?? LABELS.en,
  };
}
