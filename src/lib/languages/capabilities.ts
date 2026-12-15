/**
 * What each of the 22 Eighth Schedule languages actually supports.
 *
 * Four capabilities are recorded separately, because they are different jobs
 * with different evidence:
 *
 *   interfaceTranslation  a dictionary file exists for the screen.
 *   typedUnderstanding    a typed question is understood, not answered wrongly.
 *   speechInput           spoken words become text in this language.
 *   speechOutput          an installed voice reads the answer in this language.
 *
 * A capability is marked `supported` only when there is evidence for the whole
 * job. `partial` means evidence exists for part of it. `absent` means the thing
 * itself does not exist (no dictionary). `unknown` means nobody has checked.
 *
 * This table is the single honest source. The picker label and the `complete`
 * flag on a locale are derived from it, so a language cannot be shown as ready
 * while a required piece is missing. Do not raise a state without adding the
 * evidence that proves it.
 */

export type CapabilityState = "supported" | "partial" | "absent" | "unknown";

export interface LanguageCapabilities {
  /** A dictionary for the screen, and how much of it is translated. */
  interfaceTranslation: CapabilityState;
  /** A typed question in this language reaches the right intent. */
  typedUnderstanding: CapabilityState;
  /** Speech recognition accepts this language in the browser. */
  speechInput: CapabilityState;
  /** A voice that reads this language is installed, and was heard working. */
  speechOutput: CapabilityState;
  /** What was actually checked, and when. */
  evidence: string;
}

const NO_DICTIONARY = "No dictionary file: the interface falls back to English.";
const NO_TYPED_TEST =
  "Only English, Devanagari Hindi and romanised Hindi keywords are handled today; no measured test for this language.";
const NO_SPEECH_TEST =
  "No real-device microphone test has run in this language; on-device recognition is not proven.";
const NO_VOICE_TEST =
  "No installed voice has been heard reading this language; the browser may have none.";

function absent(evidence: string): LanguageCapabilities {
  return {
    interfaceTranslation: "absent",
    typedUnderstanding: "unknown",
    speechInput: "unknown",
    speechOutput: "unknown",
    evidence,
  };
}

/**
 * A tier-1 language: no dictionary, but a golden typed-question set passes.
 * The golden set is evidence for those words, not for the whole language, so
 * the state stays `partial`.
 */
function typedGolden(evidence: string): LanguageCapabilities {
  return {
    interfaceTranslation: "absent",
    typedUnderstanding: "partial",
    speechInput: "unknown",
    speechOutput: "unknown",
    evidence,
  };
}

const M2_EVIDENCE =
  "M2 golden set: 20 typed questions across 10 intents and 8 period questions pass (qa/ledger-ai-m2-tests.cjs); Stage 1.3 adds native digit, unit, date and party-name extraction, mixed-language parsing, translated fixed answers and clarification prompts (qa/ledger-ai-multilingual-tests.cjs). Other phrasings are untested and no native speaker has reviewed the word list or translations.";

/** Constitutional order, keyed by ISO 639 code. */
export const LANGUAGE_CAPABILITIES: Record<string, LanguageCapabilities> = {
  as: absent(NO_DICTIONARY),
  bn: typedGolden(M2_EVIDENCE),
  brx: absent(NO_DICTIONARY),
  doi: absent(NO_DICTIONARY),
  gu: typedGolden(M2_EVIDENCE),
  hi: {
    interfaceTranslation: "partial",
    typedUnderstanding: "partial",
    speechInput: "unknown",
    speechOutput: "unknown",
    evidence:
      "Hindi dictionary has 1,088 of 1,780 English keys (61%); intent keywords cover Devanagari and romanised Hindi only; no real-device microphone or voice test yet. M2 did not add Hindi words.",
  },
  kn: typedGolden(M2_EVIDENCE),
  ks: absent(NO_DICTIONARY),
  kok: absent(NO_DICTIONARY),
  mai: absent(NO_DICTIONARY),
  ml: typedGolden(M2_EVIDENCE),
  mni: absent(NO_DICTIONARY),
  mr: typedGolden(M2_EVIDENCE),
  ne: absent(NO_DICTIONARY),
  or: typedGolden(M2_EVIDENCE),
  pa: typedGolden(M2_EVIDENCE),
  sa: absent(NO_DICTIONARY),
  sat: absent(NO_DICTIONARY),
  sd: absent(NO_DICTIONARY),
  ta: typedGolden(M2_EVIDENCE),
  te: typedGolden(M2_EVIDENCE),
  ur: typedGolden(M2_EVIDENCE),
};

export const CAPABILITY_STATES: readonly CapabilityState[] = [
  "supported",
  "partial",
  "absent",
  "unknown",
];

/** The record for a language, or null for a code that is not on the list. */
export function capabilitiesFor(code: string): LanguageCapabilities | null {
  return LANGUAGE_CAPABILITIES[code] ?? null;
}

/** True only when a language is fully translated for the screen. */
export function interfaceIsComplete(code: string): boolean {
  return capabilitiesFor(code)?.interfaceTranslation === "supported";
}
