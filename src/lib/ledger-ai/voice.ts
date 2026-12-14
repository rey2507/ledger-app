/**
 * Voice language and voice selection.
 *
 * Two questions are answered here, and both are pure so they can be tested
 * without a browser:
 *
 *   which language did the person choose?  A short, fixed list of ten, kept in
 *                                          this browser only.
 *   which installed voice can read it?     A voice whose language tag matches.
 *                                          An Indian language never falls back
 *                                          to an English voice.
 *
 * Speech recognition still detects the language of the transcript. This module
 * only supplies the starting hint and the manual choice, so detection stays an
 * assistance mechanism and not an unquestionable decision.
 */

export interface VoiceLanguage {
  /** ISO 639 code, as stored in the browser. */
  code: string;
  /** BCP 47 tag for speech recognition and synthesis. */
  tag: string;
  /** Name in its own script. */
  native: string;
  english: string;
}

/** The ten languages the voice selector offers, in the requested order. */
export const VOICE_LANGUAGES: readonly VoiceLanguage[] = [
  { code: "hi", tag: "hi-IN", native: "हिन्दी", english: "Hindi" },
  { code: "bn", tag: "bn-IN", native: "বাংলা", english: "Bengali" },
  { code: "ta", tag: "ta-IN", native: "தமிழ்", english: "Tamil" },
  { code: "te", tag: "te-IN", native: "తెలుగు", english: "Telugu" },
  { code: "mr", tag: "mr-IN", native: "मराठी", english: "Marathi" },
  { code: "gu", tag: "gu-IN", native: "ગુજરાતી", english: "Gujarati" },
  { code: "kn", tag: "kn-IN", native: "ಕನ್ನಡ", english: "Kannada" },
  { code: "ml", tag: "ml-IN", native: "മലയാളം", english: "Malayalam" },
  { code: "pa", tag: "pa-IN", native: "ਪੰਜਾਬੀ", english: "Punjabi" },
  { code: "en", tag: "en-IN", native: "English", english: "English" },
];

const BY_CODE = new Map(VOICE_LANGUAGES.map((language) => [language.code, language]));

/** The key that remembers the choice. It is local to this browser. */
export const VOICE_LANGUAGE_KEY = "khata.assistant.language";

/**
 * One of the ten languages, when the code names one.
 *
 * `hi-Latn` (Hinglish) is the same spoken language as Hindi, so detection of
 * romanised Hindi points the selector and the voice at Hindi.
 */
export function voiceLanguage(code: string | null | undefined): VoiceLanguage | null {
  if (!code) return null;
  const normalised = code.trim();
  if (normalised === "hi-Latn") return BY_CODE.get("hi") ?? null;
  return BY_CODE.get(normalised) ?? null;
}

/**
 * The language to start with: the saved choice, else the interface language,
 * else English. A saved value that is not one of the ten is ignored, so a stale
 * or edited storage value cannot become a language tag.
 */
export function preferredVoiceLanguage(
  stored: string | null | undefined,
  locale: string,
): VoiceLanguage {
  return voiceLanguage(stored) ?? voiceLanguage(locale) ?? BY_CODE.get("en")!;
}

function normaliseTag(value: string): string {
  return value.trim().toLowerCase().replace(/_/g, "-");
}

/**
 * A voice that speaks `tag`, or null.
 *
 * The exact tag wins. Then any region of the same language is accepted, because
 * `hi-IN` and `hi` are the same language spoken by the same engine. A different
 * language is never accepted: a Hindi answer must not be read by an English
 * voice, even when no Hindi voice is installed. The caller shows the text and
 * says the voice is missing.
 */
export function matchingVoice<T extends { lang: string }>(
  voices: readonly T[],
  tag: string,
): T | null {
  const wanted = normaliseTag(tag);
  if (!wanted) return null;
  const exact = voices.find((voice) => normaliseTag(voice.lang) === wanted);
  if (exact) return exact;
  const primary = wanted.split("-")[0];
  if (!primary) return null;
  return (
    voices.find((voice) => normaliseTag(voice.lang).split("-")[0] === primary) ?? null
  );
}
