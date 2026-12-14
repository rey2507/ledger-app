/**
 * Typed-question vocabulary for the ten priority Indian languages.
 *
 * This module is a word list and a matcher, nothing more. It decides which
 * ledger figure a typed question asks for, so the same deterministic path that
 * already serves English and Hindi can serve these languages without a model.
 *
 * Why a script gate: a Tamil word can never change the meaning of an English
 * question. Vocabulary is only consulted for a language whose script is present
 * in the text, so new words cannot shadow an intent that already matched.
 * Devanagari is shared by Hindi and Marathi, so Marathi words are tried only
 * after every existing Hindi and romanised-Hindi reader has said "unknown".
 *
 * Why stems instead of whole words: these languages add case and tense endings
 * to the same stem (செலவு / செலவுகள்). Matching a distinctive stem is the only
 * offline way to read them; it is also why a capability stays `partial` after
 * this milestone.
 *
 * The matching order below repeats the order in `intent.ts`. Receivables and
 * payables use different stems on purpose: "எனக்கு வரவேண்டிய" is money due to
 * me, "நான் தரவேண்டிய" is money I must pay.
 */

import type { LedgerIntent } from "./intent";
import type { PeriodKind } from "./period";

export type NativeIntent =
  | "received"
  | "spent"
  | "profit"
  | "receivable"
  | "payable"
  | "balances"
  | "pending"
  | "compare";

export type NativePeriod = Exclude<PeriodKind, "default">;

export type ScriptGroup =
  | "bengali"
  | "devanagari"
  | "gujarati"
  | "gurmukhi"
  | "kannada"
  | "malayalam"
  | "odia"
  | "tamil"
  | "telugu"
  | "arabic";

export interface LanguageLexicon {
  code: string;
  english: string;
  script: ScriptGroup;
  /** Verbs that start a write request, e.g. "record" or "write". */
  writeVerbs: readonly string[];
  intents: Partial<Record<NativeIntent, readonly string[]>>;
  periods: Partial<Record<NativePeriod, readonly string[]>>;
}

/**
 * The ten languages of tier 1, in the order the language screens list them.
 * Hindi is not here: its words already live in `intent.ts` and must not move.
 */
export const NATIVE_LANGUAGES: readonly LanguageLexicon[] = [
  {
    code: "bn",
    english: "Bengali",
    script: "bengali",
    writeVerbs: ["লিখুন", "লিখো", "রেকর্ড করুন", "এন্ট্রি করুন"],
    intents: {
      received: ["পেয়েছি", "আয়", "এসেছে"],
      spent: ["খরচ"],
      profit: ["লাভ"],
      receivable: ["পাওনা"],
      payable: ["দেনা", "দিতে হবে"],
      balances: ["ব্যালেন্স", "নগদ", "ব্যাংক"],
      pending: ["বাকি"],
      compare: ["তুলনা"],
    },
    periods: {
      today: ["আজ"],
      yesterday: ["গতকাল"],
      week: ["এই সপ্তাহ", "সপ্তাহ"],
      last_week: ["গত সপ্তাহ"],
      month: ["এই মাস", "মাস"],
      last_month: ["গত মাস"],
      year: ["এই বছর", "বছর"],
      all: ["এখন পর্যন্ত"],
    },
  },
  {
    code: "gu",
    english: "Gujarati",
    script: "gujarati",
    writeVerbs: ["લખો", "નોંધો", "નોંધ કરો", "એન્ટ્રી કરો"],
    intents: {
      received: ["મળ્યા", "આવક", "આવ્યા"],
      spent: ["ખર્ચ"],
      profit: ["નફો", "લાભ"],
      receivable: ["લેવાના", "લેવાનું"],
      payable: ["આપવાના", "ચૂકવવાના", "દેવું"],
      balances: ["સિલક", "રોકડ", "બેંક", "બેલેન્સ"],
      pending: ["બાકી"],
      compare: ["સરખામણી", "તુલના"],
    },
    periods: {
      today: ["આજે", "આજ"],
      yesterday: ["ગઈકાલે"],
      week: ["આ અઠવાડિયે", "અઠવાડિય"],
      last_week: ["ગયા અઠવાડિયે"],
      month: ["આ મહિને", "મહિન"],
      last_month: ["ગયા મહિને"],
      year: ["આ વર્ષે", "વર્ષ"],
      all: ["અત્યાર સુધી"],
    },
  },
  {
    code: "kn",
    english: "Kannada",
    script: "kannada",
    writeVerbs: ["ಬರೆಯಿರಿ", "ದಾಖಲಿಸಿ", "ನಮೂದಿಸಿ"],
    intents: {
      received: ["ಬಂತು", "ಬಂದಿದೆ", "ಆದಾಯ"],
      spent: ["ಖರ್ಚು", "ಖರ್ಚಾಯಿತು"],
      profit: ["ಲಾಭ"],
      receivable: ["ನನಗೆ ಕೊಡಬೇಕು", "ಬರಬೇಕಾದ"],
      payable: ["ನಾನು ಕೊಡಬೇಕು", "ಕೊಡಬೇಕಾದ", "ನೀಡಬೇಕಾದ"],
      balances: ["ಬ್ಯಾಲೆನ್ಸ್", "ನಗದು", "ಬ್ಯಾಂಕ್"],
      pending: ["ಬಾಕಿ"],
      compare: ["ಹೋಲಿಕೆ", "ಹೋಲಿಸಿ"],
    },
    periods: {
      today: ["ಇಂದು", "ಇವತ್ತು"],
      yesterday: ["ನಿನ್ನೆ"],
      week: ["ಈ ವಾರ", "ವಾರ"],
      last_week: ["ಕಳೆದ ವಾರ"],
      month: ["ಈ ತಿಂಗಳು", "ತಿಂಗಳು"],
      last_month: ["ಕಳೆದ ತಿಂಗಳು"],
      year: ["ಈ ವರ್ಷ", "ವರ್ಷ"],
      all: ["ಇಲ್ಲಿಯವರೆಗೆ"],
    },
  },
  {
    code: "ml",
    english: "Malayalam",
    script: "malayalam",
    writeVerbs: ["എഴുതുക", "രേഖപ്പെടുത്തുക", "കുറിക്കുക"],
    intents: {
      received: ["കിട്ടി", "ലഭിച്ചു", "വരുമാനം"],
      spent: ["ചെലവ്", "ചെലവായി"],
      profit: ["ലാഭം"],
      receivable: ["കിട്ടാനുള്ള"],
      payable: ["കൊടുക്കാനുള്ള", "നൽകാനുള്ള"],
      balances: ["ബാലൻസ്", "ക്യാഷ്", "ബാങ്ക്"],
      pending: ["ബാക്കി"],
      compare: ["താരതമ്യം"],
    },
    periods: {
      today: ["ഇന്ന്"],
      yesterday: ["ഇന്നലെ"],
      week: ["ഈ ആഴ്ച", "ആഴ്ച"],
      last_week: ["കഴിഞ്ഞ ആഴ്ച"],
      month: ["ഈ മാസം", "മാസം"],
      last_month: ["കഴിഞ്ഞ മാസം"],
      year: ["ഈ വർഷം", "വർഷം"],
      all: ["ഇതുവരെ"],
    },
  },
  {
    code: "mr",
    english: "Marathi",
    script: "devanagari",
    writeVerbs: ["लिहा", "नोंद करा", "नोंद"],
    intents: {
      received: ["मिळाले", "मिळाला", "उत्पन्न"],
      spent: ["खर्च"],
      profit: ["नफा", "लाभ"],
      receivable: ["येणे", "येणारे"],
      payable: ["देणे", "देय"],
      balances: ["शिल्लक", "रोख", "बँक"],
      pending: ["बाकी", "प्रलंबित"],
      compare: ["तुलना"],
    },
    periods: {
      today: ["आज"],
      yesterday: ["काल"],
      week: ["या आठवड्यात", "आठवड"],
      last_week: ["गेल्या आठवड्यात", "मागील आठवड"],
      month: ["या महिन्यात", "महिन"],
      last_month: ["गेल्या महिन्यात", "मागील महिन"],
      year: ["या वर्षी", "वर्ष"],
      all: ["आतापर्यंत"],
    },
  },
  {
    code: "or",
    english: "Odia",
    script: "odia",
    writeVerbs: ["ଲେଖନ୍ତୁ", "ଲେଖ", "ରେକର୍ଡ କରନ୍ତୁ"],
    intents: {
      received: ["ଆସିଲା", "ମିଳିଲା", "ଆୟ"],
      spent: ["ଖର୍ଚ୍ଚ"],
      profit: ["ଲାଭ"],
      receivable: ["ପାଇବାକୁ"],
      payable: ["ଦେବାକୁ", "ଦେୟ"],
      balances: ["ବାଲାନ୍ସ", "ନଗଦ", "ବ୍ୟାଙ୍କ"],
      pending: ["ବାକି"],
      compare: ["ତୁଳନା"],
    },
    periods: {
      today: ["ଆଜି"],
      yesterday: ["ଗତକାଲି"],
      week: ["ଏହି ସପ୍ତାହ", "ସପ୍ତାହ"],
      last_week: ["ଗତ ସପ୍ତାହ"],
      month: ["ଏହି ମାସ", "ମାସ"],
      last_month: ["ଗତ ମାସ"],
      year: ["ଏହି ବର୍ଷ", "ବର୍ଷ"],
      all: ["ଏପର୍ଯ୍ୟନ୍ତ"],
    },
  },
  {
    code: "pa",
    english: "Punjabi",
    script: "gurmukhi",
    writeVerbs: ["ਲਿਖੋ", "ਦਰਜ ਕਰੋ", "ਐਂਟਰੀ ਕਰੋ"],
    intents: {
      received: ["ਆਏ", "ਮਿਲੇ", "ਆਮਦਨ"],
      spent: ["ਖਰਚ"],
      profit: ["ਮੁਨਾਫਾ", "ਲਾਭ"],
      receivable: ["ਲੈਣੇ", "ਲੈਣਾ"],
      payable: ["ਦੇਣੇ", "ਦੇਣਾ"],
      balances: ["ਬੈਲੰਸ", "ਨਕਦ", "ਬੈਂਕ"],
      pending: ["ਬਾਕੀ"],
      compare: ["ਤੁਲਨਾ", "ਮੁਕਾਬਲਾ"],
    },
    periods: {
      today: ["ਅੱਜ"],
      yesterday: ["ਕੱਲ੍ਹ"],
      week: ["ਇਸ ਹਫ਼ਤੇ", "ਹਫ਼ਤ"],
      last_week: ["ਪਿਛਲੇ ਹਫ਼ਤੇ"],
      month: ["ਇਸ ਮਹੀਨੇ", "ਮਹੀਨ"],
      last_month: ["ਪਿਛਲੇ ਮਹੀਨੇ"],
      year: ["ਇਸ ਸਾਲ", "ਸਾਲ"],
      all: ["ਹੁਣ ਤੱਕ"],
    },
  },
  {
    code: "ta",
    english: "Tamil",
    script: "tamil",
    writeVerbs: ["எழுது", "எழுதுங்கள்", "பதிவு செய்", "பதிவு செய்யுங்கள்"],
    intents: {
      received: ["வந்தது", "வரவு", "கிடைத்தது", "வருமானம்"],
      spent: ["செலவு", "செலவுகள்"],
      profit: ["லாபம்", "இலாபம்"],
      receivable: ["வரவேண்டிய", "கிடைக்கவேண்டிய"],
      payable: ["தரவேண்டிய", "கொடுக்கவேண்டிய", "செலுத்தவேண்டிய"],
      balances: ["இருப்பு", "கையிருப்பு", "ரொக்கம்", "வங்கி"],
      pending: ["நிலுவை", "பாக்கி"],
      compare: ["ஒப்பிடு", "ஒப்பீடு", "ஒப்பிட்டு"],
    },
    periods: {
      today: ["இன்று"],
      yesterday: ["நேற்று"],
      week: ["இந்த வாரம்", "வாரம்"],
      last_week: ["கடந்த வாரம்", "போன வாரம்"],
      month: ["இந்த மாதம்", "மாதம்"],
      last_month: ["கடந்த மாதம்", "போன மாதம்"],
      year: ["இந்த வருடம்", "இந்த ஆண்டு", "ஆண்டு"],
      all: ["இதுவரை"],
    },
  },
  {
    code: "te",
    english: "Telugu",
    script: "telugu",
    writeVerbs: ["రాయండి", "నమోదు చేయండి", "నమోదు"],
    intents: {
      received: ["వచ్చింది", "వచ్చిన", "ఆదాయం", "వసూలు"],
      spent: ["ఖర్చు", "ఖర్చులు"],
      profit: ["లాభం"],
      receivable: ["రావలసిన"],
      payable: ["ఇవ్వాల్సిన", "చెల్లించాల్సిన"],
      balances: ["నిల్వ", "నగదు", "బ్యాంకు", "బ్యాలెన్స్"],
      pending: ["పెండింగ్", "బాకీ"],
      compare: ["పోల్చు", "పోలిక", "పోల్చండి"],
    },
    periods: {
      today: ["ఈరోజు"],
      yesterday: ["నిన్న"],
      week: ["ఈ వారం", "వారం"],
      last_week: ["గత వారం", "పోయిన వారం"],
      month: ["ఈ నెల", "నెల"],
      last_month: ["గత నెల", "పోయిన నెల"],
      year: ["ఈ సంవత్సరం", "ఈ ఏడాది", "సంవత్సరం"],
      all: ["ఇప్పటివరకు"],
    },
  },
  {
    code: "ur",
    english: "Urdu",
    script: "arabic",
    writeVerbs: ["لکھیں", "درج کریں"],
    intents: {
      received: ["ملا", "ملے", "ملی", "آمد", "وصول"],
      spent: ["خرچ", "اخراجات"],
      profit: ["منافع", "نفع"],
      receivable: ["لینے", "وصولی"],
      payable: ["دینے", "واجب الادا"],
      balances: ["بیلنس", "نقد", "بینک"],
      pending: ["باقی"],
      compare: ["موازنہ"],
    },
    periods: {
      today: ["آج"],
      yesterday: ["گزشتہ روز", "پچھلے دن"],
      week: ["اس ہفتے", "ہفتے"],
      last_week: ["گزشتہ ہفتے", "پچھلے ہفتے"],
      month: ["اس ماہ", "اس مہینے", "مہینے"],
      last_month: ["گزشتہ ماہ", "پچھلے مہینے"],
      year: ["اس سال", "سال"],
      all: ["اب تک"],
    },
  },
];

/** Unicode script each group must contain for its vocabulary to be consulted. */
const SCRIPT_PATTERNS: Record<ScriptGroup, RegExp> = {
  bengali: /\p{Script=Bengali}/u,
  devanagari: /\p{Script=Devanagari}/u,
  gujarati: /\p{Script=Gujarati}/u,
  gurmukhi: /\p{Script=Gurmukhi}/u,
  kannada: /\p{Script=Kannada}/u,
  malayalam: /\p{Script=Malayalam}/u,
  odia: /\p{Script=Oriya}/u,
  tamil: /\p{Script=Tamil}/u,
  telugu: /\p{Script=Telugu}/u,
  arabic: /\p{Script=Arabic}/u,
};

const NUMBER = /\p{Nd}/u;

/** The languages whose script appears in the text. Empty for Latin-only text. */
export function nativeLanguagesIn(text: string): LanguageLexicon[] {
  return NATIVE_LANGUAGES.filter((language) => SCRIPT_PATTERNS[language.script].test(text));
}

/**
 * Share of letters that must be in an Indian script before its words are read.
 *
 * Code-mixed text is common, but an English sentence with one Hindi word is an
 * English question. Half the letters is the line: "500 செலவு எவ்வளவு?" is
 * Tamil, "How much did I spend? செலவு" stays English and keeps its intent.
 */
export const NATIVE_SHARE = 0.5;

const NATIVE_LETTER = /[\p{Script=Bengali}\p{Script=Devanagari}\p{Script=Gujarati}\p{Script=Gurmukhi}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Arabic}]/gu;
const ANY_LETTER = /\p{L}/gu;

/** True when the text is written mostly in a script this lexicon covers. */
export function nativeVocabularyApplies(text: string): boolean {
  const letters = text.match(ANY_LETTER)?.length ?? 0;
  if (letters === 0) return false;
  const native = text.match(NATIVE_LETTER)?.length ?? 0;
  return native / letters >= NATIVE_SHARE;
}

function wordsIn(text: string, words: readonly string[] | undefined): boolean {
  return !!words && words.some((word) => text.includes(word));
}

/**
 * True when the text asks to change the books.
 *
 * The same rule as English applies: a write verb at the start, or a write verb
 * anywhere together with an amount. A write request is checked before any read
 * intent so "500 rupees expense, write it" is never answered as a spent total.
 */
export function isNativeWriteRequest(text: string): boolean {
  if (!nativeVocabularyApplies(text)) return false;
  const languages = nativeLanguagesIn(text);
  if (languages.length === 0) return false;
  const starts = languages.some((language) =>
    language.writeVerbs.some((verb) => text.startsWith(verb)),
  );
  if (starts) return true;
  if (!NUMBER.test(text)) return false;
  return languages.some((language) => wordsIn(text, language.writeVerbs));
}

/**
 * The read intent a typed question asks for, or null when its script is not
 * covered or no word matches. Order matches `intent.ts`.
 */
export function nativeIntentOf(text: string): LedgerIntent | null {
  if (!nativeVocabularyApplies(text)) return null;
  const languages = nativeLanguagesIn(text);
  if (languages.length === 0) return null;

  const has = (intent: NativeIntent) =>
    languages.some((language) => wordsIn(text, language.intents[intent]));

  if (has("compare")) return "compare";
  if (has("pending")) return "pending";
  if (has("profit")) return "profit";
  if (has("spent")) return "spent";
  if (has("received")) return "received";
  if (has("receivable")) return "receivable";
  if (has("payable")) return "payable";
  if (has("balances")) return "balances";
  return null;
}

/**
 * The period a typed question names, or null.
 *
 * Longest ranges are tested first, so "last month" cannot be read as "month".
 */
export function nativePeriodOf(text: string): PeriodKind | null {
  if (!nativeVocabularyApplies(text)) return null;
  const languages = nativeLanguagesIn(text);
  if (languages.length === 0) return null;

  const has = (period: NativePeriod) =>
    languages.some((language) => wordsIn(text, language.periods[period]));

  if (has("last_month")) return "last_month";
  if (has("last_week")) return "last_week";
  if (has("yesterday")) return "yesterday";
  if (has("today")) return "today";
  if (has("week")) return "week";
  if (has("year")) return "year";
  if (has("all")) return "all";
  if (has("month")) return "month";
  return null;
}
