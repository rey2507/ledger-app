/**
 * Fixed Ledger AI answer text in the ten priority Indian languages.
 *
 * The model may explain facts, but a fixed answer must still be readable in the
 * selected language when the model is absent, over budget, slow or refused.
 * This module holds those fixed sentences, and nothing else: no query, no
 * database read and no amount calculation. Every amount comes from the caller.
 *
 * The wording is deliberately short. It restates the computed facts in plain
 * language and does not claim more than the facts. Native-speaker review is not
 * part of the automated golden set, so the capability table keeps every
 * language at `partial`.
 */

export type LedgerLanguage =
  | "en"
  | "hi"
  | "bn"
  | "gu"
  | "kn"
  | "ml"
  | "mr"
  | "or"
  | "pa"
  | "ta"
  | "te"
  | "ur";

export const LEDGER_LANGUAGES: readonly LedgerLanguage[] = [
  "en",
  "hi",
  "bn",
  "gu",
  "kn",
  "ml",
  "mr",
  "or",
  "pa",
  "ta",
  "te",
  "ur",
];

export type MessageKey =
  | "assistant.fallback"
  | "assistant.unavailable"
  | "assistant.answer.greeting"
  | "assistant.answer.prepare"
  | "assistant.answer.prepareAction"
  | "assistant.answer.partyNone"
  | "assistant.answer.partyAmbiguous"
  | "assistant.answer.partyOwes"
  | "assistant.answer.partyOwed"
  | "assistant.answer.partyAdvanceCustomer"
  | "assistant.answer.partyAdvanceSupplier"
  | "assistant.answer.partySettled"
  | "assistant.answer.partyNoEntries"
  | "assistant.answer.partyNoVerified"
  | "assistant.answer.partyVerified"
  | "assistant.answer.verifyNone"
  | "assistant.answer.verifyEvidence"
  | "assistant.answer.receivableNone"
  | "assistant.answer.receivable"
  | "assistant.answer.receivableTop"
  | "assistant.answer.payableNone"
  | "assistant.answer.payable"
  | "assistant.answer.payableTop"
  | "assistant.answer.balances"
  | "ledger.emptyFlow"
  | "ledger.received"
  | "ledger.spent"
  | "ledger.profit"
  | "ledger.biggestNone"
  | "ledger.biggest"
  | "ledger.biggestSecond"
  | "ledger.compare"
  | "ledger.pendingNone"
  | "ledger.pending"
  | "ledger.summary"
  | "ledger.summaryBalances"
  | "ledger.reversal"
  | "ledger.searchNone"
  | "ledger.searchHead"
  | "ledger.searchMore"
  | "ledger.searchEntryOne"
  | "ledger.searchEntryMany"
  | "ledger.mostRecent"
  | "ledger.unmatchedNone"
  | "ledger.unmatched"
  | "ledger.duplicateNone"
  | "ledger.duplicateGroups"
  | "ledger.duplicateRefs"
  | "ledger.duplicateNote"
  | "ledger.classificationNone"
  | "ledger.classification"
  | "ledger.classificationNext"
  | "ledger.classificationNote"
  | "ledger.reconcileUnmatched"
  | "ledger.reconcileMatched"
  | "ledger.reconcileEvidence"
  | "nav.reports"
  | "nav.customers"
  | "nav.suppliers"
  | "nav.transactions"
  | "ledger.activity"
  | "ledger.bankStatements"
  | "party.customers"
  | "party.suppliers";

type Messages = Record<MessageKey, string>;

const EN: Messages = {
  "assistant.fallback":
    "I can help with money received and paid, what customers owe, what you owe suppliers, where your balances sit, and verification. Try one of those.",
  "assistant.unavailable": "I could not read the ledger just now.",
  "assistant.answer.greeting": "Hello. Ask me about dues, money received, balances or verification.",
  "assistant.answer.prepare":
    "I read that as an entry to record. Nothing is saved yet — open it, check the details and confirm.",
  "assistant.answer.prepareAction": "Review and confirm",
  "assistant.answer.partyNone": "I couldn't find {name} in your business records.",
  "assistant.answer.partyAmbiguous":
    "I found more than one person matching {name}: {names}. Which one did you mean?",
  "assistant.answer.partyOwes":
    "{name} owes you {amount} as the ledger records it. This is what your books say, not a bank confirmation.",
  "assistant.answer.partyOwed": "You owe {name} {amount} as the ledger records it.",
  "assistant.answer.partyAdvanceCustomer":
    "{name} does not owe you anything. You hold an advance of {amount} from them, which is not income.",
  "assistant.answer.partyAdvanceSupplier":
    "You do not owe {name} anything. You have paid them an advance of {amount}, which is not an expense.",
  "assistant.answer.partySettled": "{name}'s account is settled. Nothing is owed either way.",
  "assistant.answer.partyNoEntries": "There are no entries with {name} yet.",
  "assistant.answer.partyNoVerified":
    "None of {name}'s {total} entries has reconciled bank or UPI evidence. {declared} are only claims awaiting review.",
  "assistant.answer.partyVerified":
    "For {name}: {authoritative} entries are reconciled to a bank or UPI record, {declared} are claims awaiting evidence, and {unverified} are unverified. {amount} is backed by reconciled evidence.",
  "assistant.answer.verifyNone": "There are no posted entries this month yet.",
  "assistant.answer.verifyEvidence":
    "This month {verified} of {total} entries are reconciled to a statement, {declared} are claims awaiting evidence, and {unverified} are unverified. {amount} is backed by reconciled evidence.",
  "assistant.answer.receivableNone": "No customer has an outstanding balance right now.",
  "assistant.answer.receivable": "Customers owe you {amount} in total.",
  "assistant.answer.receivableTop": "{name} owes the most at {amount}.",
  "assistant.answer.payableNone": "You do not owe any supplier right now.",
  "assistant.answer.payable": "You owe suppliers {amount} in total.",
  "assistant.answer.payableTop": "{name} is the largest at {amount}.",
  "assistant.answer.balances":
    "Recorded balances total {total}: {cash} in cash and {bank} in bank or UPI accounts.",
  "ledger.emptyFlow":
    "There are no posted entries between {from} and {to}, so there is no figure to report for that period.",
  "ledger.received":
    "Between {range}, cash in was {received} and cash out was {paid}. Net cash movement was {net}.{reversal}",
  "ledger.spent": "Cash paid was {paid} between {range}, and cash in was {received}.{reversal}",
  "ledger.profit":
    "For {range} the ledger shows income of {income} and expenses of {expenses}, so profit is {profit} on an accrual basis.",
  "ledger.biggestNone": "No expense is recorded between {from} and {to}.",
  "ledger.biggest": "Your biggest expense was {name} at {amount}",
  "ledger.biggestSecond": ", followed by {name} at {amount}.",
  "ledger.compare":
    "Cash in was {received} in this period and {previous} in the previous one. That is a change of {change}.",
  "ledger.pendingNone": "No bill is pending right now.",
  "ledger.pending": "{count} bills are pending, totalling {total}. {overdue} of them are overdue.",
  "ledger.summary":
    "Between {range}, cash in was {received} and cash out was {paid}. Profit was {profit}. Customers owe {receivables} and you owe suppliers {payables}.{balances}{reversal}",
  "ledger.summaryBalances": " Recorded balances total {total}.",
  "ledger.reversal": " A reversal is included in this period, so the figure is negative.",
  "ledger.searchNone": "No posted entry matches that period and those filters.",
  "ledger.searchHead": "{count} {word} found{more}.",
  "ledger.searchMore": " (more exist)",
  "ledger.searchEntryOne": "entry",
  "ledger.searchEntryMany": "entries",
  "ledger.mostRecent": " Most recent: {line}.",
  "ledger.unmatchedNone": "No imported statement line is waiting to be matched in that period.",
  "ledger.unmatched":
    "{count} imported lines are not matched{more}, totalling {total}. The most recent is {line}.",
  "ledger.duplicateNone":
    "No repeated amount, date and type, and no reused reference, was found in the last 180 days.",
  "ledger.duplicateGroups":
    "{count} amount groups repeat on the same day and type. The first is {amount} on {date}, {times} times.",
  "ledger.duplicateRefs":
    "{count} references were used more than once. The first is {ref}, {times} times.",
  "ledger.duplicateNote": "This is a hint only. Nothing was merged or removed.",
  "ledger.classificationNone":
    "No earlier category was found in the last 180 days, so there is no suggestion.",
  "ledger.classification": "The most used earlier category is {category}, {count} times.",
  "ledger.classificationNext": " Next is {category}, {count} times.",
  "ledger.classificationNote":
    " This is a suggestion. The category changes only when you change it.",
  "ledger.reconcileUnmatched": "{count} imported lines are not matched, totalling {total}.",
  "ledger.reconcileMatched": "{count} lines are matched.",
  "ledger.reconcileEvidence":
    "{authoritative} entries have bank evidence, {declared} are only a claim and {unverified} have no evidence.",
  "nav.reports": "Reports",
  "nav.customers": "Customers",
  "nav.suppliers": "Suppliers",
  "nav.transactions": "Transactions",
  "ledger.activity": "Activity",
  "ledger.bankStatements": "Bank statements",
  "party.customers": "customer",
  "party.suppliers": "supplier",
};

const HI: Messages = {
  ...EN,
  "assistant.fallback":
    "मैं आय-खर्च, ग्राहकों के बकाया, आपूर्तिकर्ताओं को देय, शेष और सत्यापन के बारे में बता सकता हूँ। इनमें से कुछ पूछें।",
  "assistant.unavailable": "अभी बहीखाता नहीं पढ़ा जा सका।",
  "assistant.answer.greeting": "नमस्ते। बकाया, आय, शेष या सत्यापन के बारे में पूछें।",
  "assistant.answer.prepare":
    "इसे मैंने दर्ज करने योग्य प्रविष्टि समझा। अभी कुछ सहेजा नहीं गया — खोलें, जाँचें और पुष्टि करें।",
  "assistant.answer.prepareAction": "जाँचें और पुष्टि करें",
  "assistant.answer.partyNone": "मुझे आपके व्यापार के रिकॉर्ड में {name} नहीं मिला।",
  "assistant.answer.partyAmbiguous":
    "{name} से मिलते एक से अधिक लोग हैं: {names}। आपका मतलब कौन है?",
  "assistant.answer.partyOwes":
    "बहीखाते के अनुसार {name} से {amount} लेना है। यह आपकी बही का कहना है, बैंक की पुष्टि नहीं।",
  "assistant.answer.partyOwed": "बहीखाते के अनुसार {name} को {amount} देना है।",
  "assistant.answer.partyAdvanceCustomer":
    "{name} से कुछ लेना नहीं है। उनसे {amount} की अग्रिम रखी है, जो आय नहीं है।",
  "assistant.answer.partyAdvanceSupplier":
    "{name} को कुछ देना नहीं है। उन्हें {amount} की अग्रिम दी है, जो खर्च नहीं है।",
  "assistant.answer.partySettled": "{name} का खाता चुकता है। किसी ओर से कुछ बाकी नहीं।",
  "assistant.answer.partyNoEntries": "{name} के साथ अभी कोई प्रविष्टि नहीं है।",
  "assistant.answer.partyNoVerified":
    "{name} की {total} प्रविष्टियों में से किसी के पास बैंक या यूपीआई का मिलान प्रमाण नहीं है। {declared} केवल समीक्षा के दावे हैं।",
  "assistant.answer.partyVerified":
    "{name} के लिए: {authoritative} प्रविष्टियाँ बैंक या यूपीआई रिकॉर्ड से मिली हैं, {declared} दावे प्रमाण की प्रतीक्षा में हैं, और {unverified} असत्यापित हैं। {amount} मिले प्रमाण से पुष्ट है।",
  "assistant.answer.verifyNone": "इस महीने अभी कोई प्रविष्टि दर्ज नहीं हुई है।",
  "assistant.answer.verifyEvidence":
    "इस महीने {total} में से {verified} प्रविष्टियाँ विवरण से मिली हैं, {declared} दावे प्रमाण की प्रतीक्षा में हैं, और {unverified} असत्यापित हैं। {amount} मिले प्रमाण से पुष्ट है।",
  "assistant.answer.receivableNone": "अभी किसी ग्राहक का बकाया नहीं है।",
  "assistant.answer.receivable": "ग्राहकों से कुल {amount} मिलना है।",
  "assistant.answer.receivableTop": "सबसे अधिक {amount} {name} से मिलना है।",
  "assistant.answer.payableNone": "अभी किसी आपूर्तिकर्ता का बकाया नहीं है।",
  "assistant.answer.payable": "आपूर्तिकर्ताओं को कुल {amount} देना है।",
  "assistant.answer.payableTop": "सबसे अधिक {amount} {name} को देना है।",
  "assistant.answer.balances":
    "दर्ज कुल शेष {total} है: {cash} नकद और {bank} बैंक या यूपीआई खातों में।",
  "ledger.emptyFlow":
    "{from} से {to} के बीच कोई प्रविष्टि दर्ज नहीं है, इसलिए इस अवधि का कोई आंकड़ा नहीं है।",
  "ledger.received":
    "{range} में नकद आय {received} और नकद भुगतान {paid} रहा। शुद्ध नकद {net}।{reversal}",
  "ledger.spent": "{range} में नकद भुगतान {paid} और नकद आय {received} रहा।{reversal}",
  "ledger.profit":
    "{range} में बहीखाते के अनुसार आय {income} और खर्च {expenses} है, इसलिए मुनाफ़ा {profit} है।",
  "ledger.biggestNone": "{from} से {to} के बीच कोई खर्च दर्ज नहीं है।",
  "ledger.biggest": "सबसे बड़ा खर्च {name} का {amount} है",
  "ledger.biggestSecond": ", उसके बाद {name} का {amount}।",
  "ledger.compare":
    "इस अवधि में नकद आय {received} रही, पिछली अवधि में {previous}। अंतर {change} है।",
  "ledger.pendingNone": "अभी कोई बिल बाकी नहीं है।",
  "ledger.pending": "{count} बिल बाकी हैं, कुल {total}। इनमें {overdue} अतिदेय हैं।",
  "ledger.summary":
    "{range} में नकद आय {received} और नकद भुगतान {paid}। मुनाफ़ा {profit}। ग्राहकों से {receivables} मिलना और आपूर्तिकर्ताओं को {payables} देना है।{balances}{reversal}",
  "ledger.summaryBalances": " उपलब्ध शेष {total} है।",
  "ledger.reversal": " इस अवधि में एक रिवर्सल शामिल है, इसलिए राशि ऋणात्मक है।",
  "ledger.searchNone": "इस अवधि में इन शर्तों से कोई प्रविष्टि नहीं मिली।",
  "ledger.searchHead": "{count} प्रविष्टियाँ मिलीं{more}।",
  "ledger.searchMore": " (और भी हैं)",
  "ledger.searchEntryOne": "प्रविष्टि",
  "ledger.searchEntryMany": "प्रविष्टियाँ",
  "ledger.mostRecent": " सबसे नई: {line}।",
  "ledger.unmatchedNone": "इस अवधि में कोई अलग बैंक पंक्ति नहीं है।",
  "ledger.unmatched":
    "{count} बैंक पंक्तियाँ बाकी हैं{more}, कुल {total}। सबसे नई: {line}।",
  "ledger.duplicateNone":
    "पिछले 180 दिनों में एक जैसी राशि या दोहराया संदर्भ नहीं मिला।",
  "ledger.duplicateGroups":
    "{count} राशि-समूह एक ही दिन और प्रकार में दोहराए गए हैं। पहला: {date} पर {amount} ({times} बार)।",
  "ledger.duplicateRefs":
    "{count} संदर्भ दोबारा इस्तेमाल हुए हैं। पहला: {ref} ({times} बार)।",
  "ledger.duplicateNote": "यह केवल संकेत है। कुछ भी मिलाया या हटाया नहीं गया।",
  "ledger.classificationNone":
    "पिछले 180 दिनों में इसके लिए कोई श्रेणी नहीं मिली। कोई सुझाव नहीं है।",
  "ledger.classification": "सबसे अधिक इस्तेमाल हुई पुरानी श्रेणी {category}, {count} बार।",
  "ledger.classificationNext": " फिर {category} ({count} बार)।",
  "ledger.classificationNote":
    " यह केवल सुझाव है। श्रेणी तभी बदलेगी जब आप स्वयं बदलेंगे।",
  "ledger.reconcileUnmatched": "{count} बैंक पंक्तियाँ अभी नहीं मिलीं, कुल {total}।",
  "ledger.reconcileMatched": "{count} पंक्तियाँ मिल चुकी हैं।",
  "ledger.reconcileEvidence":
    "{authoritative} प्रविष्टियों के पास बैंक प्रमाण है, {declared} केवल दावा हैं और {unverified} बिना प्रमाण हैं।",
  "nav.reports": "रिपोर्ट",
  "nav.customers": "ग्राहक",
  "nav.suppliers": "आपूर्तिकर्ता",
  "nav.transactions": "लेन-देन",
  "ledger.activity": "गतिविधि",
  "ledger.bankStatements": "बैंक स्टेटमेंट",
  "party.customers": "ग्राहक",
  "party.suppliers": "आपूर्तिकर्ता",
};

const BN: Messages = {
  ...EN,
  "assistant.fallback":
    "আমি আয়-ব্যয়, গ্রাহকের বাকি, সরবরাহকারীকে দেওয়া, ব্যালেন্স ও যাচাই নিয়ে সাহায্য করতে পারি। এর মধ্যে একটি প্রশ্ন করুন।",
  "assistant.unavailable": "এখন খতিয়ান পড়া যায়নি।",
  "assistant.answer.greeting": "নমস্কার। বাকি, আয়, ব্যালেন্স বা যাচাই নিয়ে জিজ্ঞাসা করুন।",
  "assistant.answer.prepare":
    "এটিকে লেখার মতো এন্ট্রি হিসেবে বুঝেছি। এখনো কিছু সেভ হয়নি — খুলে দেখুন, যাচাই করুন ও নিশ্চিত করুন।",
  "assistant.answer.prepareAction": "দেখুন ও নিশ্চিত করুন",
  "assistant.answer.partyNone": "আপনার ব্যবসার রেকর্ডে {name} কে پیدا করিনি।",
  "assistant.answer.partyAmbiguous":
    "{name} নামে একাধিক জন মিলেছে: {names}। কোনজনকে বোঝাচ্ছেন?",
  "assistant.answer.partyOwes": "খতিয়ান অনুযায়ী {name} আপনার কাছে {amount} দিতে বাকি।",
  "assistant.answer.partyOwed": "খতিয়ান অনুযায়ী আপনি {name}-কে {amount} দিতে বাকি।",
  "assistant.answer.partyAdvanceCustomer":
    "{name} আপনার কাছে কিছু দিতে বাকি নেই। তাদের কাছ থেকে {amount} অগ্রিম আছে, যা আয় নয়।",
  "assistant.answer.partyAdvanceSupplier":
    "আপনি {name}-কে কিছু দিতে বাকি নেই। আপনি {amount} অগ্রিম দিয়েছেন, যা খরচ নয়।",
  "assistant.answer.partySettled": "{name}-এর হিসাব মিটে গেছে। কোনো দিকেই বাকি নেই।",
  "assistant.answer.partyNoEntries": "{name}-এর সঙ্গে এখনো কোনো এন্ট্রি নেই।",
  "assistant.answer.partyNoVerified":
    "{name}-এর {total}টি এন্ট্রির কোনোটিরই ব্যাংক বা UPI মিলানোর প্রমাণ নেই। {declared}টি শুধু দাবি, যাচাইয়ের অপেক্ষায়।",
  "assistant.answer.partyVerified":
    "{name}-এর জন্য: {authoritative}টি এন্ট্রি ব্যাংক বা UPI রেকর্ডের সঙ্গে মিলেছে, {declared}টি দাবি প্রমাণের অপেক্ষায়, আর {unverified}টি অযাচাইকৃত। {amount} মিলানো প্রমাণে সমর্থিত।",
  "assistant.answer.verifyNone": "এই মাসে এখনো কোনো পোস্ট করা এন্ট্রি নেই।",
  "assistant.answer.verifyEvidence":
    "এই মাসে {total}টির মধ্যে {verified}টি এন্ট্রি বিবরণীর সঙ্গে মিলেছে, {declared}টি দাবি প্রমাণের অপেক্ষায়, আর {unverified}টি অযাচাইকৃত। {amount} মিলানো প্রমাণে সমর্থিত।",
  "assistant.answer.receivableNone": "এখন কোনো গ্রাহকের বাকি নেই।",
  "assistant.answer.receivable": "গ্রাহকদের কাছে মোট {amount} পাওনা আছে।",
  "assistant.answer.receivableTop": "{name}-এর কাছে সবচেয়ে বেশি {amount} পাওনা।",
  "assistant.answer.payableNone": "এখন কোনো সরবরাহকারীকে দেওয়া নেই।",
  "assistant.answer.payable": "সরবরাহকারীদের মোট {amount} দিতে হবে।",
  "assistant.answer.payableTop": "{name}-কে সবচেয়ে বেশি {amount} দিতে হবে।",
  "assistant.answer.balances":
    "দাখিল করা মোট ব্যালেন্স {total}: নগদ {cash} এবং ব্যাংক বা UPI-তে {bank}।",
  "ledger.emptyFlow":
    "{from} থেকে {to}-এর মধ্যে কোনো পোস্ট করা এন্ট্রি নেই, তাই এই সময়ের কোনো সংখ্যা নেই।",
  "ledger.received":
    "{range}-এ নগদ আয় {received} এবং নগদ খরচ {paid}। নিট নগদ {net}।{reversal}",
  "ledger.spent": "{range}-এ নগদ খরচ {paid} এবং নগদ আয় {received}।{reversal}",
  "ledger.profit":
    "{range}-এ খতিয়ানে আয় {income} ও খরচ {expenses}, তাই মুনাফা {profit} (accrual ভিত্তিতে)।",
  "ledger.biggestNone": "{from} থেকে {to}-এর মধ্যে কোনো খরচ নেই।",
  "ledger.biggest": "সবচেয়ে বড় খরচ {name}-এর {amount}",
  "ledger.biggestSecond": ", তারপর {name}-এর {amount}।",
  "ledger.compare": "এই সময়ে নগদ আয় {received}, আগের সময়ে {previous}। পরিবর্তন {change}।",
  "ledger.pendingNone": "এখন কোনো বিল বাকি নেই।",
  "ledger.pending": "{count}টি বিল বাকি, মোট {total}। এর মধ্যে {overdue}টি মেয়াদোত্তীর্ণ।",
  "ledger.summary":
    "{range}-এ নগদ আয় {received} ও নগদ খরচ {paid}। মুনাফা {profit}। গ্রাহকদের পাওনা {receivables} এবং সরবরাহকারীদের দেনা {payables}।{balances}{reversal}",
  "ledger.summaryBalances": " মোট ব্যালেন্স {total}।",
  "ledger.reversal": " এই সময়ে একটি রিভার্সাল আছে, তাই সংখ্যাটি ঋণাত্মক।",
  "ledger.searchNone": "এই সময় ও ফিল্টারে কোনো পোস্ট করা এন্ট্রি মেলেনি।",
  "ledger.searchHead": "{count}টি {word} পাওয়া গেছে{more}।",
  "ledger.searchMore": " (আরও আছে)",
  "ledger.searchEntryOne": "এন্ট্রি",
  "ledger.searchEntryMany": "এন্ট্রি",
  "ledger.mostRecent": " সর্বশেষ: {line}।",
  "ledger.unmatchedNone": "এই সময়ে মেলানোর অপেক্ষায় কোনো ব্যাংক লাইন নেই।",
  "ledger.unmatched":
    "{count}টি ব্যাংক লাইন মেলেনি{more}, মোট {total}। সর্বশেষ: {line}।",
  "ledger.duplicateNone":
    "শেষ 180 দিনে একই রাশি, তারিখ ও ধরন বা পুনরায় ব্যবহৃত রেফারেন্স পাওয়া যায়নি।",
  "ledger.duplicateGroups":
    "একই দিন ও ধরনে {count}টি রাশি-গ্রুপ বারবার এসেছে। প্রথম: {date}-এ {amount}, {times} বার।",
  "ledger.duplicateRefs":
    "{count}টি রেফারেন্স একাধিকবার ব্যবহৃত হয়েছে। প্রথম: {ref}, {times} বার।",
  "ledger.duplicateNote": "এটি শুধু ইঙ্গিত। কিছু মেলানো বা মুছে ফেলা হয়নি।",
  "ledger.classificationNone":
    "শেষ 180 দিনে আগের কোনো শ্রেণি পাওয়া যায়নি, তাই সাজেশন নেই।",
  "ledger.classification": "সবচেয়ে বেশি ব্যবহৃত আগের শ্রেণি {category}, {count} বার।",
  "ledger.classificationNext": " এর পর {category}, {count} বার।",
  "ledger.classificationNote": " এটি শুধু সাজেশন। আপনি না বদলালে শ্রেণি বদলাবে না।",
  "ledger.reconcileUnmatched": "{count}টি ব্যাংক লাইন এখনো মেলেনি, মোট {total}।",
  "ledger.reconcileMatched": "{count}টি লাইন মেলেছে।",
  "ledger.reconcileEvidence":
    "{authoritative}টি এন্ট্রির ব্যাংক প্রমাণ আছে, {declared}টি শুধু দাবি, আর {unverified}টির প্রমাণ নেই।",
  "nav.reports": "রিপোর্ট",
  "nav.customers": "গ্রাহক",
  "nav.suppliers": "সরবরাহকারী",
  "nav.transactions": "লেনদেন",
  "ledger.activity": "কার্যকলাপ",
  "ledger.bankStatements": "ব্যাংক স্টেটমেন্ট",
  "party.customers": "গ্রাহক",
  "party.suppliers": "সরবরাহকারী",
};

const GU: Messages = {
  ...EN,
  "assistant.fallback":
    "હું આવક-ખર્ચ, ગ્રાહકોના બાકી, સપ્લાયરોને દેવું, સિલક અને ચકાસણી વિશે મદદ કરી શકું છું. તેમાંથી કંઈક પૂછો.",
  "assistant.unavailable": "અત્યારે ખાતાવહી વાંચી શકાઈ નહીં.",
  "assistant.answer.greeting": "નમસ્તે. બાકી, આવક, સિલક કે ચકાસણી વિશે પૂછો.",
  "assistant.answer.prepare":
    "આને લખવા જેવી એન્ટ્રી તરીકે સમજ્યો. હજી કંઈ સેવ થયું નથી — ખોલો, ચકાસો અને પુષ્ટિ કરો.",
  "assistant.answer.prepareAction": "ચકાસો અને પુષ્ટિ કરો",
  "assistant.answer.partyNone": "તમારા ધંધાના રેકોર્ડમાં {name} મળ્યું નહીં.",
  "assistant.answer.partyAmbiguous":
    "{name} સાથે મળતા એકથી વધુ લોકો છે: {names}. તમારો અર્થ કોણ છે?",
  "assistant.answer.partyOwes": "ખાતાવહી મુજબ {name} તમારી પાસે {amount} દેવું છે.",
  "assistant.answer.partyOwed": "ખાતાવહી મુજબ તમારે {name} ને {amount} આપવાના છે.",
  "assistant.answer.partyAdvanceCustomer":
    "{name} તમારી પાસે કંઈ દેવું નથી. તેમની પાસેથી {amount} એડવાન્સ છે, જે આવક નથી.",
  "assistant.answer.partyAdvanceSupplier":
    "તમારે {name} ને કંઈ આપવાનું નથી. તમે {amount} એડવાન્સ ચૂકવ્યો છે, જે ખર્ચ નથી.",
  "assistant.answer.partySettled": "{name} નું ખાતું ચુકતે છે. કોઈ પણ બાજુ કંઈ બાકી નથી.",
  "assistant.answer.partyNoEntries": "{name} સાથે હજી કોઈ એન્ટ્રી નથી.",
  "assistant.answer.partyNoVerified":
    "{name} ની {total} એન્ટ્રીમાંથી કોઈની પાસે બેંક કે UPI મેળવણીનો પુરાવો નથી. {declared} માત્ર દાવા છે, ચકાસણી બાકી છે.",
  "assistant.answer.partyVerified":
    "{name} માટે: {authoritative} એન્ટ્રી બેંક કે UPI રેકોર્ડ સાથે મળી છે, {declared} દાવા પુરાવાની રાહમાં છે, અને {unverified} ચકાસાયેલી નથી. {amount} મેળવેલા પુરાવાથી સમર્થિત છે.",
  "assistant.answer.verifyNone": "આ મહિને હજી કોઈ પોસ્ટ થયેલી એન્ટ્રી નથી.",
  "assistant.answer.verifyEvidence":
    "આ મહિને {total} માંથી {verified} એન્ટ્રી સ્ટેટમેન્ટ સાથે મળી છે, {declared} દાવા પુરાવાની રાહમાં છે, અને {unverified} ચકાસાયેલી નથી. {amount} મેળવેલા પુરાવાથી સમર્થિત છે.",
  "assistant.answer.receivableNone": "અત્યારે કોઈ ગ્રાહકનું બાકી નથી.",
  "assistant.answer.receivable": "ગ્રાહકો પાસેથી કુલ {amount} લેવાના છે.",
  "assistant.answer.receivableTop": "સૌથી વધુ {amount} {name} પાસેથી લેવાના છે.",
  "assistant.answer.payableNone": "અત્યારે કોઈ સપ્લાયરને આપવાનું નથી.",
  "assistant.answer.payable": "સપ્લાયરોને કુલ {amount} આપવાના છે.",
  "assistant.answer.payableTop": "સૌથી વધુ {amount} {name} ને આપવાના છે.",
  "assistant.answer.balances":
    "નોંધાયેલી કુલ સિલક {total}: {cash} રોકડ અને {bank} બેંક કે UPI ખાતામાં.",
  "ledger.emptyFlow":
    "{from} થી {to} વચ્ચે કોઈ પોસ્ટ થયેલી એન્ટ્રી નથી, તેથી આ સમયગાળાનો કોઈ આંકડો નથી.",
  "ledger.received":
    "{range} માં રોકડ આવક {received} અને રોકડ ખર્ચ {paid} હતા. ચોખ્ખી રોકડ {net}.{reversal}",
  "ledger.spent": "{range} માં રોકડ ખર્ચ {paid} અને રોકડ આવક {received} હતી.{reversal}",
  "ledger.profit":
    "{range} માં ખાતાવહી મુજબ આવક {income} અને ખર્ચ {expenses} છે, તેથી નફો {profit} છે.",
  "ledger.biggestNone": "{from} થી {to} વચ્ચે કોઈ ખર્ચ નોંધાયો નથી.",
  "ledger.biggest": "સૌથી મોટો ખર્ચ {name} નો {amount} હતો",
  "ledger.biggestSecond": ", પછી {name} નો {amount}.",
  "ledger.compare":
    "આ સમયગાળામાં રોકડ આવક {received} અને પાછલા સમયગાળામાં {previous} હતી. ફરક {change} છે.",
  "ledger.pendingNone": "અત્યારે કોઈ બિલ બાકી નથી.",
  "ledger.pending": "{count} બિલ બાકી છે, કુલ {total}. તેમાંથી {overdue} મુદત વીતી ગયેલા છે.",
  "ledger.summary":
    "{range} માં રોકડ આવક {received} અને રોકડ ખર્ચ {paid}. નફો {profit}. ગ્રાહકો પાસેથી {receivables} લેવાના અને સપ્લાયરોને {payables} આપવાના છે.{balances}{reversal}",
  "ledger.summaryBalances": " નોંધાયેલી સિલક {total} છે.",
  "ledger.reversal": " આ સમયગાળામાં એક રિવર્સલ છે, તેથી આંકડો ઋણ છે.",
  "ledger.searchNone": "આ સમયગાળા અને ફિલ્ટરમાં કોઈ પોસ્ટ થયેલી એન્ટ્રી મળી નથી.",
  "ledger.searchHead": "{count} {word} મળી{more}.",
  "ledger.searchMore": " (વધુ છે)",
  "ledger.searchEntryOne": "એન્ટ્રી",
  "ledger.searchEntryMany": "એન્ટ્રી",
  "ledger.mostRecent": " સૌથી નવી: {line}.",
  "ledger.unmatchedNone": "આ સમયગાળામાં મેળવવાની બાકી કોઈ બેંક લાઈન નથી.",
  "ledger.unmatched":
    "{count} બેંક લાઈન મળી નથી{more}, કુલ {total}. સૌથી નવી: {line}.",
  "ledger.duplicateNone":
    "છેલ્લા 180 દિવસમાં સરખી રકમ, તારીખ અને પ્રકાર કે ફરી વપરાયેલો સંદર્ભ મળ્યો નથી.",
  "ledger.duplicateGroups":
    "એક જ દિવસ અને પ્રકારમાં {count} રકમ-જૂથ ફરીથી આવ્યા છે. પહેલું: {date} પર {amount}, {times} વાર.",
  "ledger.duplicateRefs":
    "{count} સંદર્ભ એકથી વધુ વાર વપરાયા છે. પહેલો: {ref}, {times} વાર.",
  "ledger.duplicateNote": "આ માત્ર સંકેત છે. કંઈ મેળવ્યું કે કાઢ્યું નથી.",
  "ledger.classificationNone":
    "છેલ્લા 180 દિવસમાં અગાઉની કોઈ શ્રેણી મળી નથી, તેથી સૂચન નથી.",
  "ledger.classification": "સૌથી વધુ વપરાયેલી અગાઉની શ્રેણી {category}, {count} વાર.",
  "ledger.classificationNext": " પછી {category}, {count} વાર.",
  "ledger.classificationNote": " આ માત્ર સૂચન છે. તમે ન બદલો ત્યાં સુધી શ્રેણી બદલાશે નહીં.",
  "ledger.reconcileUnmatched": "{count} બેંક લાઈન હજી મળી નથી, કુલ {total}.",
  "ledger.reconcileMatched": "{count} લાઈન મળી ગઈ છે.",
  "ledger.reconcileEvidence":
    "{authoritative} એન્ટ્રી પાસે બેંક પુરાવો છે, {declared} માત્ર દાવા છે અને {unverified} પાસે પુરાવો નથી.",
  "nav.reports": "રિપોર્ટ",
  "nav.customers": "ગ્રાહકો",
  "nav.suppliers": "સપ્લાયરો",
  "nav.transactions": "વ્યવહારો",
  "ledger.activity": "પ્રવૃત્તિ",
  "ledger.bankStatements": "બેંક સ્ટેટમેન્ટ",
  "party.customers": "ગ્રાહક",
  "party.suppliers": "સપ્લાયર",
};

const KN: Messages = {
  ...EN,
  "assistant.fallback":
    "ನಾನು ಆದಾಯ-ಖರ್ಚು, ಗ್ರಾಹಕರ ಬಾಕಿ, ಪೂರೈಕೆದಾರರಿಗೆ ಕೊಡಬೇಕಾದದ್ದು, ನಿಲ್ವು ಮತ್ತು ಪರಿಶೀಲನೆ ಬಗ್ಗೆ ಸಹಾಯ ಮಾಡಬಲ್ಲೆ. ಇವುಗಳಲ್ಲಿ ಒಂದನ್ನು ಕೇಳಿ.",
  "assistant.unavailable": "ಈಗ ಖಾತೆ ಪುಸ್ತಕ ಓದಲಾಗಲಿಲ್ಲ.",
  "assistant.answer.greeting": "ನಮಸ್ಕಾರ. ಬಾಕಿ, ಆದಾಯ, ನಿಲ್ವು ಅಥವಾ ಪರಿಶೀಲನೆ ಬಗ್ಗೆ ಕೇಳಿ.",
  "assistant.answer.prepare":
    "ಇದನ್ನು ದಾಖಲಿಸುವ ನಮೂದು ಎಂದು ಅರ್ಥಮಾಡಿಕೊಂಡೆ. ಇನ್ನೂ ಏನೂ ಉಳಿಸಿಲ್ಲ — ತೆರೆಯಿರಿ, ಪರಿಶೀಲಿಸಿ ಮತ್ತು ದೃಢೀಕರಿಸಿ.",
  "assistant.answer.prepareAction": "ಪರಿಶೀಲಿಸಿ ಮತ್ತು ದೃಢೀಕರಿಸಿ",
  "assistant.answer.partyNone": "ನಿಮ್ಮ ವ್ಯಾಪಾರದ ದಾಖಲೆಗಳಲ್ಲಿ {name} ಸಿಗಲಿಲ್ಲ.",
  "assistant.answer.partyAmbiguous":
    "{name} ಹೆಸರಿಗೆ ಹಲವರು ಹೊಂದಿಕೆಯಾಗಿದ್ದಾರೆ: {names}. ಯಾರನ್ನು ಕೇಳುತ್ತಿದ್ದೀರಿ?",
  "assistant.answer.partyOwes": "ಖಾತೆ ಪುಸ್ತಕದ ಪ್ರಕಾರ {name} ನಿಮಗೆ {amount} ಕೊಡಬೇಕಿದೆ.",
  "assistant.answer.partyOwed": "ಖಾತೆ ಪುಸ್ತಕದ ಪ್ರಕಾರ ನೀವು {name} ಗೆ {amount} ಕೊಡಬೇಕಿದೆ.",
  "assistant.answer.partyAdvanceCustomer":
    "{name} ನಿಮಗೆ ಏನೂ ಕೊಡಬೇಕಿಲ್ಲ. ಅವರಿಂದ {amount} ಮುಂಗಡ ಇದೆ, ಅದು ಆದಾಯವಲ್ಲ.",
  "assistant.answer.partyAdvanceSupplier":
    "ನೀವು {name} ಗೆ ಏನೂ ಕೊಡಬೇಕಿಲ್ಲ. ನೀವು {amount} ಮುಂಗಡ ಕೊಟ್ಟಿದ್ದೀರಿ, ಅದು ಖರ್ಚಲ್ಲ.",
  "assistant.answer.partySettled": "{name} ರ ಖಾತೆ ಸಮನಾಗಿದೆ. ಯಾವ ಕಡೆಯೂ ಬಾಕಿ ಇಲ್ಲ.",
  "assistant.answer.partyNoEntries": "{name} ಜೊತೆ ಇನ್ನೂ ಯಾವುದೇ ನಮೂದು ಇಲ್ಲ.",
  "assistant.answer.partyNoVerified":
    "{name} ರ {total} ನಮೂದುಗಳಲ್ಲಿ ಯಾವುದಕ್ಕೂ ಬ್ಯಾಂಕ್ ಅಥವಾ UPI ಹೊಂದಾಣಿಕೆಯ ಸಾಕ್ಷ್ಯ ಇಲ್ಲ. {declared} ಮಾತ್ರ ಪರಿಶೀಲನೆಗೆ ಕಾಯುತ್ತಿರುವ ಹಕ್ಕುಗಳು.",
  "assistant.answer.partyVerified":
    "{name} ಗಾಗಿ: {authoritative} ನಮೂದುಗಳು ಬ್ಯಾಂಕ್ ಅಥವಾ UPI ದಾಖಲೆಗೆ ಹೊಂದಿಕೆಯಾಗಿವೆ, {declared} ಸಾಕ್ಷ್ಯಕ್ಕಾಗಿ ಕಾಯುತ್ತಿರುವ ಹಕ್ಕುಗಳು, ಮತ್ತು {unverified} ಪರಿಶೀಲಿಸದವು. {amount} ಹೊಂದಾಣಿಕೆಯ ಸಾಕ್ಷ್ಯದಿಂದ ಬೆಂಬಲಿತ.",
  "assistant.answer.verifyNone": "ಈ ತಿಂಗಳು ಇನ್ನೂ ಯಾವುದೇ ನಮೂದು ದಾಖಲಾಗಿಲ್ಲ.",
  "assistant.answer.verifyEvidence":
    "ಈ ತಿಂಗಳು {total} ರಲ್ಲಿ {verified} ನಮೂದುಗಳು ಹೇಳಿಕೆಗೆ ಹೊಂದಿಕೆಯಾಗಿವೆ, {declared} ಸಾಕ್ಷ್ಯಕ್ಕಾಗಿ ಕಾಯುತ್ತಿರುವ ಹಕ್ಕುಗಳು, ಮತ್ತು {unverified} ಪರಿಶೀಲಿಸದವು. {amount} ಹೊಂದಾಣಿಕೆಯ ಸಾಕ್ಷ್ಯದಿಂದ ಬೆಂಬಲಿತ.",
  "assistant.answer.receivableNone": "ಈಗ ಯಾವ ಗ್ರಾಹಕರ ಬಾಕಿಯೂ ಇಲ್ಲ.",
  "assistant.answer.receivable": "ಗ್ರಾಹಕರಿಂದ ಒಟ್ಟು {amount} ಪಡೆಯಬೇಕಿದೆ.",
  "assistant.answer.receivableTop": "ಅತಿ ಹೆಚ್ಚು {amount} {name} ರಿಂದ ಪಡೆಯಬೇಕಿದೆ.",
  "assistant.answer.payableNone": "ಈಗ ಯಾವ ಪೂರೈಕೆದಾರರಿಗೂ ಕೊಡಬೇಕಿಲ್ಲ.",
  "assistant.answer.payable": "ಪೂರೈಕೆದಾರರಿಗೆ ಒಟ್ಟು {amount} ಕೊಡಬೇಕಿದೆ.",
  "assistant.answer.payableTop": "ಅತಿ ಹೆಚ್ಚು {amount} {name} ಗೆ ಕೊಡಬೇಕಿದೆ.",
  "assistant.answer.balances":
    "ದಾಖಲಾದ ಒಟ್ಟು ನಿಲ್ವು {total}: ನಗದು {cash} ಮತ್ತು ಬ್ಯಾಂಕ್ ಅಥವಾ UPI ಯಲ್ಲಿ {bank}.",
  "ledger.emptyFlow":
    "{from} ಮತ್ತು {to} ನಡುವೆ ಯಾವುದೇ ದಾಖಲಾದ ನಮೂದು ಇಲ್ಲ, ಆದ್ದರಿಂದ ಆ ಅವಧಿಯ ಯಾವುದೇ ಸಂಖ್ಯೆ ಇಲ್ಲ.",
  "ledger.received":
    "{range} ನಲ್ಲಿ ನಗದು ಆದಾಯ {received} ಮತ್ತು ನಗದು ಖರ್ಚು {paid}. ನಿವ್ವಳ ನಗದು {net}.{reversal}",
  "ledger.spent": "{range} ನಲ್ಲಿ ನಗದು ಖರ್ಚು {paid} ಮತ್ತು ನಗದು ಆದಾಯ {received}.{reversal}",
  "ledger.profit":
    "{range} ನಲ್ಲಿ ಖಾತೆ ಪುಸ್ತಕದ ಪ್ರಕಾರ ಆದಾಯ {income} ಮತ್ತು ಖರ್ಚು {expenses}, ಆದ್ದರಿಂದ ಲಾಭ {profit}.",
  "ledger.biggestNone": "{from} ಮತ್ತು {to} ನಡುವೆ ಯಾವುದೇ ಖರ್ಚು ದಾಖಲಾಗಿಲ್ಲ.",
  "ledger.biggest": "ಅತಿ ದೊಡ್ಡ ಖರ್ಚು {name} ರ {amount}",
  "ledger.biggestSecond": ", ನಂತರ {name} ರ {amount}.",
  "ledger.compare":
    "ಈ ಅವಧಿಯಲ್ಲಿ ನಗದು ಆದಾಯ {received}, ಹಿಂದಿನ ಅವಧಿಯಲ್ಲಿ {previous}. ವ್ಯತ್ಯಾಸ {change}.",
  "ledger.pendingNone": "ಈಗ ಯಾವ ಬಿಲ್ ಬಾಕಿ ಇಲ್ಲ.",
  "ledger.pending": "{count} ಬಿಲ್ ಬಾಕಿ ಇದೆ, ಒಟ್ಟು {total}. ಅವುಗಳಲ್ಲಿ {overdue} ಅವಧಿ ಮೀರಿದವು.",
  "ledger.summary":
    "{range} ನಲ್ಲಿ ನಗದು ಆದಾಯ {received} ಮತ್ತು ನಗದು ಖರ್ಚು {paid}. ಲಾಭ {profit}. ಗ್ರಾಹಕರಿಂದ {receivables} ಪಡೆಯಬೇಕು ಮತ್ತು ಪೂರೈಕೆದಾರರಿಗೆ {payables} ಕೊಡಬೇಕು.{balances}{reversal}",
  "ledger.summaryBalances": " ದಾಖಲಾದ ಒಟ್ಟು ನಿಲ್ವು {total}.",
  "ledger.reversal": " ಈ ಅವಧಿಯಲ್ಲಿ ಒಂದು ರಿವರ್ಸಲ್ ಇದೆ, ಆದ್ದರಿಂದ ಸಂಖ್ಯೆ ಋಣಾತ್ಮಕ.",
  "ledger.searchNone": "ಈ ಅವಧಿ ಮತ್ತು ಫಿಲ್ಟರ್‌ಗಳಿಗೆ ಯಾವುದೇ ದಾಖಲಾದ ನಮೂದು ಹೊಂದಿಕೆಯಾಗಿಲ್ಲ.",
  "ledger.searchHead": "{count} {word} ಸಿಕ್ಕಿವೆ{more}.",
  "ledger.searchMore": " (ಇನ್ನೂ ಇವೆ)",
  "ledger.searchEntryOne": "ನಮೂದು",
  "ledger.searchEntryMany": "ನಮೂದುಗಳು",
  "ledger.mostRecent": " ಇತ್ತೀಚಿನದು: {line}.",
  "ledger.unmatchedNone": "ಈ ಅವಧಿಯಲ್ಲಿ ಹೊಂದಿಸಲು ಕಾಯುತ್ತಿರುವ ಬ್ಯಾಂಕ್ ಸಾಲು ಇಲ್ಲ.",
  "ledger.unmatched":
    "{count} ಬ್ಯಾಂಕ್ ಸಾಲುಗಳು ಹೊಂದಿಕೆಯಾಗಿಲ್ಲ{more}, ಒಟ್ಟು {total}. ಇತ್ತೀಚಿನದು: {line}.",
  "ledger.duplicateNone":
    "ಕಳೆದ 180 ದಿನಗಳಲ್ಲಿ ಒಂದೇ ಮೊತ್ತ, ದಿನಾಂಕ ಮತ್ತು ಪ್ರಕಾರ ಅಥವಾ ಮತ್ತೆ ಬಳಸಿದ ಉಲ್ಲೇಖ ಸಿಗಲಿಲ್ಲ.",
  "ledger.duplicateGroups":
    "ಒಂದೇ ದಿನ ಮತ್ತು ಪ್ರಕಾರದಲ್ಲಿ {count} ಮೊತ್ತ ಗುಂಪುಗಳು ಪುನರಾವರ್ತನೆಯಾಗಿವೆ. ಮೊದಲನೆಯದು: {date} ರಂದು {amount}, {times} ಬಾರಿ.",
  "ledger.duplicateRefs":
    "{count} ಉಲ್ಲೇಖಗಳು ಒಂದಕ್ಕಿಂತ ಹೆಚ್ಚು ಬಾರಿ ಬಳಸಲಾಗಿವೆ. ಮೊದಲನೆಯದು: {ref}, {times} ಬಾರಿ.",
  "ledger.duplicateNote": "ಇದು ಕೇವಲ ಸೂಚನೆ. ಏನೂ ಸೇರಿಸಿಲ್ಲ ಅಥವಾ ತೆಗೆದಿಲ್ಲ.",
  "ledger.classificationNone":
    "ಕಳೆದ 180 ದಿನಗಳಲ್ಲಿ ಹಿಂದಿನ ವರ್ಗ ಸಿಗಲಿಲ್ಲ, ಆದ್ದರಿಂದ ಸಲಹೆ ಇಲ್ಲ.",
  "ledger.classification": "ಅತಿ ಹೆಚ್ಚು ಬಳಸಿದ ಹಿಂದಿನ ವರ್ಗ {category}, {count} ಬಾರಿ.",
  "ledger.classificationNext": " ಮುಂದೆ {category}, {count} ಬಾರಿ.",
  "ledger.classificationNote": " ಇದು ಕೇವಲ ಸಲಹೆ. ನೀವು ಬದಲಿಸಿದಾಗ ಮಾತ್ರ ವರ್ಗ ಬದಲಾಗುತ್ತದೆ.",
  "ledger.reconcileUnmatched": "{count} ಬ್ಯಾಂಕ್ ಸಾಲುಗಳು ಇನ್ನೂ ಹೊಂದಿಕೆಯಾಗಿಲ್ಲ, ಒಟ್ಟು {total}.",
  "ledger.reconcileMatched": "{count} ಸಾಲುಗಳು ಹೊಂದಿಕೆಯಾಗಿವೆ.",
  "ledger.reconcileEvidence":
    "{authoritative} ನಮೂದುಗಳಿಗೆ ಬ್ಯಾಂಕ್ ಸಾಕ್ಷ್ಯ ಇದೆ, {declared} ಕೇವಲ ಹಕ್ಕುಗಳು ಮತ್ತು {unverified} ಗೆ ಸಾಕ್ಷ್ಯ ಇಲ್ಲ.",
  "nav.reports": "ವರದಿಗಳು",
  "nav.customers": "ಗ್ರಾಹಕರು",
  "nav.suppliers": "ಪೂರೈಕೆದಾರರು",
  "nav.transactions": "ವಹಿವಾಟುಗಳು",
  "ledger.activity": "ಚಟುವಟಿಕೆ",
  "ledger.bankStatements": "ಬ್ಯಾಂಕ್ ಹೇಳಿಕೆಗಳು",
  "party.customers": "ಗ್ರಾಹಕ",
  "party.suppliers": "ಪೂರೈಕೆದಾರ",
};

const ML: Messages = {
  ...EN,
  "assistant.fallback":
    "വരുമാനം, ചെലവ്, ഉപഭോക്താക്കളുടെ കുടിശ്ശിക, വിതരണക്കാർക്ക് നൽകേണ്ടത്, ബാലൻസ്, പരിശോധന എന്നിവയിൽ ഞാൻ സഹായിക്കും. അതിൽ ഒന്ന് ചോദിക്കുക.",
  "assistant.unavailable": "ഇപ്പോൾ ലെഡ്ജർ വായിക്കാനായില്ല.",
  "assistant.answer.greeting": "നമസ്കാരം. കുടിശ്ശിക, വരുമാനം, ബാലൻസ് അല്ലെങ്കിൽ പരിശോധന ചോദിക്കുക.",
  "assistant.answer.prepare":
    "ഇത് രേഖപ്പെടുത്തേണ്ട എൻട്രിയായി മനസ്സിലാക്കി. ഇതുവരെ ഒന്നും സേവ് ചെയ്തിട്ടില്ല — തുറന്ന് പരിശോധിച്ച് സ്ഥിരീകരിക്കുക.",
  "assistant.answer.prepareAction": "പരിശോധിച്ച് സ്ഥിരീകരിക്കുക",
  "assistant.answer.partyNone": "നിങ്ങളുടെ ബിസിനസ് രേഖകളിൽ {name} കണ്ടെത്തിയില്ല.",
  "assistant.answer.partyAmbiguous":
    "{name} എന്ന പേരിൽ ഒന്നിലധികം പേരുണ്ട്: {names}. ആരെയാണ് ഉദ്ദേശിച്ചത്?",
  "assistant.answer.partyOwes": "ലെഡ്ജർ പ്രകാരം {name} നിങ്ങൾക്ക് {amount} നൽകണം.",
  "assistant.answer.partyOwed": "ലെഡ്ജർ പ്രകാരം നിങ്ങൾ {name} ന് {amount} നൽകണം.",
  "assistant.answer.partyAdvanceCustomer":
    "{name} നിങ്ങൾക്ക് ഒന്നും നൽകാനില്ല. അവരിൽ നിന്ന് {amount} അഡ്വാൻസ് ഉണ്ട്, അത് വരുമാനമല്ല.",
  "assistant.answer.partyAdvanceSupplier":
    "നിങ്ങൾ {name} ന് ഒന്നും നൽകാനില്ല. നിങ്ങൾ {amount} അഡ്വാൻസ് നൽകി, അത് ചെലവല്ല.",
  "assistant.answer.partySettled": "{name} ന്റെ അക്കൗണ്ട് തീർന്നു. ഇരുവശത്തും കുടിശ്ശികയില്ല.",
  "assistant.answer.partyNoEntries": "{name} യുമായി ഇതുവരെ എൻട്രികളില്ല.",
  "assistant.answer.partyNoVerified":
    "{name} ന്റെ {total} എൻട്രികളിൽ ഒന്നിനും ബാങ്ക് അല്ലെങ്കിൽ UPI പൊരുത്തപ്പെടുത്തിയ തെളിവില്ല. {declared} എണ്ണം മാത്രം പരിശോധനയ്ക്കായി കാത്തിരിക്കുന്ന അവകാശവാദങ്ങളാണ്.",
  "assistant.answer.partyVerified":
    "{name} നായി: {authoritative} എൻട്രികൾ ബാങ്ക് അല്ലെങ്കിൽ UPI രേഖയുമായി പൊരുത്തപ്പെട്ടു, {declared} തെളിവിനായി കാത്തിരിക്കുന്ന അവകാശവാദങ്ങൾ, {unverified} പരിശോധിക്കാത്തവ. {amount} പൊരുത്തപ്പെട്ട തെളിവുകൊണ്ട് പിന്തുണയ്ക്കുന്നു.",
  "assistant.answer.verifyNone": "ഈ മാസം ഇതുവരെ പോസ്റ്റ് ചെയ്ത എൻട്രികളില്ല.",
  "assistant.answer.verifyEvidence":
    "ഈ മാസം {total} എണ്ണത്തിൽ {verified} എൻട്രികൾ സ്റ്റേറ്റ്മെന്റുമായി പൊരുത്തപ്പെട്ടു, {declared} തെളിവിനായി കാത്തിരിക്കുന്ന അവകാശവാദങ്ങൾ, {unverified} പരിശോധിക്കാത്തവ. {amount} പൊരുത്തപ്പെട്ട തെളിവുകൊണ്ട് പിന്തുണയ്ക്കുന്നു.",
  "assistant.answer.receivableNone": "ഇപ്പോൾ ഉപഭോക്താക്കളിൽ കുടിശ്ശികയില്ല.",
  "assistant.answer.receivable": "ഉപഭോക്താക്കളിൽ നിന്ന് ആകെ {amount} ലഭിക്കാനുണ്ട്.",
  "assistant.answer.receivableTop": "ഏറ്റവും കൂടുതൽ {amount} {name} ൽ നിന്ന് ലഭിക്കാനുണ്ട്.",
  "assistant.answer.payableNone": "ഇപ്പോൾ വിതരണക്കാർക്ക് നൽകാനില്ല.",
  "assistant.answer.payable": "വിതരണക്കാർക്ക് ആകെ {amount} നൽകാനുണ്ട്.",
  "assistant.answer.payableTop": "ഏറ്റവും കൂടുതൽ {amount} {name} ന് നൽകാനുണ്ട്.",
  "assistant.answer.balances":
    "രേഖപ്പെടുത്തിയ ആകെ ബാലൻസ് {total}: ക്യാഷ് {cash}, ബാങ്ക് അല്ലെങ്കിൽ UPI യിൽ {bank}.",
  "ledger.emptyFlow":
    "{from} നും {to} നും ഇടയിൽ പോസ്റ്റ് ചെയ്ത എൻട്രികളില്ല, അതിനാൽ ആ കാലയളവിൽ കണക്കില്ല.",
  "ledger.received":
    "{range} ൽ ക്യാഷ് വരുമാനം {received}, ക്യാഷ് ചെലവ് {paid}. നെറ്റ് ക്യാഷ് {net}.{reversal}",
  "ledger.spent": "{range} ൽ ക്യാഷ് ചെലവ് {paid}, ക്യാഷ് വരുമാനം {received}.{reversal}",
  "ledger.profit":
    "{range} ൽ ലെഡ്ജർ പ്രകാരം വരുമാനം {income}, ചെലവ് {expenses}, അതിനാൽ ലാഭം {profit}.",
  "ledger.biggestNone": "{from} നും {to} നും ഇടയിൽ ചെലവ് രേഖപ്പെടുത്തിയിട്ടില്ല.",
  "ledger.biggest": "ഏറ്റവും വലിയ ചെലവ് {name} ന്റെ {amount} ആയിരുന്നു",
  "ledger.biggestSecond": ", പിന്നെ {name} ന്റെ {amount}.",
  "ledger.compare":
    "ഈ കാലയളവിൽ ക്യാഷ് വരുമാനം {received}, മുൻ കാലയളവിൽ {previous}. വ്യത്യാസം {change}.",
  "ledger.pendingNone": "ഇപ്പോൾ ബിൽ കുടിശ്ശികയില്ല.",
  "ledger.pending": "{count} ബില്ലുകൾ കുടിശ്ശികയാണ്, ആകെ {total}. അതിൽ {overdue} കാലാവധി കഴിഞ്ഞവയാണ്.",
  "ledger.summary":
    "{range} ൽ ക്യാഷ് വരുമാനം {received}, ക്യാഷ് ചെലവ് {paid}. ലാഭം {profit}. ഉപഭോക്താക്കളിൽ നിന്ന് {receivables} ലഭിക്കാനും വിതരണക്കാർക്ക് {payables} നൽകാനുമുണ്ട്.{balances}{reversal}",
  "ledger.summaryBalances": " രേഖപ്പെടുത്തിയ ബാലൻസ് {total}.",
  "ledger.reversal": " ഈ കാലയളവിൽ ഒരു റിവേഴ്സൽ ഉണ്ട്, അതിനാൽ കണക്ക് നെഗറ്റീവ് ആണ്.",
  "ledger.searchNone": "ഈ കാലയളവിലും ഫിൽട്ടറിലും പോസ്റ്റ് ചെയ്ത എൻട്രികളില്ല.",
  "ledger.searchHead": "{count} {word} കണ്ടെത്തി{more}.",
  "ledger.searchMore": " (കൂടുതൽ ഉണ്ട്)",
  "ledger.searchEntryOne": "എൻട്രി",
  "ledger.searchEntryMany": "എൻട്രികൾ",
  "ledger.mostRecent": " ഏറ്റവും പുതിയത്: {line}.",
  "ledger.unmatchedNone": "ഈ കാലയളവിൽ പൊരുത്തപ്പെടുത്താൻ കാത്തിരിക്കുന്ന ബാങ്ക് ലൈൻ ഇല്ല.",
  "ledger.unmatched":
    "{count} ബാങ്ക് ലൈനുകൾ പൊരുത്തപ്പെട്ടിട്ടില്ല{more}, ആകെ {total}. ഏറ്റവും പുതിയത്: {line}.",
  "ledger.duplicateNone":
    "കഴിഞ്ഞ 180 ദിവസത്തിൽ ഒരേ തുക, തീയതി, തരം അല്ലെങ്കിൽ വീണ്ടും ഉപയോഗിച്ച റഫറൻസ് കണ്ടെത്തിയില്ല.",
  "ledger.duplicateGroups":
    "ഒരേ ദിവസവും തരത്തിലും {count} തുക ഗ്രൂപ്പുകൾ ആവർത്തിച്ചു. ആദ്യത്തേത്: {date} ൽ {amount}, {times} തവണ.",
  "ledger.duplicateRefs":
    "{count} റഫറൻസുകൾ ഒന്നിലധികം തവണ ഉപയോഗിച്ചു. ആദ്യത്തേത്: {ref}, {times} തവണ.",
  "ledger.duplicateNote": "ഇത് ഒരു സൂചന മാത്രം. ഒന്നും ചേർത്തിട്ടില്ല അല്ലെങ്കിൽ നീക്കിയിട്ടില്ല.",
  "ledger.classificationNone":
    "കഴിഞ്ഞ 180 ദിവസത്തിൽ മുൻ വിഭാഗം കണ്ടെത്തിയില്ല, അതിനാൽ നിർദ്ദേശമില്ല.",
  "ledger.classification": "ഏറ്റവും കൂടുതൽ ഉപയോഗിച്ച മുൻ വിഭാഗം {category}, {count} തവണ.",
  "ledger.classificationNext": " പിന്നെ {category}, {count} തവണ.",
  "ledger.classificationNote": " ഇത് ഒരു നിർദ്ദേശം മാത്രം. നിങ്ങൾ മാറ്റുമ്പോൾ മാത്രം വിഭാഗം മാറും.",
  "ledger.reconcileUnmatched": "{count} ബാങ്ക് ലൈനുകൾ ഇതുവരെ പൊരുത്തപ്പെട്ടിട്ടില്ല, ആകെ {total}.",
  "ledger.reconcileMatched": "{count} ലൈനുകൾ പൊരുത്തപ്പെട്ടു.",
  "ledger.reconcileEvidence":
    "{authoritative} എൻട്രികൾക്ക് ബാങ്ക് തെളിവുണ്ട്, {declared} അവകാശവാദങ്ങൾ മാത്രം, {unverified} എണ്ണത്തിന് തെളിവില്ല.",
  "nav.reports": "റിപ്പോർട്ടുകൾ",
  "nav.customers": "ഉപഭോക്താക്കൾ",
  "nav.suppliers": "വിതരണക്കാർ",
  "nav.transactions": "ഇടപാടുകൾ",
  "ledger.activity": "പ്രവർത്തനം",
  "ledger.bankStatements": "ബാങ്ക് സ്റ്റേറ്റ്മെന്റുകൾ",
  "party.customers": "ഉപഭോക്താവ്",
  "party.suppliers": "വിതരണക്കാരൻ",
};

const MR: Messages = {
  ...EN,
  "assistant.fallback":
    "मी आय-खर्च, ग्राहकांची बाकी, पुरवठादारांना देय, शिल्लक आणि पडताळणीबद्दल मदत करू शकतो. यातील काही विचारा.",
  "assistant.unavailable": "आत्ता खातेवही वाचता आली नाही.",
  "assistant.answer.greeting": "नमस्कार. बाकी, आय, शिल्लक किंवा पडताळणीबद्दल विचारा.",
  "assistant.answer.prepare":
    "हे लिहिण्यासारखी नोंद समजले. अजून काहीही सेव्ह झाले नाही — उघडा, तपासा आणि पुष्टी करा.",
  "assistant.answer.prepareAction": "तपासा आणि पुष्टी करा",
  "assistant.answer.partyNone": "तुमच्या व्यवसायाच्या नोंदींमध्ये {name} सापडले नाही.",
  "assistant.answer.partyAmbiguous":
    "{name} शी जुळणारे एकापेक्षा जास्त लोक आहेत: {names}. तुमचा अर्थ कोण आहे?",
  "assistant.answer.partyOwes": "खातेवहीनुसार {name} कडून {amount} येणे आहे.",
  "assistant.answer.partyOwed": "खातेवहीनुसार तुम्हाला {name} ला {amount} देणे आहे.",
  "assistant.answer.partyAdvanceCustomer":
    "{name} कडून काही येणे नाही. त्यांच्याकडून {amount} आगाऊ आहे, जे उत्पन्न नाही.",
  "assistant.answer.partyAdvanceSupplier":
    "तुम्हाला {name} ला काही देणे नाही. तुम्ही {amount} आगाऊ दिले आहे, जे खर्च नाही.",
  "assistant.answer.partySettled": "{name} चे खाते निकट आहे. कोणत्याही बाजूने काही बाकी नाही.",
  "assistant.answer.partyNoEntries": "{name} सोबत अजून कोणतीही नोंद नाही.",
  "assistant.answer.partyNoVerified":
    "{name} च्या {total} नोंदींपैकी कोणतीही बँक किंवा UPI जुळणीचा पुरावा नाही. {declared} फक्त तपासणीच्या प्रतीक्षेत असलेले दावे आहेत.",
  "assistant.answer.partyVerified":
    "{name} साठी: {authoritative} नोंदी बँक किंवा UPI नोंदीशी जुळल्या आहेत, {declared} दावे पुराव्याच्या प्रतीक्षेत आहेत, आणि {unverified} असत्यापित आहेत. {amount} जुळलेल्या पुराव्याने समर्थित आहे.",
  "assistant.answer.verifyNone": "या महिन्यात अजून कोणतीही नोंद दाखल नाही.",
  "assistant.answer.verifyEvidence":
    "या महिन्यात {total} पैकी {verified} नोंदी विवरणाशी जुळल्या आहेत, {declared} दावे पुराव्याच्या प्रतीक्षेत आहेत, आणि {unverified} असत्यापित आहेत. {amount} जुळलेल्या पुराव्याने समर्थित आहे.",
  "assistant.answer.receivableNone": "आत्ता कोणत्याही ग्राहकाची बाकी नाही.",
  "assistant.answer.receivable": "ग्राहकांकडून एकूण {amount} येणे आहे.",
  "assistant.answer.receivableTop": "सर्वाधिक {amount} {name} कडून येणे आहे.",
  "assistant.answer.payableNone": "आत्ता कोणत्याही पुरवठादाराला देणे नाही.",
  "assistant.answer.payable": "पुरवठादारांना एकूण {amount} देणे आहे.",
  "assistant.answer.payableTop": "सर्वाधिक {amount} {name} ला देणे आहे.",
  "assistant.answer.balances":
    "नोंदवलेली एकूण शिल्लक {total}: {cash} रोख आणि {bank} बँक किंवा UPI खात्यात.",
  "ledger.emptyFlow":
    "{from} ते {to} दरम्यान कोणतीही नोंद दाखल नाही, त्यामुळे त्या कालावधीचा कोणताही आकडा नाही.",
  "ledger.received":
    "{range} मध्ये रोख आय {received} आणि रोख खर्च {paid} होता. निव्वळ रोख {net}.{reversal}",
  "ledger.spent": "{range} मध्ये रोख खर्च {paid} आणि रोख आय {received} होता.{reversal}",
  "ledger.profit":
    "{range} मध्ये खातेवहीनुसार आय {income} आणि खर्च {expenses} आहे, त्यामुळे नफा {profit} आहे.",
  "ledger.biggestNone": "{from} ते {to} दरम्यान कोणताही खर्च नोंदवलेला नाही.",
  "ledger.biggest": "सर्वात मोठा खर्च {name} चा {amount} होता",
  "ledger.biggestSecond": ", नंतर {name} चा {amount}.",
  "ledger.compare":
    "या कालावधीत रोख आय {received} आणि मागील कालावधीत {previous} होता. फरक {change} आहे.",
  "ledger.pendingNone": "आत्ता कोणतेही बिल बाकी नाही.",
  "ledger.pending": "{count} बिले बाकी आहेत, एकूण {total}. त्यापैकी {overdue} मुदतवाढलेली आहेत.",
  "ledger.summary":
    "{range} मध्ये रोख आय {received} आणि रोख खर्च {paid}. नफा {profit}. ग्राहकांकडून {receivables} येणे आणि पुरवठादारांना {payables} देणे आहे.{balances}{reversal}",
  "ledger.summaryBalances": " नोंदवलेली शिल्लक {total} आहे.",
  "ledger.reversal": " या कालावधीत एक रिव्हर्सल आहे, त्यामुळे आकडा ऋण आहे.",
  "ledger.searchNone": "या कालावधीत आणि फिल्टरमध्ये कोणतीही नोंद सापडली नाही.",
  "ledger.searchHead": "{count} {word} सापडल्या{more}.",
  "ledger.searchMore": " (अधिक आहेत)",
  "ledger.searchEntryOne": "नोंद",
  "ledger.searchEntryMany": "नोंदी",
  "ledger.mostRecent": " सर्वात नवीन: {line}.",
  "ledger.unmatchedNone": "या कालावधीत जुळवण्याच्या प्रतीक्षेत बँक ओळ नाही.",
  "ledger.unmatched":
    "{count} बँक ओळी जुळल्या नाहीत{more}, एकूण {total}. सर्वात नवीन: {line}.",
  "ledger.duplicateNone":
    "गेल्या 180 दिवसांत समान रक्कम, तारीख आणि प्रकार किंवा पुन्हा वापरलेला संदर्भ सापडला नाही.",
  "ledger.duplicateGroups":
    "एकाच दिवशी आणि प्रकारात {count} रक्कम गट पुनरावृत्त झाले. पहिला: {date} रोजी {amount}, {times} वेळा.",
  "ledger.duplicateRefs":
    "{count} संदर्भ एकापेक्षा जास्त वेळा वापरले. पहिला: {ref}, {times} वेळा.",
  "ledger.duplicateNote": "हा फक्त संकेत आहे. काहीही जोडले किंवा काढले नाही.",
  "ledger.classificationNone":
    "गेल्या 180 दिवसांत जुनी श्रेणी सापडली नाही, त्यामुळे सूचना नाही.",
  "ledger.classification": "सर्वाधिक वापरलेली जुनी श्रेणी {category}, {count} वेळा.",
  "ledger.classificationNext": " नंतर {category}, {count} वेळा.",
  "ledger.classificationNote": " ही फक्त सूचना आहे. तुम्ही बदलल्याशिवाय श्रेणी बदलणार नाही.",
  "ledger.reconcileUnmatched": "{count} बँक ओळी अजून जुळल्या नाहीत, एकूण {total}.",
  "ledger.reconcileMatched": "{count} ओळी जुळल्या आहेत.",
  "ledger.reconcileEvidence":
    "{authoritative} नोंदींना बँक पुरावा आहे, {declared} फक्त दावे आहेत आणि {unverified} ना पुरावा नाही.",
  "nav.reports": "अहवाल",
  "nav.customers": "ग्राहक",
  "nav.suppliers": "पुरवठादार",
  "nav.transactions": "व्यवहार",
  "ledger.activity": "हालचाल",
  "ledger.bankStatements": "बँक विवरण",
  "party.customers": "ग्राहक",
  "party.suppliers": "पुरवठादार",
};

const OR: Messages = {
  ...EN,
  "assistant.fallback":
    "ମୁଁ ଆୟ-ଖର୍ଚ୍ଚ, ଗ୍ରାହକଙ୍କ ବାକି, ଯୋଗାଣକାରୀଙ୍କୁ ଦେୟ, ବାଲାନ୍ସ ଓ ଯାଞ୍ଚ ବିଷୟରେ ସାହାଯ୍ୟ କରିପାରେ। ଏଥିରୁ ଗୋଟିଏ ପଚାରନ୍ତୁ।",
  "assistant.unavailable": "ଏବେ ଖତିଆନ ପଢ଼ାଗଲା ନାହିଁ।",
  "assistant.answer.greeting": "ନମସ୍କାର। ବାକି, ଆୟ, ବାଲାନ୍ସ କିମ୍ବା ଯାଞ୍ଚ ବିଷୟରେ ପଚାରନ୍ତୁ।",
  "assistant.answer.prepare":
    "ଏହାକୁ ଲେଖିବା ଭଳି ଏଣ୍ଟ୍ରି ଭାବରେ ବୁଝିଲି। ଏବେ କିଛି ସେଭ୍ ହୋଇନାହିଁ — ଖୋଲନ୍ତୁ, ଯାଞ୍ଚ କରନ୍ତୁ ଓ ନିଶ୍ଚିତ କରନ୍ତୁ।",
  "assistant.answer.prepareAction": "ଯାଞ୍ଚ କରନ୍ତୁ ଓ ନିଶ୍ଚିତ କରନ୍ତୁ",
  "assistant.answer.partyNone": "ଆପଣଙ୍କ ବ୍ୟବସାୟ ରେକର୍ଡରେ {name} ମିଳିଲା ନାହିଁ।",
  "assistant.answer.partyAmbiguous":
    "{name} ସହ ମେଳ ଖାଉଥିବା ଏକାଧିକ ଲୋକ ଅଛନ୍ତି: {names}। କାହାକୁ ବୁଝାଉଛନ୍ତି?",
  "assistant.answer.partyOwes": "ଖତିଆନ ଅନୁସାରେ {name} ଆପଣଙ୍କୁ {amount} ଦେବାକୁ ବାକି ଅଛି।",
  "assistant.answer.partyOwed": "ଖତିଆନ ଅନୁସାରେ ଆପଣ {name} କୁ {amount} ଦେବାକୁ ବାକି ଅଛି।",
  "assistant.answer.partyAdvanceCustomer":
    "{name} ଆପଣଙ୍କୁ କିଛି ଦେବାକୁ ବାକି ନାହିଁ। ସେମାନଙ୍କଠାରୁ {amount} ଅଗ୍ରିମ ଅଛି, ଯାହା ଆୟ ନୁହେଁ।",
  "assistant.answer.partyAdvanceSupplier":
    "ଆପଣ {name} କୁ କିଛି ଦେବାକୁ ବାକି ନାହିଁ। ଆପଣ {amount} ଅଗ୍ରିମ ଦେଇଛନ୍ତି, ଯାହା ଖର୍ଚ୍ଚ ନୁହେଁ।",
  "assistant.answer.partySettled": "{name} ର ହିସାବ ମିଟିଗଲା। କୌଣସି ପଟୁ ବାକି ନାହିଁ।",
  "assistant.answer.partyNoEntries": "{name} ସହ ଏବେ କୌଣସି ଏଣ୍ଟ୍ରି ନାହିଁ।",
  "assistant.answer.partyNoVerified":
    "{name} ର {total} ଏଣ୍ଟ୍ରି ମଧ୍ୟରୁ କୌଣସିଟିର ବ୍ୟାଙ୍କ କିମ୍ବା UPI ମେଳ ପ୍ରମାଣ ନାହିଁ। {declared} କେବଳ ଯାଞ୍ଚ ଅପେକ୍ଷାରେ ଥିବା ଦାବି।",
  "assistant.answer.partyVerified":
    "{name} ପାଇଁ: {authoritative} ଏଣ୍ଟ୍ରି ବ୍ୟାଙ୍କ କିମ୍ବା UPI ରେକର୍ଡ ସହ ମେଳ ଖାଇଛି, {declared} ଦାବି ପ୍ରମାଣ ଅପେକ୍ଷାରେ, ଏବଂ {unverified} ଯାଞ୍ଚ ହୋଇନାହିଁ। {amount} ମେଳ ପ୍ରମାଣରେ ସମର୍ଥିତ।",
  "assistant.answer.verifyNone": "ଏହି ମାସରେ ଏବେ କୌଣସି ପୋଷ୍ଟ ଏଣ୍ଟ୍ରି ନାହିଁ।",
  "assistant.answer.verifyEvidence":
    "ଏହି ମାସରେ {total} ମଧ୍ୟରୁ {verified} ଏଣ୍ଟ୍ରି ବିବରଣୀ ସହ ମେଳ ଖାଇଛି, {declared} ଦାବି ପ୍ରମାଣ ଅପେକ୍ଷାରେ, ଏବଂ {unverified} ଯାଞ୍ଚ ହୋଇନାହିଁ। {amount} ମେଳ ପ୍ରମାଣରେ ସମର୍ଥିତ।",
  "assistant.answer.receivableNone": "ଏବେ କୌଣସି ଗ୍ରାହକଙ୍କ ବାକି ନାହିଁ।",
  "assistant.answer.receivable": "ଗ୍ରାହକଙ୍କଠାରୁ ମୋଟ {amount} ପାଇବାକୁ ଅଛି।",
  "assistant.answer.receivableTop": "ସର୍ବାଧିକ {amount} {name} ଠାରୁ ପାଇବାକୁ ଅଛି।",
  "assistant.answer.payableNone": "ଏବେ କୌଣସି ଯୋଗାଣକାରୀଙ୍କୁ ଦେବାକୁ ନାହିଁ।",
  "assistant.answer.payable": "ଯୋଗାଣକାରୀଙ୍କୁ ମୋଟ {amount} ଦେବାକୁ ଅଛି।",
  "assistant.answer.payableTop": "ସର୍ବାଧିକ {amount} {name} କୁ ଦେବାକୁ ଅଛି।",
  "assistant.answer.balances":
    "ଦାଖଲ ମୋଟ ବାଲାନ୍ସ {total}: ନଗଦ {cash} ଏବଂ ବ୍ୟାଙ୍କ କିମ୍ବା UPI ରେ {bank}।",
  "ledger.emptyFlow":
    "{from} ରୁ {to} ମଧ୍ୟରେ କୌଣସି ପୋଷ୍ଟ ଏଣ୍ଟ୍ରି ନାହିଁ, ତେଣୁ ସେହି ସମୟର କୌଣସି ସଂଖ୍ୟା ନାହିଁ।",
  "ledger.received":
    "{range} ରେ ନଗଦ ଆୟ {received} ଏବଂ ନଗଦ ଖର୍ଚ୍ଚ {paid}। ନିଟ୍ ନଗଦ {net}।{reversal}",
  "ledger.spent": "{range} ରେ ନଗଦ ଖର୍ଚ୍ଚ {paid} ଏବଂ ନଗଦ ଆୟ {received}।{reversal}",
  "ledger.profit":
    "{range} ରେ ଖତିଆନ ଅନୁସାରେ ଆୟ {income} ଓ ଖର୍ଚ୍ଚ {expenses}, ତେଣୁ ଲାଭ {profit}।",
  "ledger.biggestNone": "{from} ରୁ {to} ମଧ୍ୟରେ କୌଣସି ଖର୍ଚ୍ଚ ଦାଖଲ ହୋଇନାହିଁ।",
  "ledger.biggest": "ସବୁଠାରୁ ବଡ଼ ଖର୍ଚ୍ଚ {name} ର {amount} ଥିଲା",
  "ledger.biggestSecond": ", ତାପରେ {name} ର {amount}।",
  "ledger.compare":
    "ଏହି ସମୟରେ ନଗଦ ଆୟ {received}, ପୂର୍ବ ସମୟରେ {previous}। ପାର୍ଥକ୍ୟ {change}।",
  "ledger.pendingNone": "ଏବେ କୌଣସି ବିଲ୍ ବାକି ନାହିଁ।",
  "ledger.pending": "{count} ବିଲ୍ ବାକି ଅଛି, ମୋଟ {total}। ସେଥିରୁ {overdue} ମିଆଦ ପାର ହୋଇଛି।",
  "ledger.summary":
    "{range} ରେ ନଗଦ ଆୟ {received} ଓ ନଗଦ ଖର୍ଚ୍ଚ {paid}। ଲାଭ {profit}। ଗ୍ରାହକଙ୍କଠାରୁ {receivables} ପାଇବାକୁ ଓ ଯୋଗାଣକାରୀଙ୍କୁ {payables} ଦେବାକୁ ଅଛି।{balances}{reversal}",
  "ledger.summaryBalances": " ଦାଖଲ ବାଲାନ୍ସ {total}।",
  "ledger.reversal": " ଏହି ସମୟରେ ଗୋଟିଏ ରିଭର୍ସାଲ ଅଛି, ତେଣୁ ସଂଖ୍ୟାଟି ଋଣାତ୍ମକ।",
  "ledger.searchNone": "ଏହି ସମୟ ଓ ଫିଲ୍ଟରରେ କୌଣସି ପୋଷ୍ଟ ଏଣ୍ଟ୍ରି ମିଳିଲା ନାହିଁ।",
  "ledger.searchHead": "{count} {word} ମିଳିଲା{more}।",
  "ledger.searchMore": " (ଆଉ ଅଛି)",
  "ledger.searchEntryOne": "ଏଣ୍ଟ୍ରି",
  "ledger.searchEntryMany": "ଏଣ୍ଟ୍ରି",
  "ledger.mostRecent": " ସବୁଠାରୁ ନୂଆ: {line}।",
  "ledger.unmatchedNone": "ଏହି ସମୟରେ ମେଳ କରିବାକୁ ଥିବା ବ୍ୟାଙ୍କ ଲାଇନ୍ ନାହିଁ।",
  "ledger.unmatched":
    "{count} ବ୍ୟାଙ୍କ ଲାଇନ୍ ମେଳ ହୋଇନାହିଁ{more}, ମୋଟ {total}। ସବୁଠାରୁ ନୂଆ: {line}।",
  "ledger.duplicateNone":
    "ଶେଷ 180 ଦିନରେ ସମାନ ରାଶି, ତାରିଖ ଓ ପ୍ରକାର କିମ୍ବା ପୁନଃ ବ୍ୟବହୃତ ସନ୍ଦର୍ଭ ମିଳିଲା ନାହିଁ।",
  "ledger.duplicateGroups":
    "ଏକ ଦିନ ଓ ପ୍ରକାରରେ {count} ରାଶି ଗୋଷ୍ଠୀ ପୁନରାବୃତ୍ତି ହୋଇଛି। ପ୍ରଥମଟି: {date} ରେ {amount}, {times} ଥର।",
  "ledger.duplicateRefs":
    "{count} ସନ୍ଦର୍ଭ ଏକାଧିକ ଥର ବ୍ୟବହୃତ ହୋଇଛି। ପ୍ରଥମଟି: {ref}, {times} ଥର।",
  "ledger.duplicateNote": "ଏହା କେବଳ ସଙ୍କେତ। କିଛି ମିଳାଯାଇ ନାହିଁ କିମ୍ବା ହଟାଯାଇ ନାହିଁ।",
  "ledger.classificationNone":
    "ଶେଷ 180 ଦିନରେ ପୂର୍ବ ଶ୍ରେଣୀ ମିଳିଲା ନାହିଁ, ତେଣୁ ପରାମର୍ଶ ନାହିଁ।",
  "ledger.classification": "ସର୍ବାଧିକ ବ୍ୟବହୃତ ପୂର୍ବ ଶ୍ରେଣୀ {category}, {count} ଥର।",
  "ledger.classificationNext": " ତାପରେ {category}, {count} ଥର।",
  "ledger.classificationNote": " ଏହା କେବଳ ପରାମର୍ଶ। ଆପଣ ବଦଳାଇଲେ ହିଁ ଶ୍ରେଣୀ ବଦଳିବ।",
  "ledger.reconcileUnmatched": "{count} ବ୍ୟାଙ୍କ ଲାଇନ୍ ଏବେ ମେଳ ହୋଇନାହିଁ, ମୋଟ {total}।",
  "ledger.reconcileMatched": "{count} ଲାଇନ୍ ମେଳ ହୋଇଛି।",
  "ledger.reconcileEvidence":
    "{authoritative} ଏଣ୍ଟ୍ରିର ବ୍ୟାଙ୍କ ପ୍ରମାଣ ଅଛି, {declared} କେବଳ ଦାବି ଏବଂ {unverified} ର ପ୍ରମାଣ ନାହିଁ।",
  "nav.reports": "ରିପୋର୍ଟ",
  "nav.customers": "ଗ୍ରାହକ",
  "nav.suppliers": "ଯୋଗାଣକାରୀ",
  "nav.transactions": "କାରବାର",
  "ledger.activity": "କାର୍ଯ୍ୟକଳାପ",
  "ledger.bankStatements": "ବ୍ୟାଙ୍କ ବିବରଣୀ",
  "party.customers": "ଗ୍ରାହକ",
  "party.suppliers": "ଯୋଗାଣକାରୀ",
};

const PA: Messages = {
  ...EN,
  "assistant.fallback":
    "ਮੈਂ ਆਮਦਨ-ਖਰਚ, ਗਾਹਕਾਂ ਦੀ ਬਾਕੀ, ਸਪਲਾਇਰਾਂ ਨੂੰ ਦੇਣਾ, ਬੈਲੰਸ ਅਤੇ ਜਾਂਚ ਬਾਰੇ ਮਦਦ ਕਰ ਸਕਦਾ ਹਾਂ। ਇਨ੍ਹਾਂ ਵਿੱਚੋਂ ਕੁਝ ਪੁੱਛੋ।",
  "assistant.unavailable": "ਹੁਣ ਖਾਤਾ-ਕਿਤਾਬ ਪੜ੍ਹੀ ਨਹੀਂ ਜਾ ਸਕੀ।",
  "assistant.answer.greeting": "ਨਮਸਕਾਰ। ਬਾਕੀ, ਆਮਦਨ, ਬੈਲੰਸ ਜਾਂ ਜਾਂਚ ਬਾਰੇ ਪੁੱਛੋ।",
  "assistant.answer.prepare":
    "ਇਸ ਨੂੰ ਲਿਖਣ ਵਾਲੀ ਐਂਟਰੀ ਸਮਝਿਆ। ਹਾਲੇ ਕੁਝ ਵੀ ਸੇਵ ਨਹੀਂ ਹੋਇਆ — ਖੋਲ੍ਹੋ, ਜਾਂਚੋ ਅਤੇ ਪੁਸ਼ਟੀ ਕਰੋ।",
  "assistant.answer.prepareAction": "ਜਾਂਚੋ ਅਤੇ ਪੁਸ਼ਟੀ ਕਰੋ",
  "assistant.answer.partyNone": "ਤੁਹਾਡੇ ਕਾਰੋਬਾਰ ਦੇ ਰਿਕਾਰਡ ਵਿੱਚ {name} ਨਹੀਂ ਮਿਲਿਆ।",
  "assistant.answer.partyAmbiguous":
    "{name} ਨਾਲ ਮਿਲਦੇ ਇੱਕ ਤੋਂ ਵੱਧ ਲੋਕ ਹਨ: {names}. ਤੁਹਾਡਾ ਮਤਲਬ ਕੌਣ ਹੈ?",
  "assistant.answer.partyOwes": "ਖਾਤਾ-ਕਿਤਾਬ ਅਨੁਸਾਰ {name} ਤੁਹਾਨੂੰ {amount} ਦੇਣਾ ਬਾਕੀ ਹੈ।",
  "assistant.answer.partyOwed": "ਖਾਤਾ-ਕਿਤਾਬ ਅਨੁਸਾਰ ਤੁਹਾਨੂੰ {name} ਨੂੰ {amount} ਦੇਣਾ ਬਾਕੀ ਹੈ।",
  "assistant.answer.partyAdvanceCustomer":
    "{name} ਤੁਹਾਨੂੰ ਕੁਝ ਦੇਣਾ ਬਾਕੀ ਨਹੀਂ। ਉਨ੍ਹਾਂ ਤੋਂ {amount} ਅਗਾਊਂ ਹੈ, ਜੋ ਆਮਦਨ ਨਹੀਂ।",
  "assistant.answer.partyAdvanceSupplier":
    "ਤੁਹਾਨੂੰ {name} ਨੂੰ ਕੁਝ ਦੇਣਾ ਬਾਕੀ ਨਹੀਂ। ਤੁਸੀਂ {amount} ਅਗਾਊਂ ਦਿੱਤਾ ਹੈ, ਜੋ ਖਰਚ ਨਹੀਂ।",
  "assistant.answer.partySettled": "{name} ਦਾ ਖਾਤਾ ਸੈਟਲ ਹੈ। ਕਿਸੇ ਵੀ ਪਾਸੇ ਬਾਕੀ ਨਹੀਂ।",
  "assistant.answer.partyNoEntries": "{name} ਨਾਲ ਹਾਲੇ ਕੋਈ ਐਂਟਰੀ ਨਹੀਂ।",
  "assistant.answer.partyNoVerified":
    "{name} ਦੀਆਂ {total} ਐਂਟਰੀਆਂ ਵਿੱਚੋਂ ਕਿਸੇ ਦਾ ਵੀ ਬੈਂਕ ਜਾਂ UPI ਮਿਲਾਨ ਦਾ ਸਬੂਤ ਨਹੀਂ। {declared} ਸਿਰਫ਼ ਜਾਂਚ ਦੀ ਉਡੀਕ ਵਿੱਚ ਦਾਅਵੇ ਹਨ।",
  "assistant.answer.partyVerified":
    "{name} ਲਈ: {authoritative} ਐਂਟਰੀਆਂ ਬੈਂਕ ਜਾਂ UPI ਰਿਕਾਰਡ ਨਾਲ ਮਿਲੀਆਂ ਹਨ, {declared} ਦਾਅਵੇ ਸਬੂਤ ਦੀ ਉਡੀਕ ਵਿੱਚ ਹਨ, ਅਤੇ {unverified} ਅਣਜਾਂਚੀਆਂ ਹਨ। {amount} ਮਿਲੇ ਸਬੂਤ ਨਾਲ ਸਮਰਥਿਤ ਹੈ।",
  "assistant.answer.verifyNone": "ਇਸ ਮਹੀਨੇ ਹਾਲੇ ਕੋਈ ਪੋਸਟ ਐਂਟਰੀ ਨਹੀਂ।",
  "assistant.answer.verifyEvidence":
    "ਇਸ ਮਹੀਨੇ {total} ਵਿੱਚੋਂ {verified} ਐਂਟਰੀਆਂ ਸਟੇਟਮੈਂਟ ਨਾਲ ਮਿਲੀਆਂ ਹਨ, {declared} ਦਾਅਵੇ ਸਬੂਤ ਦੀ ਉਡੀਕ ਵਿੱਚ ਹਨ, ਅਤੇ {unverified} ਅਣਜਾਂਚੀਆਂ ਹਨ। {amount} ਮਿਲੇ ਸਬੂਤ ਨਾਲ ਸਮਰਥਿਤ ਹੈ।",
  "assistant.answer.receivableNone": "ਹੁਣ ਕਿਸੇ ਗਾਹਕ ਦੀ ਬਾਕੀ ਨਹੀਂ।",
  "assistant.answer.receivable": "ਗਾਹਕਾਂ ਤੋਂ ਕੁੱਲ {amount} ਲੈਣਾ ਹੈ।",
  "assistant.answer.receivableTop": "ਸਭ ਤੋਂ ਵੱਧ {amount} {name} ਤੋਂ ਲੈਣਾ ਹੈ।",
  "assistant.answer.payableNone": "ਹੁਣ ਕਿਸੇ ਸਪਲਾਇਰ ਨੂੰ ਦੇਣਾ ਨਹੀਂ।",
  "assistant.answer.payable": "ਸਪਲਾਇਰਾਂ ਨੂੰ ਕੁੱਲ {amount} ਦੇਣਾ ਹੈ।",
  "assistant.answer.payableTop": "ਸਭ ਤੋਂ ਵੱਧ {amount} {name} ਨੂੰ ਦੇਣਾ ਹੈ।",
  "assistant.answer.balances":
    "ਦਰਜ ਕੁੱਲ ਬੈਲੰਸ {total}: ਨਕਦ {cash} ਅਤੇ ਬੈਂਕ ਜਾਂ UPI ਵਿੱਚ {bank}।",
  "ledger.emptyFlow":
    "{from} ਤੋਂ {to} ਵਿਚਕਾਰ ਕੋਈ ਪੋਸਟ ਐਂਟਰੀ ਨਹੀਂ, ਇਸ ਲਈ ਉਸ ਸਮੇਂ ਦਾ ਕੋਈ ਅੰਕੜਾ ਨਹੀਂ।",
  "ledger.received":
    "{range} ਵਿੱਚ ਨਕਦ ਆਮਦਨ {received} ਅਤੇ ਨਕਦ ਖਰਚ {paid} ਰਿਹਾ। ਸ਼ੁੱਧ ਨਕਦ {net}.{reversal}",
  "ledger.spent": "{range} ਵਿੱਚ ਨਕਦ ਖਰਚ {paid} ਅਤੇ ਨਕਦ ਆਮਦਨ {received} ਰਹੀ।{reversal}",
  "ledger.profit":
    "{range} ਵਿੱਚ ਖਾਤਾ-ਕਿਤਾਬ ਅਨੁਸਾਰ ਆਮਦਨ {income} ਅਤੇ ਖਰਚ {expenses} ਹੈ, ਇਸ ਲਈ ਮੁਨਾਫਾ {profit} ਹੈ।",
  "ledger.biggestNone": "{from} ਤੋਂ {to} ਵਿਚਕਾਰ ਕੋਈ ਖਰਚ ਦਰਜ ਨਹੀਂ।",
  "ledger.biggest": "ਸਭ ਤੋਂ ਵੱਡਾ ਖਰਚ {name} ਦਾ {amount} ਸੀ",
  "ledger.biggestSecond": ", ਫਿਰ {name} ਦਾ {amount}।",
  "ledger.compare":
    "ਇਸ ਸਮੇਂ ਨਕਦ ਆਮਦਨ {received} ਅਤੇ ਪਿਛਲੇ ਸਮੇਂ {previous} ਰਹੀ। ਫ਼ਰਕ {change} ਹੈ।",
  "ledger.pendingNone": "ਹੁਣ ਕੋਈ ਬਿੱਲ ਬਾਕੀ ਨਹੀਂ।",
  "ledger.pending": "{count} ਬਿੱਲ ਬਾਕੀ ਹਨ, ਕੁੱਲ {total}. ਇਨ੍ਹਾਂ ਵਿੱਚੋਂ {overdue} ਮਿਆਦ ਪੁੱਗੇ ਹਨ।",
  "ledger.summary":
    "{range} ਵਿੱਚ ਨਕਦ ਆਮਦਨ {received} ਅਤੇ ਨਕਦ ਖਰਚ {paid}. ਮੁਨਾਫਾ {profit}. ਗਾਹਕਾਂ ਤੋਂ {receivables} ਲੈਣਾ ਅਤੇ ਸਪਲਾਇਰਾਂ ਨੂੰ {payables} ਦੇਣਾ ਹੈ।{balances}{reversal}",
  "ledger.summaryBalances": " ਦਰਜ ਬੈਲੰਸ {total} ਹੈ।",
  "ledger.reversal": " ਇਸ ਸਮੇਂ ਇੱਕ ਰਿਵਰਸਲ ਸ਼ਾਮਲ ਹੈ, ਇਸ ਲਈ ਅੰਕੜਾ ਰਿਣਾਤਮਕ ਹੈ।",
  "ledger.searchNone": "ਇਸ ਸਮੇਂ ਅਤੇ ਫਿਲਟਰ ਵਿੱਚ ਕੋਈ ਪੋਸਟ ਐਂਟਰੀ ਨਹੀਂ ਮਿਲੀ।",
  "ledger.searchHead": "{count} {word} ਮਿਲੀਆਂ{more}.",
  "ledger.searchMore": " (ਹੋਰ ਵੀ ਹਨ)",
  "ledger.searchEntryOne": "ਐਂਟਰੀ",
  "ledger.searchEntryMany": "ਐਂਟਰੀਆਂ",
  "ledger.mostRecent": " ਸਭ ਤੋਂ ਨਵੀਂ: {line}.",
  "ledger.unmatchedNone": "ਇਸ ਸਮੇਂ ਮਿਲਾਉਣ ਦੀ ਉਡੀਕ ਵਿੱਚ ਕੋਈ ਬੈਂਕ ਲਾਈਨ ਨਹੀਂ।",
  "ledger.unmatched":
    "{count} ਬੈਂਕ ਲਾਈਨਾਂ ਨਹੀਂ ਮਿਲੀਆਂ{more}, ਕੁੱਲ {total}. ਸਭ ਤੋਂ ਨਵੀਂ: {line}.",
  "ledger.duplicateNone":
    "ਪਿਛਲੇ 180 ਦਿਨਾਂ ਵਿੱਚ ਇੱਕੋ ਰਕਮ, ਤਾਰੀਖ ਅਤੇ ਕਿਸਮ ਜਾਂ ਦੁਬਾਰਾ ਵਰਤਿਆ ਸੰਦਰਭ ਨਹੀਂ ਮਿਲਿਆ।",
  "ledger.duplicateGroups":
    "ਇੱਕੋ ਦਿਨ ਅਤੇ ਕਿਸਮ ਵਿੱਚ {count} ਰਕਮ ਸਮੂਹ ਦੁਹਰਾਏ ਗਏ। ਪਹਿਲਾ: {date} ਨੂੰ {amount}, {times} ਵਾਰ।",
  "ledger.duplicateRefs":
    "{count} ਸੰਦਰਭ ਇੱਕ ਤੋਂ ਵੱਧ ਵਾਰ ਵਰਤੇ ਗਏ। ਪਹਿਲਾ: {ref}, {times} ਵਾਰ।",
  "ledger.duplicateNote": "ਇਹ ਸਿਰਫ਼ ਸੰਕੇਤ ਹੈ। ਕੁਝ ਵੀ ਮਿਲਾਇਆ ਜਾਂ ਹਟਾਇਆ ਨਹੀਂ ਗਿਆ।",
  "ledger.classificationNone":
    "ਪਿਛਲੇ 180 ਦਿਨਾਂ ਵਿੱਚ ਪੁਰਾਣੀ ਸ਼੍ਰੇਣੀ ਨਹੀਂ ਮਿਲੀ, ਇਸ ਲਈ ਸੁਝਾਅ ਨਹੀਂ।",
  "ledger.classification": "ਸਭ ਤੋਂ ਵੱਧ ਵਰਤੀ ਪੁਰਾਣੀ ਸ਼੍ਰੇਣੀ {category}, {count} ਵਾਰ।",
  "ledger.classificationNext": " ਫਿਰ {category}, {count} ਵਾਰ।",
  "ledger.classificationNote": " ਇਹ ਸਿਰਫ਼ ਸੁਝਾਅ ਹੈ। ਤੁਸੀਂ ਬਦਲੋ ਤਾਂ ਹੀ ਸ਼੍ਰੇਣੀ ਬਦਲੇਗੀ।",
  "ledger.reconcileUnmatched": "{count} ਬੈਂਕ ਲਾਈਨਾਂ ਹਾਲੇ ਨਹੀਂ ਮਿਲੀਆਂ, ਕੁੱਲ {total}।",
  "ledger.reconcileMatched": "{count} ਲਾਈਨਾਂ ਮਿਲ ਗਈਆਂ ਹਨ।",
  "ledger.reconcileEvidence":
    "{authoritative} ਐਂਟਰੀਆਂ ਕੋਲ ਬੈਂਕ ਸਬੂਤ ਹੈ, {declared} ਸਿਰਫ਼ ਦਾਅਵੇ ਹਨ ਅਤੇ {unverified} ਕੋਲ ਸਬੂਤ ਨਹੀਂ।",
  "nav.reports": "ਰਿਪੋਰਟਾਂ",
  "nav.customers": "ਗਾਹਕ",
  "nav.suppliers": "ਸਪਲਾਇਰ",
  "nav.transactions": "ਲੈਣ-ਦੇਣ",
  "ledger.activity": "ਗਤੀਵਿਧੀ",
  "ledger.bankStatements": "ਬੈਂਕ ਸਟੇਟਮੈਂਟ",
  "party.customers": "ਗਾਹਕ",
  "party.suppliers": "ਸਪਲਾਇਰ",
};

const TA: Messages = {
  ...EN,
  "assistant.fallback":
    "வரவு-செலவு, வாடிக்கையாளர் நிலுவை, சப்ளையருக்கு செலுத்த வேண்டியது, இருப்பு மற்றும் சரிபார்ப்பு பற்றி உதவ முடியும். இவற்றில் ஒன்றைக் கேளுங்கள்.",
  "assistant.unavailable": "இப்போது கணக்குப் புத்தகத்தைப் படிக்க முடியவில்லை.",
  "assistant.answer.greeting": "வணக்கம். நிலுவை, வரவு, இருப்பு அல்லது சரிபார்ப்பு பற்றி கேளுங்கள்.",
  "assistant.answer.prepare":
    "இதைப் பதிவு செய்ய வேண்டிய பதிவாகப் புரிந்துகொண்டேன். இன்னும் எதுவும் சேமிக்கப்படவில்லை — திறந்து, சரிபார்த்து, உறுதிப்படுத்துங்கள்.",
  "assistant.answer.prepareAction": "சரிபார்த்து உறுதிப்படுத்துங்கள்",
  "assistant.answer.partyNone": "உங்கள் தொழில் பதிவுகளில் {name} கிடைக்கவில்லை.",
  "assistant.answer.partyAmbiguous":
    "{name} என்ற பெயரில் ஒன்றுக்கு மேற்பட்டவர்கள் உள்ளனர்: {names}. யாரைக் குறிப்பிடுகிறீர்கள்?",
  "assistant.answer.partyOwes": "கணக்குப்படி {name} உங்களுக்கு {amount} தர வேண்டியுள்ளது.",
  "assistant.answer.partyOwed": "கணக்குப்படி நீங்கள் {name} க்கு {amount} தர வேண்டியுள்ளது.",
  "assistant.answer.partyAdvanceCustomer":
    "{name} உங்களுக்கு எதுவும் தர வேண்டியதில்லை. அவர்களிடம் {amount} முன்பணம் உள்ளது, அது வருமானம் அல்ல.",
  "assistant.answer.partyAdvanceSupplier":
    "நீங்கள் {name} க்கு எதுவும் தர வேண்டியதில்லை. நீங்கள் {amount} முன்பணம் செலுத்தியுள்ளீர்கள், அது செலவு அல்ல.",
  "assistant.answer.partySettled": "{name} கணக்கு தீர்ந்துவிட்டது. எந்தப் பக்கமும் நிலுவை இல்லை.",
  "assistant.answer.partyNoEntries": "{name} உடன் இன்னும் பதிவுகள் இல்லை.",
  "assistant.answer.partyNoVerified":
    "{name} இன் {total} பதிவுகளில் எதற்கும் வங்கி அல்லது UPI பொருத்தப்பட்ட சான்று இல்லை. {declared} மட்டுமே சரிபார்ப்புக்காகக் காத்திருக்கும் கூற்றுகள்.",
  "assistant.answer.partyVerified":
    "{name} க்கு: {authoritative} பதிவுகள் வங்கி அல்லது UPI பதிவுடன் பொருத்தப்பட்டுள்ளன, {declared} கூற்றுகள் சான்றுக்காகக் காத்திருக்கின்றன, {unverified} சரிபார்க்கப்படவில்லை. {amount} பொருத்தப்பட்ட சான்றால் உறுதிப்படுத்தப்படுகிறது.",
  "assistant.answer.verifyNone": "இந்த மாதம் இன்னும் பதிவுகள் இல்லை.",
  "assistant.answer.verifyEvidence":
    "இந்த மாதம் {total} இல் {verified} பதிவுகள் அறிக்கையுடன் பொருத்தப்பட்டுள்ளன, {declared} கூற்றுகள் சான்றுக்காகக் காத்திருக்கின்றன, {unverified} சரிபார்க்கப்படவில்லை. {amount} பொருத்தப்பட்ட சான்றால் உறுதிப்படுத்தப்படுகிறது.",
  "assistant.answer.receivableNone": "இப்போது எந்த வாடிக்கையாளரிடமும் நிலுவை இல்லை.",
  "assistant.answer.receivable": "வாடிக்கையாளர்களிடம் மொத்தம் {amount} வரவேண்டியுள்ளது.",
  "assistant.answer.receivableTop": "அதிகபட்சம் {amount} {name} இடம் வரவேண்டியுள்ளது.",
  "assistant.answer.payableNone": "இப்போது எந்த சப்ளையருக்கும் தர வேண்டியதில்லை.",
  "assistant.answer.payable": "சப்ளையர்களுக்கு மொத்தம் {amount} தர வேண்டியுள்ளது.",
  "assistant.answer.payableTop": "அதிகபட்சம் {amount} {name} க்கு தர வேண்டியுள்ளது.",
  "assistant.answer.balances":
    "பதிவு செய்யப்பட்ட மொத்த இருப்பு {total}: ரொக்கம் {cash}, வங்கி அல்லது UPI யில் {bank}.",
  "ledger.emptyFlow":
    "{from} முதல் {to} வரை பதிவு செய்யப்பட்ட பதிவுகள் இல்லை, எனவே அந்தக் காலத்திற்கு எண் இல்லை.",
  "ledger.received":
    "{range} இல் ரொக்க வரவு {received}, ரொக்கச் செலவு {paid}. நிகர ரொக்கம் {net}.{reversal}",
  "ledger.spent": "{range} இல் ரொக்கச் செலவு {paid}, ரொக்க வரவு {received}.{reversal}",
  "ledger.profit":
    "{range} இல் கணக்குப்படி வருவாய் {income} மற்றும் செலவு {expenses}, எனவே லாபம் {profit}.",
  "ledger.biggestNone": "{from} முதல் {to} வரை எந்தச் செலவும் பதிவாகவில்லை.",
  "ledger.biggest": "மிகப்பெரிய செலவு {name} இன் {amount}",
  "ledger.biggestSecond": ", அடுத்து {name} இன் {amount}.",
  "ledger.compare":
    "இந்தக் காலத்தில் ரொக்க வரவு {received}, முந்தைய காலத்தில் {previous}. வேறுபாடு {change}.",
  "ledger.pendingNone": "இப்போது நிலுவை பில் இல்லை.",
  "ledger.pending": "{count} பில் நிலுவையில் உள்ளன, மொத்தம் {total}. அவற்றில் {overdue} காலாவதியானவை.",
  "ledger.summary":
    "{range} இல் ரொக்க வரவு {received} மற்றும் ரொக்கச் செலவு {paid}. லாபம் {profit}. வாடிக்கையாளர்களிடம் {receivables} வரவேண்டும், சப்ளையர்களுக்கு {payables} தர வேண்டும்.{balances}{reversal}",
  "ledger.summaryBalances": " பதிவு செய்யப்பட்ட இருப்பு {total}.",
  "ledger.reversal": " இந்தக் காலத்தில் ஒரு திரும்பல் உள்ளது, எனவே எண் எதிர்மறையாக உள்ளது.",
  "ledger.searchNone": "இந்தக் காலம் மற்றும் வடிகட்டிகளுக்கு எந்தப் பதிவும் பொருந்தவில்லை.",
  "ledger.searchHead": "{count} {word} கிடைத்தன{more}.",
  "ledger.searchMore": " (மேலும் உள்ளன)",
  "ledger.searchEntryOne": "பதிவு",
  "ledger.searchEntryMany": "பதிவுகள்",
  "ledger.mostRecent": " சமீபத்தியது: {line}.",
  "ledger.unmatchedNone": "இந்தக் காலத்தில் பொருத்துவதற்காகக் காத்திருக்கும் வங்கி வரி இல்லை.",
  "ledger.unmatched":
    "{count} வங்கி வரிகள் பொருந்தவில்லை{more}, மொத்தம் {total}. சமீபத்தியது: {line}.",
  "ledger.duplicateNone":
    "கடந்த 180 நாட்களில் ஒரே தொகை, தேதி, வகை அல்லது மீண்டும் பயன்படுத்தப்பட்ட குறிப்பு கிடைக்கவில்லை.",
  "ledger.duplicateGroups":
    "ஒரே நாள் மற்றும் வகையில் {count} தொகைக் குழுக்கள் மீண்டும் வந்துள்ளன. முதலாவது: {date} அன்று {amount}, {times} முறை.",
  "ledger.duplicateRefs":
    "{count} குறிப்புகள் ஒன்றுக்கு மேற்பட்ட முறை பயன்படுத்தப்பட்டுள்ளன. முதலாவது: {ref}, {times} முறை.",
  "ledger.duplicateNote": "இது ஒரு குறிப்பு மட்டுமே. எதுவும் இணைக்கப்படவில்லை அல்லது நீக்கப்படவில்லை.",
  "ledger.classificationNone":
    "கடந்த 180 நாட்களில் முந்தைய வகை கிடைக்கவில்லை, எனவே பரிந்துரை இல்லை.",
  "ledger.classification": "அதிகம் பயன்படுத்தப்பட்ட முந்தைய வகை {category}, {count} முறை.",
  "ledger.classificationNext": " அடுத்து {category}, {count} முறை.",
  "ledger.classificationNote": " இது ஒரு பரிந்துரை மட்டுமே. நீங்கள் மாற்றினால் மட்டுமே வகை மாறும்.",
  "ledger.reconcileUnmatched": "{count} வங்கி வரிகள் இன்னும் பொருந்தவில்லை, மொத்தம் {total}.",
  "ledger.reconcileMatched": "{count} வரிகள் பொருத்தப்பட்டுள்ளன.",
  "ledger.reconcileEvidence":
    "{authoritative} பதிவுகளுக்கு வங்கி சான்று உள்ளது, {declared} கூற்றுகள் மட்டுமே, {unverified} க்கு சான்று இல்லை.",
  "nav.reports": "அறிக்கைகள்",
  "nav.customers": "வாடிக்கையாளர்கள்",
  "nav.suppliers": "சப்ளையர்கள்",
  "nav.transactions": "பரிவர்த்தனைகள்",
  "ledger.activity": "செயல்பாடு",
  "ledger.bankStatements": "வங்கி அறிக்கைகள்",
  "party.customers": "வாடிக்கையாளர்",
  "party.suppliers": "சப்ளையர்",
};

const TE: Messages = {
  ...EN,
  "assistant.fallback":
    "ఆదాయం-ఖర్చు, కస్టమర్ల బాకీ, సప్లయర్లకు చెల్లించాల్సినది, నిల్వ మరియు ధృవీకరణ గురించి సహాయం చేయగలను. వీటిలో ఒకటి అడగండి.",
  "assistant.unavailable": "ఇప్పుడు లెడ్జర్ చదవలేకపోయాను.",
  "assistant.answer.greeting": "నమస్కారం. బాకీ, ఆదాయం, నిల్వ లేదా ధృవీకరణ గురించి అడగండి.",
  "assistant.answer.prepare":
    "ఇది నమోదు చేయాల్సిన ఎంట్రీగా అర్థం చేసుకున్నాను. ఇంకా ఏదీ సేవ్ కాలేదు — తెరిచి, తనిఖీ చేసి, నిర్ధారించండి.",
  "assistant.answer.prepareAction": "తనిఖీ చేసి నిర్ధారించండి",
  "assistant.answer.partyNone": "మీ వ్యాపార రికార్డుల్లో {name} కనిపించలేదు.",
  "assistant.answer.partyAmbiguous":
    "{name} పేరుతో ఒకరి కంటే ఎక్కువ మంది ఉన్నారు: {names}. ఎవరిని అడుగుతున్నారు?",
  "assistant.answer.partyOwes": "లెడ్జర్ ప్రకారం {name} మీకు {amount} ఇవ్వాల్సి ఉంది.",
  "assistant.answer.partyOwed": "లెడ్జర్ ప్రకారం మీరు {name} కి {amount} ఇవ్వాల్సి ఉంది.",
  "assistant.answer.partyAdvanceCustomer":
    "{name} మీకు ఏమీ ఇవ్వాల్సిన అవసరం లేదు. వారి నుండి {amount} అడ్వాన్స్ ఉంది, అది ఆదాయం కాదు.",
  "assistant.answer.partyAdvanceSupplier":
    "మీరు {name} కి ఏమీ ఇవ్వాల్సిన అవసరం లేదు. మీరు {amount} అడ్వాన్స్ చెల్లించారు, అది ఖర్చు కాదు.",
  "assistant.answer.partySettled": "{name} ఖాతా సెటిల్ అయింది. ఏ వైపు బాకీ లేదు.",
  "assistant.answer.partyNoEntries": "{name} తో ఇంకా ఎంట్రీలు లేవు.",
  "assistant.answer.partyNoVerified":
    "{name} యొక్క {total} ఎంట్రీలలో ఏదీ బ్యాంక్ లేదా UPI సరిపోలిక రుజువు లేదు. {declared} మాత్రమే తనిఖీ కోసం వేచి ఉన్న దావాలు.",
  "assistant.answer.partyVerified":
    "{name} కోసం: {authoritative} ఎంట్రీలు బ్యాంక్ లేదా UPI రికార్డుతో సరిపోలాయి, {declared} దావాలు రుజువు కోసం వేచి ఉన్నాయి, {unverified} ధృవీకరించబడలేదు. {amount} సరిపోలిన రుజువుతో మద్దతు ఉంది.",
  "assistant.answer.verifyNone": "ఈ నెలలో ఇంకా పోస్ట్ ఎంట్రీలు లేవు.",
  "assistant.answer.verifyEvidence":
    "ఈ నెలలో {total} లో {verified} ఎంట్రీలు స్టేట్‌మెంట్‌తో సరిపోలాయి, {declared} దావాలు రుజువు కోసం వేచి ఉన్నాయి, {unverified} ధృవీకరించబడలేదు. {amount} సరిపోలిన రుజువుతో మద్దతు ఉంది.",
  "assistant.answer.receivableNone": "ఇప్పుడు ఏ కస్టమర్ బాకీ లేదు.",
  "assistant.answer.receivable": "కస్టమర్ల నుండి మొత్తం {amount} తీసుకోవాల్సి ఉంది.",
  "assistant.answer.receivableTop": "అత్యధికంగా {amount} {name} నుండి తీసుకోవాల్సి ఉంది.",
  "assistant.answer.payableNone": "ఇప్పుడు ఏ సప్లయర్‌కు ఇవ్వాల్సినది లేదు.",
  "assistant.answer.payable": "సప్లయర్లకు మొత్తం {amount} ఇవ్వాల్సి ఉంది.",
  "assistant.answer.payableTop": "అత్యధికంగా {amount} {name} కి ఇవ్వాల్సి ఉంది.",
  "assistant.answer.balances":
    "నమోదైన మొత్తం నిల్వ {total}: నగదు {cash}, బ్యాంక్ లేదా UPI లో {bank}.",
  "ledger.emptyFlow":
    "{from} నుండి {to} వరకు పోస్ట్ ఎంట్రీలు లేవు, కాబట్టి ఆ కాలానికి సంఖ్య లేదు.",
  "ledger.received":
    "{range} లో నగదు ఆదాయం {received}, నగదు ఖర్చు {paid}. నికర నగదు {net}.{reversal}",
  "ledger.spent": "{range} లో నగదు ఖర్చు {paid}, నగదు ఆదాయం {received}.{reversal}",
  "ledger.profit":
    "{range} లో లెడ్జర్ ప్రకారం ఆదాయం {income}, ఖర్చు {expenses}, కాబట్టి లాభం {profit}.",
  "ledger.biggestNone": "{from} నుండి {to} వరకు ఏ ఖర్చు నమోదు కాలేదు.",
  "ledger.biggest": "అతి పెద్ద ఖర్చు {name} యొక్క {amount}",
  "ledger.biggestSecond": ", తర్వాత {name} యొక్క {amount}.",
  "ledger.compare":
    "ఈ కాలంలో నగదు ఆదాయం {received}, మునుపటి కాలంలో {previous}. తేడా {change}.",
  "ledger.pendingNone": "ఇప్పుడు పెండింగ్ బిల్లులు లేవు.",
  "ledger.pending": "{count} బిల్లులు పెండింగ్‌లో ఉన్నాయి, మొత్తం {total}. వాటిలో {overdue} గడువు మించాయి.",
  "ledger.summary":
    "{range} లో నగదు ఆదాయం {received}, నగదు ఖర్చు {paid}. లాభం {profit}. కస్టమర్ల నుండి {receivables} తీసుకోవాలి, సప్లయర్లకు {payables} ఇవ్వాలి.{balances}{reversal}",
  "ledger.summaryBalances": " నమోదైన నిల్వ {total}.",
  "ledger.reversal": " ఈ కాలంలో ఒక రివర్సల్ ఉంది, కాబట్టి సంఖ్య ఋణాత్మకం.",
  "ledger.searchNone": "ఈ కాలం మరియు ఫిల్టర్లకు ఏ పోస్ట్ ఎంట్రీ సరిపోలలేదు.",
  "ledger.searchHead": "{count} {word} దొరికాయి{more}.",
  "ledger.searchMore": " (ఇంకా ఉన్నాయి)",
  "ledger.searchEntryOne": "ఎంట్రీ",
  "ledger.searchEntryMany": "ఎంట్రీలు",
  "ledger.mostRecent": " ఇటీవలిది: {line}.",
  "ledger.unmatchedNone": "ఈ కాలంలో సరిపోల్చడానికి వేచి ఉన్న బ్యాంక్ లైన్ లేదు.",
  "ledger.unmatched":
    "{count} బ్యాంక్ లైన్లు సరిపోలలేదు{more}, మొత్తం {total}. ఇటీవలిది: {line}.",
  "ledger.duplicateNone":
    "గత 180 రోజుల్లో ఒకే మొత్తం, తేదీ, రకం లేదా మళ్లీ ఉపయోగించిన సూచన కనిపించలేదు.",
  "ledger.duplicateGroups":
    "ఒకే రోజు మరియు రకంలో {count} మొత్తం గుంపులు పునరావృతమయ్యాయి. మొదటిది: {date} న {amount}, {times} సార్లు.",
  "ledger.duplicateRefs":
    "{count} సూచనలు ఒకటి కంటే ఎక్కువసార్లు ఉపయోగించబడ్డాయి. మొదటిది: {ref}, {times} సార్లు.",
  "ledger.duplicateNote": "ఇది కేవలం సూచన. ఏదీ విలీనం చేయలేదు లేదా తొలగించలేదు.",
  "ledger.classificationNone":
    "గత 180 రోజుల్లో మునుపటి వర్గం కనిపించలేదు, కాబట్టి సూచన లేదు.",
  "ledger.classification": "ఎక్కువగా ఉపయోగించిన మునుపటి వర్గం {category}, {count} సార్లు.",
  "ledger.classificationNext": " తర్వాత {category}, {count} సార్లు.",
  "ledger.classificationNote": " ఇది కేవలం సూచన. మీరు మార్చినప్పుడే వర్గం మారుతుంది.",
  "ledger.reconcileUnmatched": "{count} బ్యాంక్ లైన్లు ఇంకా సరిపోలలేదు, మొత్తం {total}.",
  "ledger.reconcileMatched": "{count} లైన్లు సరిపోలాయి.",
  "ledger.reconcileEvidence":
    "{authoritative} ఎంట్రీలకు బ్యాంక్ రుజువు ఉంది, {declared} కేవలం దావాలు, {unverified} కి రుజువు లేదు.",
  "nav.reports": "నివేదికలు",
  "nav.customers": "కస్టమర్లు",
  "nav.suppliers": "సప్లయర్లు",
  "nav.transactions": "లావాదేవీలు",
  "ledger.activity": "కార్యకలాపం",
  "ledger.bankStatements": "బ్యాంక్ స్టేట్‌మెంట్‌లు",
  "party.customers": "కస్టమర్",
  "party.suppliers": "సప్లయర్",
};

const UR: Messages = {
  ...EN,
  "assistant.fallback":
    "میں آمدنی-خرچ، گاہکوں کا بقایا، سپلائرز کو واجب الادا، بیلنس اور تصدیق کے بارے میں مدد کر سکتا ہوں۔ ان میں سے کوئی پوچھیں۔",
  "assistant.unavailable": "ابھی کھاتہ نہیں پڑھا جا سکا۔",
  "assistant.answer.greeting": "السلام علیکم۔ بقایا، آمدنی، بیلنس یا تصدیق کے بارے میں پوچھیں۔",
  "assistant.answer.prepare":
    "اسے لکھنے والی انٹری سمجھا۔ ابھی کچھ محفوظ نہیں ہوا — کھولیں، جانچیں اور تصدیق کریں۔",
  "assistant.answer.prepareAction": "جانچیں اور تصدیق کریں",
  "assistant.answer.partyNone": "آپ کے کاروبار کے ریکارڈ میں {name} نہیں ملا۔",
  "assistant.answer.partyAmbiguous":
    "{name} سے ملتے ایک سے زیادہ لوگ ہیں: {names}۔ آپ کا مطلب کون ہے؟",
  "assistant.answer.partyOwes": "کھاتے کے مطابق {name} کو آپ کو {amount} دینا ہے۔",
  "assistant.answer.partyOwed": "کھاتے کے مطابق آپ کو {name} کو {amount} دینا ہے۔",
  "assistant.answer.partyAdvanceCustomer":
    "{name} کو آپ کو کچھ دینا نہیں ہے۔ ان کی طرف سے {amount} پیشگی ہے، جو آمدنی نہیں۔",
  "assistant.answer.partyAdvanceSupplier":
    "آپ کو {name} کو کچھ دینا نہیں ہے۔ آپ نے {amount} پیشگی دی ہے، جو خرچ نہیں۔",
  "assistant.answer.partySettled": "{name} کا کھاتہ برابر ہے۔ کسی طرف بھی کچھ باقی نہیں۔",
  "assistant.answer.partyNoEntries": "{name} کے ساتھ ابھی کوئی انٹری نہیں۔",
  "assistant.answer.partyNoVerified":
    "{name} کی {total} انٹریوں میں سے کسی کے پاس بینک یا UPI ملانے کا ثبوت نہیں۔ {declared} صرف جانچ کے منتظر دعوے ہیں۔",
  "assistant.answer.partyVerified":
    "{name} کے لیے: {authoritative} انٹریاں بینک یا UPI ریکارڈ سے ملی ہیں، {declared} دعوے ثبوت کے منتظر ہیں، اور {unverified} غیر تصدیق شدہ ہیں۔ {amount} ملے ثبوت سے تائید شدہ ہے۔",
  "assistant.answer.verifyNone": "اس مہینے ابھی کوئی پوسٹ انٹری نہیں۔",
  "assistant.answer.verifyEvidence":
    "اس مہینے {total} میں سے {verified} انٹریاں اسٹیٹمنٹ سے ملی ہیں، {declared} دعوے ثبوت کے منتظر ہیں، اور {unverified} غیر تصدیق شدہ ہیں۔ {amount} ملے ثبوت سے تائید شدہ ہے۔",
  "assistant.answer.receivableNone": "ابھی کسی گاہک کا بقایا نہیں۔",
  "assistant.answer.receivable": "گاہکوں سے کل {amount} لینا ہے۔",
  "assistant.answer.receivableTop": "سب سے زیادہ {amount} {name} سے لینا ہے۔",
  "assistant.answer.payableNone": "ابھی کسی سپلائر کو دینا نہیں۔",
  "assistant.answer.payable": "سپلائرز کو کل {amount} دینا ہے۔",
  "assistant.answer.payableTop": "سب سے زیادہ {amount} {name} کو دینا ہے۔",
  "assistant.answer.balances":
    "درج کل بیلنس {total}: نقد {cash} اور بینک یا UPI میں {bank}۔",
  "ledger.emptyFlow":
    "{from} سے {to} کے درمیان کوئی پوسٹ انٹری نہیں، اس لیے اس مدت کا کوئی عدد نہیں۔",
  "ledger.received":
    "{range} میں نقد آمدنی {received} اور نقد خرچ {paid} رہا۔ خالص نقد {net}۔{reversal}",
  "ledger.spent": "{range} میں نقد خرچ {paid} اور نقد آمدنی {received} رہی۔{reversal}",
  "ledger.profit":
    "{range} میں کھاتے کے مطابق آمدنی {income} اور خرچ {expenses} ہے، اس لیے منافع {profit} ہے۔",
  "ledger.biggestNone": "{from} سے {to} کے درمیان کوئی خرچ درج نہیں۔",
  "ledger.biggest": "سب سے بڑا خرچ {name} کا {amount} تھا",
  "ledger.biggestSecond": "، پھر {name} کا {amount}۔",
  "ledger.compare":
    "اس مدت میں نقد آمدنی {received} اور پچھلی مدت میں {previous} رہی۔ فرق {change} ہے۔",
  "ledger.pendingNone": "ابھی کوئی بل باقی نہیں۔",
  "ledger.pending": "{count} بل باقی ہیں، کل {total}۔ ان میں {overdue} مدت گزر چکے ہیں۔",
  "ledger.summary":
    "{range} میں نقد آمدنی {received} اور نقد خرچ {paid}۔ منافع {profit}۔ گاہکوں سے {receivables} لینا اور سپلائرز کو {payables} دینا ہے۔{balances}{reversal}",
  "ledger.summaryBalances": " درج بیلنس {total} ہے۔",
  "ledger.reversal": " اس مدت میں ایک ریورسل شامل ہے، اس لیے عدد منفی ہے۔",
  "ledger.searchNone": "اس مدت اور فلٹر میں کوئی پوسٹ انٹری نہیں ملی۔",
  "ledger.searchHead": "{count} {word} ملیں{more}۔",
  "ledger.searchMore": " (مزید ہیں)",
  "ledger.searchEntryOne": "انٹری",
  "ledger.searchEntryMany": "انٹریاں",
  "ledger.mostRecent": " تازہ ترین: {line}۔",
  "ledger.unmatchedNone": "اس مدت میں ملانے کے منتظر کوئی بینک لائن نہیں۔",
  "ledger.unmatched":
    "{count} بینک لائنیں نہیں ملیں{more}، کل {total}۔ تازہ ترین: {line}۔",
  "ledger.duplicateNone":
    "گزشتہ 180 دنوں میں یکساں رقم، تاریخ اور قسم یا دوبارہ استعمال شدہ حوالہ نہیں ملا۔",
  "ledger.duplicateGroups":
    "ایک ہی دن اور قسم میں {count} رقم گروپ دہرائے گئے۔ پہلا: {date} کو {amount}، {times} بار۔",
  "ledger.duplicateRefs":
    "{count} حوالے ایک سے زیادہ بار استعمال ہوئے۔ پہلا: {ref}، {times} بار۔",
  "ledger.duplicateNote": "یہ صرف اشارہ ہے۔ کچھ نہیں ملایا یا ہٹایا گیا۔",
  "ledger.classificationNone":
    "گزشتہ 180 دنوں میں پہلے کی کوئی قسم نہیں ملی، اس لیے تجویز نہیں۔",
  "ledger.classification": "سب سے زیادہ استعمال ہونے والی پرانی قسم {category}، {count} بار۔",
  "ledger.classificationNext": " پھر {category}، {count} بار۔",
  "ledger.classificationNote": " یہ صرف تجویز ہے۔ آپ کے بدلنے پر ہی قسم بدلے گی۔",
  "ledger.reconcileUnmatched": "{count} بینک لائنیں ابھی نہیں ملیں، کل {total}۔",
  "ledger.reconcileMatched": "{count} لائنیں مل گئی ہیں۔",
  "ledger.reconcileEvidence":
    "{authoritative} انٹریوں کے پاس بینک ثبوت ہے، {declared} صرف دعوے ہیں اور {unverified} کے پاس ثبوت نہیں۔",
  "nav.reports": "رپورٹس",
  "nav.customers": "گاہک",
  "nav.suppliers": "سپلائرز",
  "nav.transactions": "لین دین",
  "ledger.activity": "سرگرمی",
  "ledger.bankStatements": "بینک اسٹیٹمنٹ",
  "party.customers": "گاہک",
  "party.suppliers": "سپلائر",
};

const MESSAGES: Record<LedgerLanguage, Messages> = {
  en: EN,
  hi: HI,
  bn: BN,
  gu: GU,
  kn: KN,
  ml: ML,
  mr: MR,
  or: OR,
  pa: PA,
  ta: TA,
  te: TE,
  ur: UR,
};

/** Normalises a language code, including Hinglish, to a supported answer language. */
export function toLedgerLanguage(code: string | null | undefined): LedgerLanguage | null {
  if (!code) return null;
  const value = code.trim();
  if (value === "hi-Latn") return "hi";
  return (LEDGER_LANGUAGES as readonly string[]).includes(value) ? (value as LedgerLanguage) : null;
}

/**
 * Picks the answer language: explicit selector first, then a native question
 * language, then the interface locale, then English.
 */
export function resolveLedgerLanguage(
  requested: string | null | undefined,
  locale: string | null | undefined,
  detected: string | null | undefined,
): LedgerLanguage {
  const explicit = toLedgerLanguage(requested);
  if (explicit) return explicit;
  const guess = toLedgerLanguage(detected);
  if (guess && guess !== "en") return guess;
  const fromLocale = toLedgerLanguage(locale);
  if (fromLocale) return fromLocale;
  return guess ?? "en";
}

export function renderMessage(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    vars[name] === undefined ? match : String(vars[name]),
  );
}

export function ledgerMessage(
  language: LedgerLanguage | string,
  key: MessageKey,
  vars?: Record<string, string | number>,
): string {
  const lang = toLedgerLanguage(language) ?? "en";
  return renderMessage(MESSAGES[lang][key] ?? EN[key] ?? key, vars);
}

/** Translates the Ledger AI keys and falls back to the caller's translator. */
export function ledgerTranslator(
  language: LedgerLanguage | string,
  fallback: (key: string, vars?: Record<string, string | number>) => string,
): (key: string, vars?: Record<string, string | number>) => string {
  const lang = toLedgerLanguage(language);
  if (!lang) return fallback;
  const messages = MESSAGES[lang];
  return (key, vars) => {
    if (key in messages) return renderMessage(messages[key as MessageKey], vars);
    return fallback(key, vars);
  };
}
