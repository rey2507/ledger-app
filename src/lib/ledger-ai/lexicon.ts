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

/**
 * What a tier-1 language question asks for. `search` is a list request; its
 * vocabulary is read, but the answer sentences are not yet translated, so this
 * is not full language coverage.
 */
export type NativeIntent =
  | "received"
  | "spent"
  | "profit"
  | "receivable"
  | "payable"
  | "balances"
  | "pending"
  | "compare"
  | "search";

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
      search: ["খুঁজুন", "দেখান", "তালিকা"],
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
      search: ["શોધો", "બતાવો", "યાદી"],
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
      search: ["ಹುಡುಕಿ", "ತೋರಿಸಿ", "ಪಟ್ಟಿ"],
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
      search: ["കണ്ടെത്തുക", "കാണിക്കുക", "പട്ടിക"],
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
      search: ["शोधा", "दाखवा", "यादी"],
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
      search: ["ଖୋଜନ୍ତୁ", "ଦେଖାନ୍ତୁ", "ତାଲିକା"],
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
      search: ["ਖੋਜੋ", "ਦਿਖਾਓ", "ਸੂਚੀ"],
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
      search: ["தேடு", "காட்டு", "பட்டியல்"],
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
      search: ["వెతకండి", "చూపించండి", "జాబితా"],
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
      search: ["تلاش کریں", "دکھائیں", "فہرست"],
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

/**
 * Extra script vocabulary needed to read a native-script question without a
 * model: month names, large-amount words, and the markers that sit beside a
 * person's name. These are data, like the intent words above.
 */
export interface NativeExtras {
  months: readonly string[];
  amountUnits: {
    thousand: readonly string[];
    lakh: readonly string[];
    crore: readonly string[];
  };
  partyMarkers: {
    from: readonly string[];
    to: readonly string[];
    about: readonly string[];
  };
  partySuffixes: readonly string[];
}

export const NATIVE_EXTRAS: Record<string, NativeExtras> = {
  bn: {
    months: ["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"],
    amountUnits: { thousand: ["হাজার"], lakh: ["লক্ষ", "লাখ"], crore: ["কোটি"] },
    partyMarkers: { from: ["থেকে"], to: ["কে"], about: ["সম্পর্কে", "বিষয়ে"] },
    partySuffixes: ["এর", "ের", "কে"],
  },
  gu: {
    months: ["જાન્યુઆરી", "ફેબ્રુઆરી", "માર્ચ", "એપ્રિલ", "મે", "જૂન", "જુલાઈ", "ઓગસ્ટ", "સપ્ટેમ્બર", "ઓક્ટોબર", "નવેમ્બર", "ડિસેમ્બર"],
    amountUnits: { thousand: ["હજાર"], lakh: ["લાખ"], crore: ["કરોડ"] },
    partyMarkers: { from: ["થી"], to: ["ને"], about: ["વિશે"] },
    partySuffixes: ["નો", "ની", "ને"],
  },
  kn: {
    months: ["ಜನವರಿ", "ಫೆಬ್ರವರಿ", "ಮಾರ್ಚ್", "ಏಪ್ರಿಲ್", "ಮೇ", "ಜೂನ್", "ಜುಲೈ", "ಆಗಸ್ಟ್", "ಸೆಪ್ಟೆಂಬರ್", "ಅಕ್ಟೋಬರ್", "ನವೆಂಬರ್", "ಡಿಸೆಂಬರ್"],
    amountUnits: { thousand: ["ಸಾವಿರ"], lakh: ["ಲಕ್ಷ"], crore: ["ಕೋಟಿ"] },
    partyMarkers: { from: ["ಇಂದ"], to: ["ಗೆ"], about: ["ಬಗ್ಗೆ"] },
    partySuffixes: ["ಗೆ", "ಅವರ"],
  },
  ml: {
    months: ["ജനുവരി", "ഫെബ്രുവരി", "മാർച്ച്", "ഏപ്രിൽ", "മേയ്", "ജൂൺ", "ജൂലൈ", "ഓഗസ്റ്റ്", "സെപ്റ്റംബർ", "ഒക്ടോബർ", "നവംബർ", "ഡിസംബർ"],
    amountUnits: { thousand: ["ആയിരം"], lakh: ["ലക്ഷം"], crore: ["കോടി"] },
    partyMarkers: { from: ["നിന്ന്", "നിന്നും"], to: ["ന്", "യ്ക്ക്", "ക്ക്"], about: ["ക്കുറിച്ച്"] },
    partySuffixes: ["യുടെ", "ന്", "യ്ക്ക്", "ക്ക്"],
  },
  mr: {
    months: ["जानेवारी", "फेब्रुवारी", "मार्च", "एप्रिल", "मे", "जून", "जुलै", "ऑगस्ट", "सप्टेंबर", "ऑक्टोबर", "नोव्हेंबर", "डिसेंबर"],
    amountUnits: { thousand: ["हजार"], lakh: ["लाख"], crore: ["कोटी"] },
    partyMarkers: { from: ["कडून"], to: ["ला"], about: ["बद्दल"] },
    partySuffixes: ["चा", "ची", "चे", "ला"],
  },
  or: {
    months: ["ଜାନୁଆରୀ", "ଫେବୃଆରୀ", "ମାର୍ଚ୍ଚ", "ଏପ୍ରିଲ୍", "ମେ", "ଜୁନ୍", "ଜୁଲାଇ", "ଅଗଷ୍ଟ", "ସେପ୍ଟେମ୍ବର", "ଅକ୍ଟୋବର", "ନଭେମ୍ବର", "ଡିସେମ୍ବର"],
    amountUnits: { thousand: ["ହଜାର"], lakh: ["ଲକ୍ଷ"], crore: ["କୋଟି"] },
    partyMarkers: { from: ["ରୁ"], to: ["କୁ"], about: ["ବିଷୟରେ"] },
    partySuffixes: ["କୁ"],
  },
  pa: {
    months: ["ਜਨਵਰੀ", "ਫ਼ਰਵਰੀ", "ਮਾਰਚ", "ਅਪ੍ਰੈਲ", "ਮਈ", "ਜੂਨ", "ਜੁਲਾਈ", "ਅਗਸਤ", "ਸਤੰਬਰ", "ਅਕਤੂਬਰ", "ਨਵੰਬਰ", "ਦਸੰਬਰ"],
    amountUnits: { thousand: ["ਹਜ਼ਾਰ"], lakh: ["ਲੱਖ"], crore: ["ਕਰੋੜ"] },
    partyMarkers: { from: ["ਤੋਂ"], to: ["ਨੂੰ"], about: ["ਬਾਰੇ"] },
    partySuffixes: ["ਦਾ", "ਦੀ", "ਨੂੰ"],
  },
  ta: {
    months: ["ஜனவரி", "பிப்ரவரி", "மார்ச்", "ஏப்ரல்", "மே", "ஜூன்", "ஜூலை", "ஆகஸ்ட்", "செப்டம்பர்", "அக்டோபர்", "நவம்பர்", "டிசம்பர்"],
    amountUnits: { thousand: ["ஆயிரம்"], lakh: ["லட்சம்"], crore: ["கோடி"] },
    partyMarkers: { from: ["இருந்து", "இடமிருந்து"], to: ["க்கு"], about: ["பற்றி"] },
    partySuffixes: ["விடம்", "இடம்", "க்கு", "உடன்"],
  },
  te: {
    months: ["జనవరి", "ఫిబ్రవరి", "మార్చి", "ఏప్రిల్", "మే", "జూన్", "జులై", "ఆగస్టు", "సెప్టెంబర్", "అక్టోబర్", "నవంబర్", "డిసెంబర్"],
    amountUnits: { thousand: ["వెయ్యి", "వేలు"], lakh: ["లక్ష", "లక్షలు"], crore: ["కోటి", "కోట్లు"] },
    partyMarkers: { from: ["నుండి", "నుంచి"], to: ["కి", "కు"], about: ["గురించి"] },
    partySuffixes: ["నుండి", "కి", "కు"],
  },
  ur: {
    months: ["جنوری", "فروری", "مارچ", "اپریل", "مئی", "جون", "جولائی", "اگست", "ستمبر", "اکتوبر", "نومبر", "دسمبر"],
    amountUnits: { thousand: ["ہزار"], lakh: ["لاکھ"], crore: ["کروڑ"] },
    partyMarkers: { from: ["سے"], to: ["کو"], about: ["بارے"] },
    partySuffixes: ["کا", "کی", "کو"],
  },
};

const ENGLISH_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const DIGIT_GROUPS = [
  "০১২৩৪৫৬৭৮৯",
  "०१२३४५६७८९",
  "૦૧૨૩૪૫૬૭૮૯",
  "੦੧੨੩੪੫੬੭੮੯",
  "೦೧೨೩೪೫೬೭೮೯",
  "൦൧൨൩൪൫൬൭൮൯",
  "୦୧୨୩୪୫୬୭୮୯",
  "௦௧௨௩௪௫௬௭௮௯",
  "౦౧౨౩౪౫౬౭౮౯",
  "٠١٢٣٤٥٦٧٨٩",
  "۰۱۲۳۴۵۶۷۸۹",
];
const DIGIT_MAP = new Map<string, string>();
for (const group of DIGIT_GROUPS) {
  [...group].forEach((digit, index) => DIGIT_MAP.set(digit, String(index)));
}

/** Native digits become ASCII digits. Other characters stay unchanged. */
export function normalizeNativeDigits(text: string): string {
  let out = "";
  for (const char of text ?? "") out += DIGIT_MAP.get(char) ?? char;
  return out;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MONTH_ALIASES = Object.values(NATIVE_EXTRAS)
  .flatMap((extras) => extras.months.map((word, index) => ({ word, canonical: ENGLISH_MONTHS[index] })))
  .sort((a, b) => b.word.length - a.word.length);

const UNIT_ALIASES = Object.values(NATIVE_EXTRAS)
  .flatMap((extras) => [
    ...extras.amountUnits.thousand.map((word) => ({ word, canonical: "thousand" })),
    ...extras.amountUnits.lakh.map((word) => ({ word, canonical: "lakh" })),
    ...extras.amountUnits.crore.map((word) => ({ word, canonical: "crore" })),
  ])
  .sort((a, b) => b.word.length - a.word.length);

/**
 * Prepares native-script text for the shared amount and date readers.
 * Native digits become ASCII, native month names become English month names,
 * and native thousand/lakh/crore words become their English unit words.
 */
export function normalizeNativeText(text: string): string {
  let out = normalizeNativeDigits(text);
  for (const alias of MONTH_ALIASES) {
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{M}])${escapeRegExp(alias.word)}(?![\\p{L}\\p{M}])`, "giu"),
      alias.canonical,
    );
  }
  for (const alias of UNIT_ALIASES) {
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{M}])${escapeRegExp(alias.word)}(?![\\p{L}\\p{M}])`, "giu"),
      alias.canonical,
    );
  }
  return out;
}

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
 * True when the text asks to list entries in a tier-1 language.
 *
 * Only the search vocabulary is read here. The answer sentences are not yet
 * translated into these ten languages, so a match does not claim coverage.
 */
export function nativeRetrievalOf(text: string): boolean {
  if (!nativeVocabularyApplies(text)) return false;
  const languages = nativeLanguagesIn(text);
  if (languages.length === 0) return false;
  return languages.some((language) => wordsIn(text, language.intents.search));
}


/**
 * True when the text asks to change the books.
 *
 * The same rule as English applies: a write verb at the start, or a write verb
 * anywhere together with an amount. A write request is checked before any read
 * intent so "500 rupees expense, write it" is never answered as a spent total.
 */
export function isNativeWriteRequest(text: string): boolean {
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
  return intentFrom(nativeLanguagesIn(text), text);
}

/**
 * Mixed-language fallback: at least one native-script word is enough after the
 * English and Hindi rules have declined the question. Used only as a fallback,
 * so a Latin word can never steal an intent that already matched.
 */
export function nativeMixedIntentOf(text: string): LedgerIntent | null {
  return intentFrom(nativeLanguagesIn(text), text);
}

function intentFrom(languages: LanguageLexicon[], text: string): LedgerIntent | null {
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
  return periodFrom(nativeLanguagesIn(text), text);
}

/** Mixed-language period fallback, used only after the English rules said no. */
export function nativeMixedPeriodOf(text: string): PeriodKind | null {
  return periodFrom(nativeLanguagesIn(text), text);
}

function periodFrom(languages: LanguageLexicon[], text: string): PeriodKind | null {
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

const COMMON_STOP_WORDS = new Set([
  "show", "list", "find", "get", "payments", "payment", "entries", "entry",
  "transactions", "transaction", "money", "cash", "bank", "balance", "total",
  "today", "yesterday", "week", "month", "year", "all", "who", "what", "how",
  "much", "many", "which", "from", "to", "of", "for", "my", "me", "our",
]);

function nativeStopWords(): Set<string> {
  const words = new Set(COMMON_STOP_WORDS);
  for (const language of NATIVE_LANGUAGES) {
    for (const list of [...Object.values(language.intents), ...Object.values(language.periods), language.writeVerbs]) {
      for (const phrase of list ?? []) {
        for (const word of phrase.toLowerCase().split(/\s+/)) if (word) words.add(word);
      }
    }
  }
  return words;
}

const STOP_WORDS = nativeStopWords();

function nameToken(token: string): string | null {
  const cleaned = token.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");
  if (!cleaned || !/\p{L}/u.test(cleaned) || /\p{Nd}/u.test(cleaned)) return null;
  if (STOP_WORDS.has(cleaned.toLowerCase())) return null;
  if (cleaned.length > 40) return null;
  return cleaned;
}

/**
 * A person's name beside a native postposition or possessive suffix, with the
 * side the marker implies. Returns null when no marker or no plausible name is
 * present. It never guesses between two names.
 */
export function extractNativeParty(question: string): { text: string; side: "either" | "supplier" } | null {
  const raw = (question ?? "").split(/\s+/).filter(Boolean);
  const tokens = raw.map((token) => token.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ""));
  const markers: { token: string; direction: "from" | "to" | "about" }[] = [];
  const suffixes: string[] = [];
  for (const extras of Object.values(NATIVE_EXTRAS)) {
    for (const word of extras.partyMarkers.from) markers.push({ token: word, direction: "from" });
    for (const word of extras.partyMarkers.to) markers.push({ token: word, direction: "to" });
    for (const word of extras.partyMarkers.about) markers.push({ token: word, direction: "about" });
    suffixes.push(...extras.partySuffixes);
  }
  markers.sort((a, b) => b.token.length - a.token.length);
  suffixes.sort((a, b) => b.length - a.length);

  const collect = (start: number, step: 1 | -1): string[] => {
    const found: string[] = [];
    for (let index = start; index >= 0 && index < tokens.length && found.length < 4; index += step) {
      const name = nameToken(tokens[index] ?? "");
      if (!name) break;
      if (markers.some((marker) => marker.token === name)) break;
      found.push(name);
    }
    return step === -1 ? found.reverse() : found;
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    const marker = markers.find((entry) => entry.token === token);
    if (marker) {
      const before = collect(index - 1, -1);
      const after = collect(index + 1, 1);
      const picked = before.length > 0 ? before : after;
      if (picked.length > 0) {
        return { text: picked.join(" "), side: marker.direction === "to" ? "supplier" : "either" };
      }
      continue;
    }
    if (STOP_WORDS.has(token.toLowerCase())) continue;
    for (const suffix of suffixes) {
      if (token.length > suffix.length + 1 && token.endsWith(suffix)) {
        const base = token.slice(0, -suffix.length);
        const name = nameToken(base);
        if (name) return { text: name, side: suffix === "க்கு" || suffix === "ને" || suffix === "ਨੂੰ" ? "supplier" : "either" };
      }
    }
  }
  return null;
}

/** True when a native write verb is present, also in mixed-language text. */
export function isNativeMixedWriteRequest(text: string): boolean {
  const languages = nativeLanguagesIn(text);
  if (languages.length === 0) return false;
  const starts = languages.some((language) => language.writeVerbs.some((verb) => text.startsWith(verb)));
  if (starts) return true;
  if (!NUMBER.test(normalizeNativeDigits(text))) return false;
  return languages.some((language) => wordsIn(text, language.writeVerbs));
}
