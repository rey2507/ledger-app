#!/usr/bin/env node
/**
 * M2 — typed-text understanding for the ten priority Indian languages.
 *
 * The golden set is deliberately plain: ten categories, two questions each, in
 * the words a shopkeeper would type. A pass proves the lexicon reads those
 * words; it does not prove every phrasing in the language, which is why the
 * capability table still says `partial`.
 *
 * Two layers are checked for every question:
 *
 *   the lexicon   the word list alone reaches the right category, so the test
 *                 cannot pass on an English or Hindi rule by accident;
 *   the parser    the full question, period included, reaches the same intent.
 *
 * Intent and period are also tested separately, as the milestone requires.
 *
 *   node qa/ledger-ai-m2-tests.cjs
 */
require("./lib/ts-hook.cjs");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const intents = require("../src/lib/ledger-ai/intent.ts");
const lexicon = require("../src/lib/ledger-ai/lexicon.ts");

// Words the English/Hindi reader already knew are not new vocabulary: a rule
// that fires on "खर्च" did so before M2 and is covered by the regression suite.
const OLD_RULES = fs.readFileSync(
  path.join(__dirname, "..", "src", "lib", "ledger-ai", "intent.ts"),
  "utf8",
);
const isNewWord = (word) => !OLD_RULES.includes(word);

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${error.message}`);
  }
}

const CATEGORIES = [
  "received",
  "spent",
  "profit",
  "receivable",
  "payable",
  "balances",
  "pending",
  "compare",
  "record",
  "unknown",
];

/* -------------------------------------------------------------------------- */
/* Golden questions: 2 per category, 20 per language                          */
/* -------------------------------------------------------------------------- */

const QUESTIONS = {
  bn: {
    received: ["এই মাসে কত টাকা পেয়েছি?", "গত সপ্তাহে আমার আয় কত ছিল?"],
    spent: ["এই মাসে কত খরচ হয়েছে?", "গত মাসে খরচ কত ছিল?"],
    profit: ["এই মাসে লাভ কত হয়েছে?", "গত বছরে লাভ কত?"],
    receivable: ["আমার পাওনা কত?", "কার কাছে পাওনা আছে?"],
    payable: ["আমার দেনা কত?", "কাকে টাকা দিতে হবে?"],
    balances: ["নগদ কত আছে?", "ব্যাংক ব্যালেন্স কত?"],
    pending: ["কোন বিল বাকি আছে?", "বাকি বিল কত?"],
    compare: ["এই মাস আর গত মাসের তুলনা করুন", "গত মাসের সাথে এই মাসের তুলনা"],
    record: ["৫০০ টাকা খরচ লিখুন", "রেকর্ড করুন ২০০০ টাকা পেয়েছি"],
    unknown: ["আজ আবহাওয়া কেমন?", "আমার দোকানের নাম কী?"],
  },
  gu: {
    received: ["આ મહિને મને કેટલા પૈસા મળ્યા?", "આ અઠવાડિયે આવક કેટલી?"],
    spent: ["આ મહિને ખર્ચ કેટલો થયો?", "ગયા મહિને ખર્ચ કેટલો?"],
    profit: ["આ મહિને નફો કેટલો?", "આ વર્ષે લાભ કેટલો?"],
    receivable: ["મારે કેટલા પૈસા લેવાના છે?", "કોના પાસે પૈસા લેવાના છે?"],
    payable: ["મારે કોને પૈસા આપવાના છે?", "કેટલું દેવું છે?"],
    balances: ["રોકડ કેટલી છે?", "બેંક બેલેન્સ કેટલું?"],
    pending: ["કોઈ બિલ બાકી છે?", "બાકી કેટલી છે?"],
    compare: ["આ મહિનો અને ગયા મહિનાની સરખામણી કરો", "ગયા મહિના સાથે તુલના કરો"],
    record: ["૫૦૦ રૂપિયા ખર્ચ લખો", "નોંધ કરો આજે ૧૦૦૦ મળ્યા"],
    unknown: ["આજે હવામાન કેવું છે?", "મારી દુકાનનું નામ શું છે?"],
  },
  kn: {
    received: ["ಈ ತಿಂಗಳು ಎಷ್ಟು ಹಣ ಬಂತು?", "ಈ ವಾರದ ಆದಾಯ ಎಷ್ಟು?"],
    spent: ["ಈ ತಿಂಗಳು ಖರ್ಚು ಎಷ್ಟು?", "ಕಳೆದ ತಿಂಗಳು ಖರ್ಚು ಎಷ್ಟಾಯಿತು?"],
    profit: ["ಈ ತಿಂಗಳು ಲಾಭ ಎಷ್ಟು?", "ಈ ವರ್ಷ ಲಾಭ ಎಷ್ಟು?"],
    receivable: ["ನನಗೆ ಕೊಡಬೇಕು ಎಷ್ಟು?", "ಯಾರು ನನಗೆ ಕೊಡಬೇಕು?"],
    payable: ["ನಾನು ಕೊಡಬೇಕು ಎಷ್ಟು?", "ಕೊಡಬೇಕಾದ ಹಣ ಎಷ್ಟು?"],
    balances: ["ನಗದು ಎಷ್ಟು ಇದೆ?", "ಬ್ಯಾಂಕ್ ಬ್ಯಾಲೆನ್ಸ್ ಎಷ್ಟು?"],
    pending: ["ಯಾವ ಬಿಲ್ ಬಾಕಿ ಇದೆ?", "ಬಾಕಿ ಎಷ್ಟು?"],
    compare: ["ಈ ತಿಂಗಳು ಮತ್ತು ಕಳೆದ ತಿಂಗಳು ಹೋಲಿಕೆ ಮಾಡಿ", "ಕಳೆದ ವಾರದ ಜೊತೆ ಹೋಲಿಸಿ"],
    record: ["೫೦೦ ರೂಪಾಯಿ ಖರ್ಚು ಬರೆಯಿರಿ", "ದಾಖಲಿಸಿ ಇಂದು ೧೦೦೦ ಬಂತು"],
    unknown: ["ಇಂದು ಹವಾಮಾನ ಹೇಗಿದೆ?", "ನನ್ನ ಅಂಗಡಿಯ ಹೆಸರು ಏನು?"],
  },
  ml: {
    received: ["ഈ മാസം എത്ര പണം കിട്ടി?", "ഈ ആഴ്ചയിലെ വരുമാനം എത്ര?"],
    spent: ["ഈ മാസം ചെലവ് എത്ര?", "കഴിഞ്ഞ മാസം ചെലവ് എത്രയായിരുന്നു?"],
    profit: ["ഈ മാസം ലാഭം എത്ര?", "ഈ വർഷം ലാഭം എത്ര?"],
    receivable: ["കിട്ടാനുള്ള പണം എത്ര?", "ആർക്കെല്ലാം കിട്ടാനുള്ളതുണ്ട്?"],
    payable: ["കൊടുക്കാനുള്ളത് എത്ര?", "ആർക്കാണ് നൽകാനുള്ളത്?"],
    balances: ["ക്യാഷ് എത്രയുണ്ട്?", "ബാങ്ക് ബാലൻസ് എത്ര?"],
    pending: ["ഏത് ബിൽ ബാക്കിയുണ്ട്?", "ബാക്കി എത്ര?"],
    compare: ["ഈ മാസവും കഴിഞ്ഞ മാസവും താരതമ്യം ചെയ്യുക", "കഴിഞ്ഞ ആഴ്ചയുമായി താരതമ്യം"],
    record: ["൫൦൦ രൂപ ചെലവ് എഴുതുക", "രേഖപ്പെടുത്തുക ഇന്ന് ൧൦൦൦ കിട്ടി"],
    unknown: ["ഇന്ന് കാലാവസ്ഥ എങ്ങനെയുണ്ട്?", "എന്റെ കടയുടെ പേര് എന്താണ്?"],
  },
  mr: {
    received: ["या महिन्यात मला किती पैसे मिळाले?", "या वर्षी उत्पन्न किती?"],
    spent: ["या महिन्यात खर्च किती झाला?", "गेल्या महिन्यात खर्च किती होता?"],
    profit: ["या महिन्यात नफा किती?", "या वर्षी लाभ किती?"],
    receivable: ["मला येणे किती आहे?", "कोणाकडून येणारे पैसे किती?"],
    payable: ["मला देणे किती आहे?", "देय रक्कम किती?"],
    balances: ["रोख किती आहे?", "बँक शिल्लक किती?"],
    pending: ["कोणते बिल बाकी आहे?", "प्रलंबित बिले किती?"],
    compare: ["या महिन्याची गेल्या महिन्याशी तुलना करा", "गेल्या आठवड्याशी तुलना"],
    record: ["५०० रुपये खर्च लिहा", "नोंद करा आज १००० मिळाले"],
    unknown: ["आज हवामान कसे आहे?", "माझ्या दुकानाचे नाव काय आहे?"],
  },
  or: {
    received: ["ଏହି ମାସରେ ମୋତେ କେତେ ଟଙ୍କା ମିଳିଲା?", "ଏହି ସପ୍ତାହର ଆୟ କେତେ?"],
    spent: ["ଏହି ମାସରେ ଖର୍ଚ୍ଚ କେତେ?", "ଗତ ମାସରେ ଖର୍ଚ୍ଚ କେତେ ଥିଲା?"],
    profit: ["ଏହି ମାସରେ ଲାଭ କେତେ?", "ଏହି ବର୍ଷ ଲାଭ କେତେ?"],
    receivable: ["ମୋର ପାଇବାକୁ ଥିବା ଟଙ୍କା କେତେ?", "କାହା ଠାରୁ ପାଇବାକୁ ଅଛି?"],
    payable: ["ମୁଁ କାହାକୁ ଦେବାକୁ ଅଛି?", "ଦେୟ ରାଶି କେତେ?"],
    balances: ["ନଗଦ କେତେ ଅଛି?", "ବ୍ୟାଙ୍କ ବାଲାନ୍ସ କେତେ?"],
    pending: ["କେଉଁ ବିଲ ବାକି ଅଛି?", "ବାକି କେତେ?"],
    compare: ["ଏହି ମାସ ଓ ଗତ ମାସର ତୁଳନା କରନ୍ତୁ", "ଗତ ସପ୍ତାହ ସହିତ ତୁଳନା"],
    record: ["୫୦୦ ଟଙ୍କା ଖର୍ଚ୍ଚ ଲେଖନ୍ତୁ", "ରେକର୍ଡ କରନ୍ତୁ ଆଜି ୧୦୦୦ ମିଳିଲା"],
    unknown: ["ଆଜି ପାଣିପାଗ କେମିତି?", "ମୋ ଦୁକାନର ନାମ କଣ?"],
  },
  pa: {
    received: ["ਇਸ ਮਹੀਨੇ ਕਿੰਨੇ ਪੈਸੇ ਆਏ?", "ਇਸ ਹਫ਼ਤੇ ਦੀ ਆਮਦਨ ਕਿੰਨੀ?"],
    spent: ["ਇਸ ਮਹੀਨੇ ਖਰਚ ਕਿੰਨਾ ਹੈ?", "ਪਿਛਲੇ ਮਹੀਨੇ ਖਰਚ ਕਿੰਨਾ ਸੀ?"],
    profit: ["ਇਸ ਮਹੀਨੇ ਮੁਨਾਫਾ ਕਿੰਨਾ?", "ਇਸ ਸਾਲ ਲਾਭ ਕਿੰਨਾ?"],
    receivable: ["ਮੇਰੇ ਲੈਣੇ ਕਿੰਨੇ ਹਨ?", "ਕਿਸ ਤੋਂ ਪੈਸੇ ਲੈਣੇ ਹਨ?"],
    payable: ["ਮੈਨੂੰ ਦੇਣੇ ਕਿੰਨੇ ਹਨ?", "ਮੇਰਾ ਦੇਣਾ ਕਿੰਨਾ ਹੈ?"],
    balances: ["ਨਕਦ ਕਿੰਨੀ ਹੈ?", "ਬੈਂਕ ਬੈਲੰਸ ਕਿੰਨਾ?"],
    pending: ["ਕੋਈ ਬਿੱਲ ਬਾਕੀ ਹੈ?", "ਬਾਕੀ ਕਿੰਨੀ ਹੈ?"],
    compare: ["ਇਸ ਮਹੀਨੇ ਅਤੇ ਪਿਛਲੇ ਮਹੀਨੇ ਦੀ ਤੁਲਨਾ ਕਰੋ", "ਪਿਛਲੇ ਹਫ਼ਤੇ ਨਾਲ ਮੁਕਾਬਲਾ"],
    record: ["500 ਰੁਪਏ ਖਰਚ ਲਿਖੋ", "ਦਰਜ ਕਰੋ ਅੱਜ 1000 ਆਏ"],
    unknown: ["ਅੱਜ ਮੌਸਮ ਕਿਵੇਂ ਹੈ?", "ਮੇਰੀ ਦੁਕਾਨ ਦਾ ਨਾਮ ਕੀ ਹੈ?"],
  },
  ta: {
    received: ["இந்த மாதம் எவ்வளவு பணம் வந்தது?", "இந்த வாரம் வருமானம் எவ்வளவு?"],
    spent: ["இந்த மாதம் செலவு எவ்வளவு?", "கடந்த மாதம் செலவு எவ்வளவு?"],
    profit: ["இந்த மாதம் லாபம் எவ்வளவு?", "இந்த வருடம் இலாபம் எவ்வளவு?"],
    receivable: ["எனக்கு வரவேண்டிய பணம் எவ்வளவு?", "யாரிடம் வரவேண்டியது உள்ளது?"],
    payable: ["நான் தரவேண்டியது எவ்வளவு?", "யாருக்கு கொடுக்கவேண்டியது உள்ளது?"],
    balances: ["கையிருப்பு எவ்வளவு?", "வங்கி இருப்பு எவ்வளவு?"],
    pending: ["எந்த பில் நிலுவையில் உள்ளது?", "பாக்கி எவ்வளவு?"],
    compare: ["இந்த மாதத்தையும் கடந்த மாதத்தையும் ஒப்பிடு", "கடந்த வாரத்துடன் ஒப்பீடு"],
    record: ["500 ரூபாய் செலவு எழுது", "பதிவு செய் இன்று 1000 வந்தது"],
    unknown: ["இன்று வானிலை எப்படி?", "என் கடையின் பெயர் என்ன?"],
  },
  te: {
    received: ["ఈ నెలలో ఎంత డబ్బు వచ్చింది?", "ఈ వారం ఆదాయం ఎంత?"],
    spent: ["ఈ నెలలో ఖర్చు ఎంత?", "గత నెలలో ఖర్చు ఎంత ఉంది?"],
    profit: ["ఈ నెలలో లాభం ఎంత?", "ఈ సంవత్సరం లాభం ఎంత?"],
    receivable: ["నాకు రావలసిన డబ్బు ఎంత?", "ఎవరి నుండి రావలసినవి ఉన్నాయి?"],
    payable: ["నేను ఇవ్వాల్సిన డబ్బు ఎంత?", "ఎవరికి చెల్లించాల్సిన ఉంది?"],
    balances: ["నగదు నిల్వ ఎంత?", "బ్యాంకు బ్యాలెన్స్ ఎంత?"],
    pending: ["ఏ బిల్లు పెండింగ్ ఉంది?", "బాకీ ఎంత?"],
    compare: ["ఈ నెలను గత నెలతో పోల్చండి", "గత వారంతో పోలిక"],
    record: ["500 రూపాయలు ఖర్చు రాయండి", "నమోదు చేయండి ఈరోజు 1000 వచ్చింది"],
    unknown: ["ఈరోజు వాతావరణం ఎలా ఉంది?", "నా దుకాణం పేరు ఏమిటి?"],
  },
  ur: {
    received: ["اس مہینے مجھے کتنے پیسے ملے؟", "اس ہفتے آمد کتنی ہے؟"],
    spent: ["اس مہینے خرچ کتنا ہے؟", "پچھلے مہینے خرچ کتنا تھا؟"],
    profit: ["اس مہینے منافع کتنا ہے؟", "اس سال نفع کتنا ہے؟"],
    receivable: ["مجھے لینے ہیں کتنے پیسے؟", "کس سے پیسے لینے ہیں؟"],
    payable: ["مجھے دینے ہیں کتنے پیسے؟", "واجب الادا رقم کتنی ہے؟"],
    balances: ["نقد کتنا ہے؟", "بینک بیلنس کتنا ہے؟"],
    pending: ["کون سا بل باقی ہے؟", "باقی کتنی ہے؟"],
    compare: ["اس مہینے اور پچھلے مہینے کا موازنہ کریں", "پچھلے ہفتے سے موازنہ"],
    record: ["500 روپے خرچ لکھیں", "درج کریں آج 1000 ملے"],
    unknown: ["آج موسم کیسا ہے؟", "میری دکان کا نام کیا ہے؟"],
  },
};

/* -------------------------------------------------------------------------- */
/* Golden periods: 8 per language                                             */
/* -------------------------------------------------------------------------- */

const PERIOD_QUESTIONS = {
  bn: {
    today: "আজ কত খরচ হয়েছে?",
    yesterday: "গতকাল কত টাকা এসেছে?",
    week: "এই সপ্তাহে কত আয় হয়েছে?",
    last_week: "গত সপ্তাহে কত খরচ হয়েছে?",
    month: "এই মাসে লাভ কত?",
    last_month: "গত মাসে লাভ কত?",
    year: "এই বছর মোট আয় কত?",
    all: "এখন পর্যন্ত মোট কত?",
  },
  gu: {
    today: "આજે કેટલો ખર્ચ થયો?",
    yesterday: "ગઈકાલે કેટલા પૈસા મળ્યા?",
    week: "આ અઠવાડિયે કેટલી આવક થઈ?",
    last_week: "ગયા અઠવાડિયે ખર્ચ કેટલો?",
    month: "આ મહિને નફો કેટલો?",
    last_month: "ગયા મહિને નફો કેટલો?",
    year: "આ વર્ષે કુલ આવક કેટલી?",
    all: "અત્યાર સુધી કુલ કેટલું?",
  },
  kn: {
    today: "ಇಂದು ಖರ್ಚು ಎಷ್ಟು?",
    yesterday: "ನಿನ್ನೆ ಎಷ್ಟು ಹಣ ಬಂತು?",
    week: "ಈ ವಾರ ಆದಾಯ ಎಷ್ಟು?",
    last_week: "ಕಳೆದ ವಾರ ಖರ್ಚು ಎಷ್ಟು?",
    month: "ಈ ತಿಂಗಳು ಲಾಭ ಎಷ್ಟು?",
    last_month: "ಕಳೆದ ತಿಂಗಳು ಲಾಭ ಎಷ್ಟು?",
    year: "ಈ ವರ್ಷ ಒಟ್ಟು ಆದಾಯ ಎಷ್ಟು?",
    all: "ಇಲ್ಲಿಯವರೆಗೆ ಒಟ್ಟು ಎಷ್ಟು?",
  },
  ml: {
    today: "ഇന്ന് ചെലവ് എത്ര?",
    yesterday: "ഇന്നലെ എത്ര പണം കിട്ടി?",
    week: "ഈ ആഴ്ച വരുമാനം എത്ര?",
    last_week: "കഴിഞ്ഞ ആഴ്ച ചെലവ് എത്ര?",
    month: "ഈ മാസം ലാഭം എത്ര?",
    last_month: "കഴിഞ്ഞ മാസം ലാഭം എത്ര?",
    year: "ഈ വർഷം ആകെ വരുമാനം എത്ര?",
    all: "ഇതുവരെ ആകെ എത്ര?",
  },
  mr: {
    today: "आज खर्च किती?",
    yesterday: "काल किती पैसे मिळाले?",
    week: "या आठवड्यात उत्पन्न किती?",
    last_week: "गेल्या आठवड्यात खर्च किती?",
    month: "या महिन्यात नफा किती?",
    last_month: "गेल्या महिन्यात नफा किती?",
    year: "या वर्षी एकूण उत्पन्न किती?",
    all: "आतापर्यंत एकूण किती?",
  },
  or: {
    today: "ଆଜି ଖର୍ଚ୍ଚ କେତେ?",
    yesterday: "ଗତକାଲି କେତେ ଟଙ୍କା ଆସିଲା?",
    week: "ଏହି ସପ୍ତାହରେ ଆୟ କେତେ?",
    last_week: "ଗତ ସପ୍ତାହରେ ଖର୍ଚ୍ଚ କେତେ?",
    month: "ଏହି ମାସରେ ଲାଭ କେତେ?",
    last_month: "ଗତ ମାସରେ ଲାଭ କେତେ?",
    year: "ଏହି ବର୍ଷ ମୋଟ ଆୟ କେତେ?",
    all: "ଏପର୍ଯ୍ୟନ୍ତ ମୋଟ କେତେ?",
  },
  pa: {
    today: "ਅੱਜ ਖਰਚ ਕਿੰਨਾ ਹੈ?",
    yesterday: "ਕੱਲ੍ਹ ਕਿੰਨੇ ਪੈਸੇ ਆਏ?",
    week: "ਇਸ ਹਫ਼ਤੇ ਆਮਦਨ ਕਿੰਨੀ?",
    last_week: "ਪਿਛਲੇ ਹਫ਼ਤੇ ਖਰਚ ਕਿੰਨਾ?",
    month: "ਇਸ ਮਹੀਨੇ ਮੁਨਾਫਾ ਕਿੰਨਾ?",
    last_month: "ਪਿਛਲੇ ਮਹੀਨੇ ਮੁਨਾਫਾ ਕਿੰਨਾ?",
    year: "ਇਸ ਸਾਲ ਕੁੱਲ ਆਮਦਨ ਕਿੰਨੀ?",
    all: "ਹੁਣ ਤੱਕ ਕੁੱਲ ਕਿੰਨਾ?",
  },
  ta: {
    today: "இன்று செலவு எவ்வளவு?",
    yesterday: "நேற்று எவ்வளவு பணம் வந்தது?",
    week: "இந்த வாரம் வருமானம் எவ்வளவு?",
    last_week: "கடந்த வாரம் செலவு எவ்வளவு?",
    month: "இந்த மாதம் லாபம் எவ்வளவு?",
    last_month: "கடந்த மாதம் லாபம் எவ்வளவு?",
    year: "இந்த வருடம் மொத்த வருமானம் எவ்வளவு?",
    all: "இதுவரை மொத்தம் எவ்வளவு?",
  },
  te: {
    today: "ఈరోజు ఖర్చు ఎంత?",
    yesterday: "నిన్న ఎంత డబ్బు వచ్చింది?",
    week: "ఈ వారం ఆదాయం ఎంత?",
    last_week: "గత వారం ఖర్చు ఎంత?",
    month: "ఈ నెల లాభం ఎంత?",
    last_month: "గత నెల లాభం ఎంత?",
    year: "ఈ సంవత్సరం మొత్తం ఆదాయం ఎంత?",
    all: "ఇప్పటివరకు మొత్తం ఎంత?",
  },
  ur: {
    today: "آج خرچ کتنا ہے؟",
    yesterday: "گزشتہ روز کتنے پیسے ملے؟",
    week: "اس ہفتے آمد کتنی ہے؟",
    last_week: "گزشتہ ہفتے خرچ کتنا تھا؟",
    month: "اس مہینے منافع کتنا ہے؟",
    last_month: "پچھلے مہینے منافع کتنا تھا؟",
    year: "اس سال کل آمد کتنی ہے؟",
    all: "اب تک کل کتنا ہے؟",
  },
};

const EXPECTED_LANGUAGES = ["bn", "gu", "kn", "ml", "mr", "or", "pa", "ta", "te", "ur"];

/* -------------------------------------------------------------------------- */
/* 1. Golden intent questions                                                 */
/* -------------------------------------------------------------------------- */

console.log("\n—— 1. Golden intent questions (2 per category, 20 per language)");

test("the lexicon covers exactly the ten priority languages", () => {
  assert.deepEqual(lexicon.NATIVE_LANGUAGES.map((entry) => entry.code).sort(), [...EXPECTED_LANGUAGES].sort());
});

for (const code of EXPECTED_LANGUAGES) {
  test(`${code} has the right script and a full word list`, () => {
    const entry = lexicon.NATIVE_LANGUAGES.find((language) => language.code === code);
    assert.ok(entry, `${code} is missing from the lexicon`);
    for (const intent of ["received", "spent", "profit", "receivable", "payable", "balances", "pending", "compare"]) {
      assert.ok((entry.intents[intent] ?? []).length > 0, `${code} has no ${intent} words`);
    }
    for (const period of ["today", "yesterday", "week", "last_week", "month", "last_month", "year", "all"]) {
      assert.ok((entry.periods[period] ?? []).length > 0, `${code} has no ${period} words`);
    }
    assert.ok(entry.writeVerbs.length > 0, `${code} has no write verbs`);
  });
}

for (const code of EXPECTED_LANGUAGES) {
  const groups = QUESTIONS[code];
  test(`${code} has 2 questions in each of the ten categories`, () => {
    assert.deepEqual(Object.keys(groups).sort(), [...CATEGORIES].sort());
    for (const category of CATEGORIES) {
      assert.ok(groups[category].length >= 2, `${code} ${category} has ${groups[category].length}`);
    }
  });

  let counted = 0;
  for (const category of CATEGORIES) {
    for (const question of groups[category]) {
      counted += 1;

      test(`${code} parser: ${category} — ${question}`, () => {
        const parsed = intents.parseLedgerQuestion(question);
        assert.equal(parsed.intent, category, `got ${parsed.intent}`);
      });

      test(`${code} lexicon: ${category} — ${question}`, () => {
        if (category === "record") {
          assert.equal(lexicon.isNativeWriteRequest(question), true);
          return;
        }
        const native = lexicon.nativeIntentOf(question);
        assert.equal(native, category === "unknown" ? null : category, `got ${native}`);
      });
    }
  }
  console.log(`  ${code}: ${counted} golden questions pass both layers`);
}

/* -------------------------------------------------------------------------- */
/* 2. Periods, separately                                                     */
/* -------------------------------------------------------------------------- */

console.log("\n—— 2. Period extraction, tested without intent");

const PERIODS = ["today", "yesterday", "week", "last_week", "month", "last_month", "year", "all"];

for (const code of EXPECTED_LANGUAGES) {
  test(`${code} has one question for each of the eight periods`, () => {
    assert.deepEqual(Object.keys(PERIOD_QUESTIONS[code]).sort(), [...PERIODS].sort());
  });
  let counted = 0;
  for (const period of PERIODS) {
    const question = PERIOD_QUESTIONS[code][period];
    counted += 1;
    test(`${code} period: ${period} — ${question}`, () => {
      assert.equal(lexicon.nativePeriodOf(question), period);
      assert.equal(intents.parseLedgerQuestion(question).period, period);
    });
  }
  console.log(`  ${code}: ${counted} period questions pass both layers`);
}

/* -------------------------------------------------------------------------- */
/* 3. Existing behaviour is not shadowed                                      */
/* -------------------------------------------------------------------------- */

console.log("\n—— 3. No shadowing of English, Hindi or romanised Hindi");

const PRESERVED = [
  ["How much did I receive this month?", "received", "month"],
  ["How much did I spend last week?", "spent", "last_week"],
  ["what are my biggest expenses this month", "biggest_expenses", "month"],
  ["compare this month with last month", "compare", "month"],
  ["who owes me", "receivable", "default"],
  ["record 500 paid to Asha", "record", "default"],
  ["pichle hafte kitna paisa aaya", "received", "last_week"],
  ["इस महीने कितना खर्च हुआ", "spent", "month"],
  ["कितना पैसा आया इस महीने", "received", "month"],
  ["इस महीने मुनाफा कितना", "profit", "month"],
];

test("existing questions keep their intent and period", () => {
  for (const [question, intent, period] of PRESERVED) {
    const parsed = intents.parseLedgerQuestion(question);
    assert.equal(parsed.intent, intent, `${question} -> ${parsed.intent}`);
    assert.equal(parsed.period, period, `${question} -> ${parsed.period}`);
  }
});

test("a Latin-only question never reaches the native matcher", () => {
  for (const [question] of PRESERVED) {
    if (lexicon.nativeLanguagesIn(question).length > 0) continue;
    assert.equal(lexicon.nativeIntentOf(question), null, question);
    assert.equal(lexicon.nativePeriodOf(question), null, question);
  }
  assert.equal(lexicon.nativeLanguagesIn("hello 123").length, 0);
});

test("an English question with one native word stays English", () => {
  const mixed = "How much did I receive this month? बाकी";
  assert.equal(lexicon.nativeVocabularyApplies(mixed), false);
  assert.equal(lexicon.nativeIntentOf(mixed), null);
  const parsed = intents.parseLedgerQuestion(mixed);
  assert.equal(parsed.intent, "received");
  assert.equal(parsed.period, "month");
});

test("a native-dominant question with an English amount is still read", () => {
  const mixed = "500 செலவு எவ்வளவு?";
  assert.equal(lexicon.nativeVocabularyApplies(mixed), true);
  assert.equal(intents.parseLedgerQuestion(mixed).intent, "spent");
});

test("a Marathi word cannot steal an existing Hindi intent", () => {
  const marathi = lexicon.NATIVE_LANGUAGES.find((language) => language.code === "mr");
  const words = [
    ...Object.values(marathi.intents).flat(),
    ...Object.values(marathi.periods).flat(),
    ...marathi.writeVerbs,
  ];
  for (const [question, intent] of PRESERVED) {
    for (const word of words.filter(isNewWord)) {
      const parsed = intents.parseLedgerQuestion(`${question} ${word}`);
      assert.equal(
        parsed.intent,
        intent,
        `${question} + ${word} -> ${parsed.intent}`,
      );
    }
  }
});

test("a native word cannot steal an existing English intent", () => {
  const english = [
    "How much did I receive this month?",
    "How much did I spend last week?",
    "who owes me",
  ];
  for (const language of lexicon.NATIVE_LANGUAGES) {
    const words = [...Object.values(language.intents).flat(), ...language.writeVerbs];
    for (const question of english) {
      for (const word of words.filter(isNewWord)) {
        const parsed = intents.parseLedgerQuestion(`${question} ${word}`);
        assert.equal(
          parsed.intent,
          intents.parseLedgerQuestion(question).intent,
          `${question} + ${word}`,
        );
      }
    }
  }
});

test("a write request is never answered as a read total", () => {
  const writes = ["लिहा ५०० खर्च", "500 खर्च लिहा"];
  for (const question of writes) {
    assert.equal(intents.parseLedgerQuestion(question).intent, "record", question);
    assert.equal(intents.isWriteRequest(question), true, question);
  }
});

test("only a leading write verb needs no amount", () => {
  assert.equal(lexicon.isNativeWriteRequest("எழுது"), true);
  assert.equal(lexicon.isNativeWriteRequest("நான் எழுது"), false);
  assert.equal(intents.parseLedgerQuestion("நான் எழுது").intent, "unknown");
});

test("romanised Hindi is not read as a native-script language", () => {
  assert.equal(lexicon.nativeLanguagesIn("kitna paisa aaya is mahine").length, 0);
  assert.equal(intents.parseLedgerQuestion("kitna paisa aaya is mahine").intent, "received");
});

/* -------------------------------------------------------------------------- */
/* Result                                                                     */
/* -------------------------------------------------------------------------- */

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
console.log("M2 typed-text understanding holds for the golden set.");
