/**
 * Automatic information extraction.
 *
 * Text a person already has — a bank message, a WhatsApp export, an invoice or
 * receipt they uploaded — becomes a list of *candidates*, never a posting. Every
 * field is either read from the text or left empty; nothing is invented. The
 * planner (plan.ts) decides which fields can be filled from the ledger and
 * which questions still need an answer.
 *
 * The rules here are deterministic and offline: the same text always produces
 * the same candidates, so a prepared draft can be reproduced and tested. Bank
 * messages go through the existing SMS parser rather than a second, subtly
 * different grammar.
 *
 * Numerals are normalised before anything is read, and the vocabulary covers
 * the languages the interface already ships. A script that is not listed here
 * is not claimed: its numbers and wording would read as unknown text, and the
 * review screen would ask instead of guessing.
 */
import "server-only";

import { parseAmount } from "../money";
import { parseSms } from "../sms/parse";
import type { EditableTxType } from "../domain";
import { detectLanguage } from "./language";

export type IntakeDirection = "in" | "out";
export type DocumentKind = "message" | "invoice" | "receipt" | "unknown";
export type PartyRole = "customer" | "supplier";

export interface InvoiceLineItem {
  description: string;
  amountMinor: number;
}

/**
 * What a document said about the bill itself.
 *
 * These are display and preparation aids. None of them is a posting: the amount
 * the person confirms is the transaction amount, and an invoice total never
 * settles anything by itself.
 */
export interface InvoiceDetails {
  invoiceNo: string | null;
  subtotalMinor: number | null;
  taxMinor: number | null;
  taxLabel: string | null;
  totalMinor: number | null;
  outstandingMinor: number | null;
  dueDate: string | null;
  dueDateFromTerms: boolean;
  paymentTerms: string | null;
  sellerName: string | null;
  buyerName: string | null;
  lineItems: InvoiceLineItem[];
  /** Pages the document had; 1 when it was a single page or not a PDF. */
  pageCount: number;
}

/**
 * One field's reading, kept beside the candidate so the review can show what
 * rests on a printed total and what was merely inferred.
 *
 * Confidence is 0–1 and is never 1: text is evidence, not proof. `evidence` is
 * the words the value came from, so a wrong reading can be traced rather than
 * guessed at.
 */
export interface FieldReading {
  confidence: number;
  evidence: string | null;
}

export interface CandidateFields {
  amount: FieldReading | null;
  date: FieldReading | null;
  party: FieldReading | null;
  type: FieldReading | null;
  reference: FieldReading | null;
  dueDate: FieldReading | null;
  total: FieldReading | null;
  tax: FieldReading | null;
}

export interface ExtractedCandidate {
  /** Position in the list; the confirmation form sends this back. */
  index: number;
  /** The text this candidate came from, kept as audit evidence. */
  evidence: string;
  amountMinor: number | null;
  direction: IntakeDirection | null;
  type: EditableTxType | null;
  /** Business-local date; `today` when the text did not say. */
  date: string;
  dateFromText: boolean;
  partyName: string | null;
  partyRole: PartyRole | null;
  vpa: string | null;
  reference: string | null;
  invoiceRef: string | null;
  description: string;
  documentKind: DocumentKind;
  /** What the document said about the bill, when it is one. */
  invoice: InvoiceDetails | null;
  /** A UPI payment link was found: a request, never proof of payment. */
  paymentLink: boolean;
  /** Explicitly personal wording: this belongs to no business book. */
  personal: boolean;
  /** 0–0.95. Never 1: text is evidence, not proof. */
  confidence: number;
  reasons: string[];
  /** Likely language of the source text, from its script. A hint, not a claim. */
  language: string | null;
  /** Page this candidate began on, when the document carried page markers. */
  page: number | null;
  /** Pages in the source document; 1 for a message or a plain sentence. */
  pageCount: number;
  /** What each important field rests on. */
  fields: CandidateFields;
}

export interface ExtractOptions {
  /** The business's today, YYYY-MM-DD. */
  today: string;
  timeZone?: string;
  businessName?: string;
}

const TIMESTAMP_PREFIXES = [
  /^\[\d{1,2}\/\d{1,2}\/\d{2,4},\s*[^\]]*\]\s*/,
  /^\d{1,2}\/\d{1,2}\/\d{2,4},\s*\d{1,2}:\d{2}(?:\s*[ap]m)?\s*-\s*/i,
  /^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+\d{1,2}\/\d{1,2}\/\d{2,4},\s*[^-]{0,20}-\s*/i,
];

/* -------------------------------------------------------------------------- */
/* Numerals                                                                   */
/* -------------------------------------------------------------------------- */

const DIGIT_RANGES: [number, number][] = [
  [0x0660, 10], // Arabic-Indic
  [0x06f0, 10], // Extended Arabic-Indic
  [0x0966, 10], // Devanagari
  [0x09e6, 10], // Bengali
  [0x0a66, 10], // Gurmukhi
  [0x0ae6, 10], // Gujarati
  [0x0b66, 10], // Odia
  [0x0be6, 10], // Tamil
  [0x0c66, 10], // Telugu
  [0x0ce6, 10], // Kannada
  [0x0d66, 10], // Malayalam
];

/**
 * Maps every Indic numeral the app can meet to its ASCII digit.
 *
 * People type amounts in their own script; the arithmetic below must not care.
 * The original wording is still kept as evidence, the normalised copy is only
 * what the parser reads.
 */
export function normalizeDigits(value: string): string {
  if (!value) return "";
  let out = "";
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    const range = DIGIT_RANGES.find(([start, length]) => codePoint >= start && codePoint < start + length);
    out += range ? String(codePoint - range[0]) : char;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                 */
/* -------------------------------------------------------------------------- */

// Money in. Separate expressions per script because \b does not apply to them.
const SCRIPT_IN =
  /(?:मिले|मिला|प्राप्त|जमा|क्रेडिट|मिळाले|मिळाला|जमा|મળ્યા|મળ્યું|જમા|পেয়েছি|পাইছো|পাইছিল|জমা|வரவு|பெற்ற|జమా|వచ్చింది|ಜಮಾ|ಬಂದ|ലഭിച്ച|ക്രെഡിറ്റ്|ਜਮ੍ਹਾ|ਮਿਲੇ|ମିଳିଲା|ଜମା|କ୍ରେଡିଟ|موصول|وصول|جمع|mila|mile|mili|aaya|aaye|aayi|mil gaya|mil gaye|mil gayi|jama hua|paisa aaya|paisa mila|credit hua)/i;
// Money out.
const SCRIPT_OUT =
  /(?:भुगतान|खर्च|खर्चा|भेजे|निकासी|डेबिट|दिया|दिए|दी|दिले|ચૂકવ્યા|ચૂકવ્યું|ખર્ચ|આપ્યા|পরিশোধ|খরচ|দিয়েছি|দিছো|செலுத்த|கொடுத்த|செலவு|చెల్లించ|ఖర్చు|ಪಾವತಿಸ|ಖರ್ಚು|നൽകി|ചെലവ്|ਭੁਗਤਾਨ|ਖਰਚ|ଦିଆଗଲା|ଦେଲି|ଖର୍ଚ୍ଚ|ପ୍ରଦାନ|ଭୁଗତାନ|ادا|ادائیگی|خرچ|بھیج|بھیجا|دیا|دیے|diya|diye|bheja|bheje|bhej diya|bhej diye|de diya|de diye|de di|kharch|kharch kiya|chukaya|chukaye|chukta|chuk diya|paisa diya|payment ki)/i;
// Credit wording: a bill, not a payment.
const SCRIPT_CREDIT =
  /(?:बाकी|बकाया|उधार|देना\s+है|येणे|बाकी|બાકી|ઉધાર|বাকি|ধার|நிலுவை|கடன்|బాకీ|అప్పు|ಬಾಕಿ|ಸಾಲ|കുടിശ്ശിക|കടം|ਬਾਕੀ|ਉਧਾਰ|ବାକି|ଋଣ|باقی|ادھار|قرض|baqi|bakaya|udhaar|udhar)/;

const IN_WORDS = new RegExp(
  `\\b(?:received|receipt|collected|credited|deposited|refund(?:ed)?|reimbursed|money\\s+in|cash\\s+in|got\\s+paid)\\b|${SCRIPT_IN.source}`,
  "i",
);
const OUT_WORDS = new RegExp(
  `\\b(?:paid|sent|spent|purchase[ds]?|bought|withdrew|withdrawal|debited|expense|money\\s+out|cash\\s+out|gave|transferred)\\b|${SCRIPT_OUT.source}`,
  "i",
);

const FROM_WORD = "(?:from|by|\\bse\\b|से|तरफ़ से|तर्फे|તરફથી|થી|থেকে|இருந்து|నుండి|ಇಂದ|നിന്ന്|ਤੋਂ|سے)";
const TO_WORD = "(?:to|\\bko\\b|को|ला|ને|માટે|ને|কে|க்கு|కు|ಗೆ|ലേക്ക്|ਨੂੰ|کو)";

const BANK_LIKE =
  /(?:credited|debited|avl\s*bal|available\s+bal|closing\s+bal|UTR|RRN|IMPS|NEFT|RTGS|a\/c|acct|account\s+(?:no|xx))/i;

const CUSTOMER_WORDS = /\b(?:customer|client|buyer|sold\s+to|invoice\s+to|bill\s+to)\b/i;
const SUPPLIER_WORDS = /\b(?:supplier|vendor|wholesaler|distributor|purchased\s+from|bought\s+from|bill\s+from)\b/i;

const CREDIT_MARK = new RegExp(
  `\\b(?:on\\s+credit|unpaid|owing|owes?|owed|due|udhaar|khata)\\b|${SCRIPT_CREDIT.source}`,
  "i",
);
const PERSONAL_MARK =
  /\b(?:personal|my\s+home|household|family\s+expense|for\s+myself|my\s+own\s+use|groceries\s+for\s+home)\b|(?:निजी|घर\s+का\s+खर्च|घरगुती)/i;

const NOT_A_NAME = new Set([
  "me", "you", "us", "them", "him", "her", "it", "upi", "imps", "neft", "rtgs", "bank",
  "account", "a/c", "acct", "cash", "card", "payment", "transfer", "invoice", "bill",
  "amount", "today", "yesterday", "tomorrow", "the", "and", "for", "via",
]);

function tidy(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function stripDecorations(line: string): { text: string; speaker: string | null } {
  let value = line.trim();
  for (const pattern of TIMESTAMP_PREFIXES) value = value.replace(pattern, "");
  // WhatsApp system lines ("Messages and calls are end-to-end encrypted") are
  // not conversation and must not become records.
  if (/^(?:messages and calls are end-to-end encrypted|you joined using this group|.+ changed the subject|.+ changed this group|.+ added you|.+ pinned a message|.+ deleted this message|.+ left)$/i.test(value)) {
    return { text: "", speaker: null };
  }
  const speaker = value.match(/^([\p{L}][\p{L}\p{M} .'&-]{1,30}):\s+(.+)$/su);
  if (speaker) return { text: speaker[2], speaker: speaker[1].trim() };
  return { text: value, speaker: null };
}

/** A line earns its own candidate when it carries money or a document signal. */
/** Every currency word or symbol this build reads. Indic units matter: OCR of
 * a Hindi or Tamil invoice often produces "रु 500" or "ரூ 500", not "₹". */
const MONEY_MARK = /(?:₹|rs\.?|inr|rupaye|rupay|rupees|रु\.?|रुपये|रुपए|टका|৳|টাকা|ரூ\.?|ரூபாய்|రూ\.?|రూపాయలు|ರೂ\.?|ರೂಪಾಯಿ|രൂ\.?|രൂപ|ਰੁ\.?|ਰੁਪਏ|روپے|روپیہ)/i;
const MONEY_WITH_AMOUNT = new RegExp(`(?:${MONEY_MARK.source})\\s*\\d`, "i");

function hasSignal(text: string): boolean {
  return (
    MONEY_WITH_AMOUNT.test(text) ||
    /\b\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?\b/.test(text) ||
    /\b\d{3,9}(?:\.\d{1,2})?\b/.test(text) ||
    IN_WORDS.test(text) ||
    OUT_WORDS.test(text) ||
    /\b(?:invoice|bill|receipt|owes?|due|paid)\b/i.test(text)
  );
}

interface Chunk {
  text: string;
  speaker: string | null;
}

/**
 * Groups lines into records. A line without a signal continues the record
 * above it (an invoice's address block), and a sentence with its own amount
 * starts a new one, so a pasted chat is not read as a single giant transaction.
 */
function toChunks(text: string): Chunk[] {
  const chunks: Chunk[] = [];
  let current: Chunk | null = null;

  for (const rawLine of text.split(/\n+/)) {
    const line = stripDecorations(rawLine);
    if (!line.text) continue;
    if (!current || hasSignal(line.text)) {
      // Invoices keep their item table on one record, so the cap is generous;
      // a chat message is still cut far below this.
      current = { text: line.text.slice(0, 2000), speaker: line.speaker };
      chunks.push(current);
    } else {
      // Keep the line break: an invoice's "Bill To" and its item table are
      // separate lines, and a label is only a label at the start of one.
      current.text = `${current.text}\n${line.text}`.replace(/[ \t]+/g, " ").slice(0, 2000);
      if (!current.speaker) current.speaker = line.speaker;
    }
  }

  // A sentence is its own record only when it carries a record signal — a
  // direction word or a document word — not merely a number. Otherwise a bank
  // message's "Avl Bal Rs 30,000" would become a second, directionless draft.
  const isRecord = (sentence: string) =>
    IN_WORDS.test(sentence) ||
    OUT_WORDS.test(sentence) ||
    /\b(?:invoice|bill|receipt|owes?|due)\b/i.test(sentence);

  const exploded: Chunk[] = [];
  for (const chunk of chunks) {
    const sentences = chunk.text.split(/(?<=[.!?])\s+/);
    const records = sentences.filter((sentence) => isRecord(sentence) && hasSignal(sentence));
    if (sentences.length > 1 && records.length > 1) {
      for (const sentence of records) exploded.push({ text: sentence, speaker: chunk.speaker });
    } else {
      exploded.push(chunk);
    }
  }
  return exploded;
}

function moneyFromText(text: string): { minor: number; count: number } | null {
  const hits: number[] = [];
  const marked = new RegExp(`(?:${MONEY_MARK.source})\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)`, "gi");
  for (const match of text.matchAll(marked)) {
    const parsed = parseAmount(match[1]);
    if (parsed.ok && parsed.minor > 0) hits.push(parsed.minor);
  }
  if (hits.length === 0) {
    // An unmarked number is only money when it sits next to a payment verb; a
    // bare number is far more often an account, a phone or a reference.
    const verbs = new RegExp(`(?:${IN_WORDS.source}|${OUT_WORDS.source})`, "i");
    for (const match of text.matchAll(/\b([0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]{3,9})(?:\.[0-9]{1,2})?\b/g)) {
      const index = match.index ?? 0;
      const before = text.slice(Math.max(0, index - 30), index);
      const after = text.slice(index + match[0].length, index + match[0].length + 12);
      if (
        !verbs.test(before) &&
        !/^\s*(?:rupees?|rupaye|rupay|only|rs\b|रुपये|रु\b|டாலர்)/i.test(after)
      ) {
        continue;
      }
      if (/^[0-9]{12}$/.test(match[1].replace(/,/g, ""))) continue;
      const parsed = parseAmount(match[1]);
      if (parsed.ok && parsed.minor > 0) hits.push(parsed.minor);
    }
  }
  if (hits.length === 0) return null;
  return { minor: hits[0], count: hits.length };
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function isoDate(year: number, month: number, day: number): string | null {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function shiftToday(today: string, days: number): string {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** An explicit date in the text, or null. Never invents a date. */
export function dateFromText(text: string, today: string): string | null {
  const iso = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const resolved = isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (resolved) return resolved;
  }

  const named = text.match(
    /\b(\d{1,2})[-\s/](jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[-\s/]?(\d{2,4})?\b/i,
  );
  if (named) {
    const day = Number(named[1]);
    const month = MONTHS[named[2].toLowerCase()] ?? 0;
    const year = named[3] ? Number(named[3]) : Number(today.slice(0, 4));
    const resolved = isoDate(year < 100 ? year + 2000 : year, month, day);
    if (resolved) return resolved;
  }

  const numeric = text.match(/\b(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})\b/);
  if (numeric) {
    const first = Number(numeric[1]);
    const second = Number(numeric[2]);
    // Indian messages are day-first; only an impossible first part flips it.
    const day = first > 12 && second <= 12 ? first : first;
    const month = first > 12 && second <= 12 ? second : second;
    const year = Number(numeric[3]);
    const resolved = isoDate(year < 100 ? year + 2000 : year, month, day);
    if (resolved) return resolved;
  }

  if (/\byesterday\b|कल\b/i.test(text)) return shiftToday(today, -1);
  if (/\btoday\b|आज\b/i.test(text)) return today;
  return null;
}

function directionOf(text: string): { direction: IntakeDirection | null; strength: "explicit" | "weak" | "none" } {
  // An explicit preposition settles the direction, even when the amount sits
  // between the verb and the preposition ("paid ₹250 to Sharma").
  if (new RegExp(`\\b(?:paid|sent|transfer(?:red)?|gave|payment|advance)\\b[^.|\\n]{0,40}?${TO_WORD}`, "i").test(text) ||
      /\bpaid\s+by\b/i.test(text)) {
    return { direction: "out", strength: "explicit" };
  }
  if (new RegExp(`\\b(?:received|got|collected|payment|advance)\\b[^.|\\n]{0,40}?${FROM_WORD}`, "i").test(text) ||
      /\b(?:paid\s+me|sent\s+me|came\s+from|credited)\b/i.test(text)) {
    return { direction: "in", strength: "explicit" };
  }
  // Script-first wording: "X से ₹500 मिले" says money came in without an
  // English verb anywhere in the sentence.
  if (new RegExp(FROM_WORD, "i").test(text) && SCRIPT_IN.test(text) && !SCRIPT_OUT.test(text)) {
    return { direction: "in", strength: "weak" };
  }
  if (SCRIPT_OUT.test(text) && !SCRIPT_IN.test(text)) {
    return { direction: "out", strength: "weak" };
  }
  // A person's name followed by "paid" says nothing about which way the money
  // went ("Rahul paid ₹500" is a receipt; "Rahul was paid" is the opposite).
  // Leave it empty and ask.
  if (/[\p{L}][\p{L}\p{M} .'&-]{1,30}\s+paid\b/iu.test(text)) {
    return { direction: null, strength: "none" };
  }
  if (/\b(?:credited|deposited|credited\s+to)\b/i.test(text)) return { direction: "in", strength: "explicit" };
  if (/\b(?:debited|withdrew|withdrawal|spent)\b/i.test(text)) return { direction: "out", strength: "explicit" };
  // A bare "paid", with nobody named on either side, is not a direction: it is
  // just as likely to be a receipt as a payment. Ask instead of guessing.
  if (/\bpaid\b/i.test(text)) return { direction: null, strength: "none" };
  if (IN_WORDS.test(text) && !OUT_WORDS.test(text)) return { direction: "in", strength: "weak" };
  if (OUT_WORDS.test(text) && !IN_WORDS.test(text)) return { direction: "out", strength: "weak" };
  return { direction: null, strength: "none" };
}

function cleanPartyName(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let value = tidy(
    raw
      .replace(/^(?:m\/s|messrs)\.?\s+/i, "")
      .replace(new RegExp(`\\s+(?:on|via|using|ref(?:erence)?|upi|neft|imps|rtgs|for|amount|against|${TO_WORD})\\b.*$`, "i"), "")
      // "Sharma Traders ₹4,500" is a name followed by an amount, not a name.
      .replace(/\s+(?:rs\.?|inr|₹)?\s*[0-9][0-9,.]*\s*$/i, "")
      .replace(/[.,;:!?]+$/g, ""),
  );
  if (!value) return null;
  if (value.length < 2 || value.length > 60) return null;
  if (!/[\p{L}]/u.test(value)) return null;
  if (/^[0-9\s]+$/.test(value)) return null;
  const words = value.toLowerCase().split(/\s+/);
  if (words.length === 1 && NOT_A_NAME.has(words[0])) return null;
  if (words.every((word) => NOT_A_NAME.has(word))) return null;
  if (value === value.toUpperCase() && value.length > 3) {
    value = value.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  }
  return value;
}

const NAME = "([\\p{L}][\\p{L}\\p{M} .'&-]{1,40})";

function partyNameFromText(text: string, speaker: string | null): string | null {
  // The amount often sits between the verb and the preposition ("received
  // ₹5,000 from Rahul"), so the gap is allowed rather than requiring adjacency.
  const patterns = [
    new RegExp(`\\b(?:invoice|bill|receipt)\\b[^.|\\n]{0,40}?\\b(?:from|to|by)\\s+${NAME}`, "iu"),
    new RegExp(`\\b(?:received|got|collected|payment|advance|refund)\\b[^.|\\n]{0,40}?${FROM_WORD}\\s+${NAME}`, "iu"),
    new RegExp(`\\b(?:paid|sent|transfer(?:red)?|gave)\\b[^.|\\n]{0,40}?${TO_WORD}\\s+${NAME}`, "iu"),
    new RegExp(`\\b(?:purchased|bought)\\b[^.|\\n]{0,20}?${FROM_WORD}\\s+${NAME}`, "iu"),
    new RegExp(`${NAME}\\s+(?:owes?|paid|will\\s+pay|has\\s+to\\s+pay)\\b`, "iu"),
    // "Rahul से ₹5,000 मिले" / "राहुल से 5,000 मिले"
    new RegExp(`${NAME}\\s*${FROM_WORD}`, "iu"),
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    const cleaned = cleanPartyName(match?.[1]);
    if (cleaned) return cleaned;
  }
  return cleanPartyName(speaker);
}

function roleOfText(text: string): PartyRole | null {
  if (SUPPLIER_WORDS.test(text)) return "supplier";
  if (CUSTOMER_WORDS.test(text)) return "customer";
  return null;
}

function documentKindOf(text: string): DocumentKind {
  if (/\b(?:invoice|bill|tax\s+invoice)\b/i.test(text) && !/\b(?:received|paid)\b/i.test(text)) {
    return "invoice";
  }
  if (/\breceipt\b/i.test(text)) return "receipt";
  if (MONEY_WITH_AMOUNT.test(text)) return "message";
  return "unknown";
}

function invoiceRefFromText(text: string): string | null {
  // A labelled number first: "Invoice No: INV-214" must win over the word
  // "INVOICE" on the line above it.
  const labelled = text.match(
    /\b(?:invoice|bill|inv)\s*(?:no\.?|number|#)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/-]{1,20})\b/i,
  );
  const fallback = text.match(/\b(?:invoice|bill)\s+(?:no\.?\s*)?([A-Z0-9][A-Z0-9/-]{1,20})\b/i);
  const value = labelled?.[1] ?? fallback?.[1];
  if (!value) return null;
  if (/^(?:no|number|date|amount|due|invoice|bill|tax)$/i.test(value)) return null;
  return value.toUpperCase();
}

function referenceFromText(text: string): string | null {
  const labelled = text.match(/\b(?:UTR|U\.T\.R|RRN|ref(?:erence)?|txn)\s*(?:no\.?|id|#|:)?\s*([A-Z0-9][A-Z0-9/-]{4,24})\b/i);
  if (labelled) return labelled[1].toUpperCase();
  const digits = text.match(/\b(\d{12})\b/);
  return digits?.[1] ?? null;
}

function vpaFromText(text: string): string | null {
  const match = text.match(/\b([a-zA-Z0-9][a-zA-Z0-9._-]{1,40}@[a-zA-Z]{2,24})\b/);
  return match?.[1]?.toLowerCase() ?? null;
}

/* -------------------------------------------------------------------------- */
/* Payment links                                                              */
/* -------------------------------------------------------------------------- */

interface PaymentLink {
  vpa: string | null;
  name: string | null;
  amountMinor: number | null;
  note: string | null;
  reference: string | null;
}

/**
 * Reads a UPI intent link.
 *
 * A payment link is a request someone sent. Opening it, forwarding it or
 * importing it says nothing about whether money moved, so the direction stays
 * empty and the confirmation stays with the person.
 */
export function paymentLinkFromText(text: string): PaymentLink | null {
  const at = text.search(/upi:\/\/pay/i);
  if (at < 0) return null;
  const raw = text.slice(at).split(/\s/)[0] ?? "";
  const query = raw.slice(raw.indexOf("?") + 1);
  if (!query) return null;
  const params = new URLSearchParams(query);
  const amountRaw = params.get("am") ?? params.get("amount") ?? "";
  const parsed = amountRaw ? parseAmount(amountRaw) : null;
  const name = params.get("pn") ?? params.get("payeeName");
  return {
    vpa: (params.get("pa") ?? params.get("payeeVpa"))?.toLowerCase() ?? null,
    name: name ? tidy(decodeURIComponent(name)).slice(0, 60) : null,
    amountMinor: parsed?.ok ? parsed.minor : null,
    note: params.get("tn") ?? params.get("note"),
    reference: params.get("tr") ?? params.get("tid"),
  };
}

/* -------------------------------------------------------------------------- */
/* Invoice fields                                                             */
/* -------------------------------------------------------------------------- */

const TOTAL_LABELS = [
  /grand\s+total/i,
  /invoice\s+total/i,
  /total\s+amount/i,
  /bill\s+(?:amount|total)/i,
  /amount\s+payable/i,
  /net\s+payable/i,
  /amount\s+due/i,
  /(?<!sub\s{0,2})(?<!sub-)total/i,
];

const SUBTOTAL_LABEL =
  /(?:sub\s*-?\s*total|taxable\s+(?:value|amount)|net\s+amount|basic\s+amount|amount\s+before\s+tax)/i;
const OUTSTANDING_LABEL = /(?:balance\s+due|outstanding|due\s+amount|remaining\s+(?:amount|balance))/i;
const TERMS_LABEL = /\b(?:payment\s+terms|terms|credit\s+period)\b/i;

function amountAfterLabel(text: string, label: RegExp, window = 48): number | null {
  const global = new RegExp(label.source, "gi");
  for (const match of text.matchAll(global)) {
    const index = (match.index ?? 0) + match[0].length;
    const slice = text.slice(index, index + window);
    const money = slice.match(/(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)|\b([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?|[0-9]+\.[0-9]{2})\b/i);
    if (!money) continue;
    const token = money[1] ?? money[2] ?? "";
    const parsed = parseAmount(token);
    if (parsed.ok) return parsed.minor;
  }
  return null;
}

function taxFromText(text: string): { minor: number | null; label: string | null } {
  // Every component that was printed, so "₹180" is never labelled with only
  // the CGST half of a CGST+SGST pair.
  const percentages = [
    ...new Set(
      [...text.matchAll(/\b(cgst|sgst|igst|gst|vat)\b[^\n%]{0,12}?([0-9]{1,2}(?:\.[0-9]{1,2})?)\s*%/gi)].map(
        (match) => `${match[1].toUpperCase()} ${match[2]}%`,
      ),
    ),
  ];
  const generic = text.match(/\btax\b[^\n%]{0,12}?([0-9]{1,2}(?:\.[0-9]{1,2})?)\s*%/i);
  const label = percentages.length > 0
    ? percentages.join(" + ")
    : generic
      ? `Tax ${generic[1]}%`
      : null;

  let total = 0;
  let found = false;
  const seen = new Set<string>();
  // An explicit tax amount carries a currency marker, thousands separators or
  // paise. That keeps "GST 18%" from being read as ₹18 of tax.
  const pattern =
    /(?:cgst|sgst|igst|gst|vat|tax)\b[^\n]{0,40}?((?:₹|rs\.?|inr)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?|[0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?|[0-9]+\.[0-9]{2})/gi;
  for (const match of text.matchAll(pattern)) {
    const token = match[1].replace(/^(?:₹|rs\.?|inr)\s*/i, "");
    const key = `${match.index ?? 0}:${token.replace(/,/g, "")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const parsed = parseAmount(token);
    if (parsed.ok) {
      total += parsed.minor;
      found = true;
    }
  }
  return { minor: found ? total : null, label };
}

function partyFieldFromText(text: string, labels: RegExp): string | null {
  const match = text.match(labels);
  return cleanPartyName(match?.[1]?.replace(/[:\-–]+$/g, "").trim());
}

function lineItemsFromText(text: string): InvoiceLineItem[] {
  // Only when the document actually presents a table. A sentence with a number
  // at the end is not a line item.
  if (!/\b(?:description|item|particulars|goods|services|qty|quantity|rate|hsn)\b/i.test(text)) return [];
  const skip =
    /(?:total|subtotal|sub\s*total|tax|gst|cgst|sgst|igst|vat|discount|balance|amount\s+due|invoice|bill\s+no|date|phone|gstin|email|thank|terms|bank|ifsc|upi)/i;
  const items: InvoiceLineItem[] = [];
  for (const line of text.split(/\n+/)) {
    const value = tidy(line);
    if (value.length < 6 || items.length >= 12) continue;
    if (skip.test(value)) continue;
    const match = value.match(/^(.{3,80}?)\s+(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)$/i);
    if (!match) continue;
    if (!/[\p{L}]{3}/u.test(match[1])) continue;
    const parsed = parseAmount(match[2]);
    if (!parsed.ok || parsed.minor <= 0) continue;
    items.push({ description: tidy(match[1]).slice(0, 80), amountMinor: parsed.minor });
  }
  return items;
}

function invoiceFromText(text: string, today: string, issuedText = text): InvoiceDetails | null {
  const looksLikeInvoice =
    /\b(?:tax\s+invoice|invoice|bill|receipt)\b/i.test(text) ||
    /\b(?:gstin|gst|cgst|sgst|igst)\b/i.test(text) ||
    TOTAL_LABELS.some((label) => label.test(text));
  if (!looksLikeInvoice) return null;

  let totalMinor: number | null = null;
  for (const label of TOTAL_LABELS) {
    totalMinor = amountAfterLabel(text, label);
    if (totalMinor !== null) break;
  }

  const dueMatch = text.match(
    /(?:due\s*date|due\s*on|payment\s+due|last\s+date|देय\s+तिथि)[:\s-]{0,10}([^\n]{3,40})/i,
  );
  const explicitDue = dueMatch ? dateFromText(dueMatch[1], today) : null;

  const termsMatch = text.match(/\b(?:net|credit\s+period|terms?)[^\n]{0,12}?(\d{1,3})\s*(?:days?|din)\b/i);
  const paymentTerms = termsMatch
    ? tidy(termsMatch[0].replace(/^(?:payment\s+)?terms?\s*[:\-]?\s*/i, "")).slice(0, 60)
    : null;

  // A due date computed from stated terms is only offered when the document
  // also stated its own date; otherwise there is nothing honest to add to.
  let dueDate = explicitDue;
  let dueDateFromTerms = false;
  if (!dueDate && termsMatch) {
    const issued = dateFromText(issuedText, today);
    if (issued) {
      const date = new Date(`${issued}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + Number(termsMatch[1]));
      dueDate = date.toISOString().slice(0, 10);
      dueDateFromTerms = true;
    }
  }

  const tax = taxFromText(text);
  return {
    invoiceNo: invoiceRefFromText(text),
    subtotalMinor: amountAfterLabel(text, SUBTOTAL_LABEL),
    taxMinor: tax.minor,
    taxLabel: tax.label,
    totalMinor,
    outstandingMinor: amountAfterLabel(text, OUTSTANDING_LABEL),
    dueDate,
    dueDateFromTerms,
    paymentTerms,
    sellerName: partyFieldFromText(
      text,
      /(?:^|\n)\s*(?:from|seller|supplier|sold\s+by|billed\s+by|विक्रेता)\s*[:\-]\s*([^\n]{2,60})/i,
    ),
    buyerName: partyFieldFromText(
      text,
      /(?:^|\n)\s*(?:bill(?:ed)?\s*to|buyer|customer|party|ग्राहक)\s*[:\-]\s*([^\n]{2,60})/i,
    ),
    lineItems: lineItemsFromText(text),
    pageCount: 1,
  };
}

function sameBusiness(name: string | null, businessName: string | undefined): boolean {
  if (!name || !businessName) return false;
  const normalise = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const a = normalise(name);
  const b = normalise(businessName);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

/**
 * Picks the other side of an invoice.
 *
 * When the business is the buyer, the seller is the supplier; when it is the
 * seller, the buyer is the customer. With both sides unknown nothing is picked.
 */
function invoiceCounterparty(
  invoice: InvoiceDetails | null,
  businessName: string | undefined,
): { name: string; role: PartyRole } | null {
  if (!invoice) return null;
  if (invoice.sellerName && invoice.buyerName) {
    if (sameBusiness(invoice.buyerName, businessName)) return { name: invoice.sellerName, role: "supplier" };
    if (sameBusiness(invoice.sellerName, businessName)) return { name: invoice.buyerName, role: "customer" };
    return { name: invoice.sellerName, role: "supplier" };
  }
  if (invoice.sellerName) return { name: invoice.sellerName, role: "supplier" };
  if (invoice.buyerName) return { name: invoice.buyerName, role: "customer" };
  return null;
}

function typeOfChoice(input: {
  direction: IntakeDirection | null;
  role: PartyRole | null;
  hasParty: boolean;
  text: string;
  documentKind: DocumentKind;
}): { type: EditableTxType | null; reason: string } {
  const { direction, role, hasParty, text, documentKind } = input;

  // A bill or an "owes" sentence moves no money today: it is credit, whichever
  // direction the parties sit in.
  if (CREDIT_MARK.test(text) && role === "supplier") return { type: "credit_purchase", reason: "credit_wording" };
  if (CREDIT_MARK.test(text) && role === "customer") return { type: "credit_sale", reason: "credit_wording" };

  if (documentKind === "invoice") {
    if (role === "supplier") return { type: "credit_purchase", reason: "supplier_document" };
    if (/\b(?:bill|invoice)\s+(?:from|received)\b|\bpurchas(?:e|ed)\b|\bsupplier\b|\bvendor\b/i.test(text)) {
      return { type: "credit_purchase", reason: "supplier_document" };
    }
    return { type: "credit_sale", reason: "invoice_document" };
  }
  if (documentKind === "receipt") {
    return direction === "out"
      ? { type: "money_out", reason: "receipt_paid" }
      : { type: "money_in", reason: "receipt_received" };
  }

  if (direction === "in") {
    if (role === "customer" || hasParty) return { type: "money_in", reason: "money_in" };
    return { type: "income", reason: "no_party" };
  }
  if (direction === "out") {
    if (role === "supplier" || hasParty) return { type: "money_out", reason: "money_out" };
    return { type: "expense", reason: "no_party" };
  }
  return { type: null, reason: "no_direction" };
}

function confidenceOf(input: {
  amountMinor: number | null;
  amountCount: number;
  directionStrength: "explicit" | "weak" | "none";
  dateFromText: boolean;
  partyName: string | null;
  reference: string | null;
  vpa: string | null;
  bankMessage: boolean;
  invoice: InvoiceDetails | null;
}): { confidence: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0.25;
  if (input.amountMinor !== null) {
    score += 0.3;
    reasons.push("amount_found");
  }
  if (input.amountCount > 1) {
    score -= 0.1;
    reasons.push("several_amounts");
  }
  if (input.directionStrength === "explicit") {
    score += 0.15;
    reasons.push("direction_wording");
  } else if (input.directionStrength === "weak") {
    score += 0.05;
    reasons.push("direction_implied");
  }
  if (input.dateFromText) {
    score += 0.1;
    reasons.push("date_in_text");
  }
  if (input.partyName) {
    score += 0.1;
    reasons.push("party_named");
  }
  if (input.reference) {
    score += 0.05;
    reasons.push("reference");
  }
  if (input.vpa) {
    score += 0.02;
    reasons.push("upi_id");
  }
  if (input.bankMessage) {
    score += 0.05;
    reasons.push("bank_message");
  }
  if (input.invoice?.invoiceNo) {
    score += 0.05;
    reasons.push("invoice_number");
  }
  if (input.invoice?.taxMinor !== null && input.invoice?.taxMinor !== undefined) {
    score += 0.03;
    reasons.push("tax_read");
  }
  if (input.invoice) {
    score -= 0.05;
    reasons.push("document_not_payment");
  }
  return {
    confidence: Math.max(0, Math.min(0.95, Number(score.toFixed(2)))),
    reasons,
  };
}

/* -------------------------------------------------------------------------- */
/* Per-field evidence                                                          */
/* -------------------------------------------------------------------------- */

const DATE_SPAN =
  /\b20\d{2}-\d{2}-\d{2}\b|\b\d{1,2}[-/\s](?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[-/\s]?\d{0,4}\b|\b\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}\b/i;

function around(text: string, index: number, length: number): string | null {
  if (index < 0 || length <= 0) return null;
  const value = tidy(text.slice(Math.max(0, index - 26), Math.min(text.length, index + length + 26)));
  return value ? value.slice(0, 140) : null;
}

function firstSpan(text: string, pattern: RegExp): { index: number; length: number } | null {
  const match = text.match(pattern);
  return match?.index === undefined ? null : { index: match.index, length: match[0].length };
}

interface ReadingInput {
  text: string;
  issuedText: string;
  amountMinor: number | null;
  amountSource: "sms" | "link" | "invoice" | "marked" | "unmarked" | "none";
  date: string | null;
  dateRelative: boolean;
  partyName: string | null;
  partySource: "record" | "document" | "pattern" | "speaker" | "none";
  type: EditableTxType | null;
  typeStrength: "explicit" | "document" | "weak" | "none";
  reference: string | null;
  referenceLabelled: boolean;
  invoice: InvoiceDetails | null;
}

const AMOUNT_CONFIDENCE: Record<ReadingInput["amountSource"], number> = {
  sms: 0.95,
  link: 0.95,
  invoice: 0.9,
  marked: 0.85,
  unmarked: 0.55,
  none: 0,
};

const PARTY_CONFIDENCE: Record<ReadingInput["partySource"], number> = {
  record: 0.9,
  document: 0.88,
  pattern: 0.7,
  speaker: 0.5,
  none: 0,
};

const TYPE_CONFIDENCE: Record<ReadingInput["typeStrength"], number> = {
  explicit: 0.85,
  document: 0.78,
  weak: 0.5,
  none: 0,
};

/**
 * What each important field rests on.
 *
 * The rule is the same one the review screen follows: a printed total is worth
 * more than a currency-marked number, which is worth more than a bare number
 * next to a verb. Nothing is rounded up to certainty.
 */
export function fieldReadings(input: ReadingInput): CandidateFields {
  const moneySpan = firstSpan(input.text, MONEY_WITH_AMOUNT);
  const amount: FieldReading | null =
    input.amountMinor === null
      ? null
      : {
          confidence: AMOUNT_CONFIDENCE[input.amountSource],
          evidence: moneySpan ? around(input.text, moneySpan.index, moneySpan.length) : null,
        };

  const dateSpan = input.date ? firstSpan(input.issuedText, DATE_SPAN) : null;
  const date: FieldReading | null = input.date
    ? {
        confidence: input.dateRelative ? 0.6 : 0.85,
        evidence: dateSpan ? around(input.issuedText, dateSpan.index, dateSpan.length) : null,
      }
    : null;

  const partyAt = input.partyName ? input.text.toLowerCase().indexOf(input.partyName.toLowerCase()) : -1;
  const party: FieldReading | null = input.partyName
    ? {
        confidence: PARTY_CONFIDENCE[input.partySource],
        evidence: partyAt >= 0 ? around(input.text, partyAt, input.partyName.length) : null,
      }
    : null;

  const directionSpan = firstSpan(input.text, new RegExp(IN_WORDS.source, "i")) ??
    firstSpan(input.text, new RegExp(OUT_WORDS.source, "i"));
  const documentSpan = firstSpan(input.text, /\b(?:invoice|bill|receipt)\b/i);
  const type: FieldReading | null = input.type
    ? {
        confidence: TYPE_CONFIDENCE[input.typeStrength],
        evidence: directionSpan
          ? around(input.text, directionSpan.index, directionSpan.length)
          : documentSpan
            ? around(input.text, documentSpan.index, documentSpan.length)
            : null,
      }
    : null;

  const referenceAt = input.reference ? input.text.toUpperCase().indexOf(input.reference.toUpperCase()) : -1;
  const reference: FieldReading | null = input.reference
    ? {
        confidence: input.referenceLabelled ? 0.9 : 0.7,
        evidence: referenceAt >= 0 ? around(input.text, referenceAt, input.reference.length) : null,
      }
    : null;

  const dueSpan = firstSpan(
    input.text,
    /(?:due\s*date|due\s*on|payment\s+due|last\s*date|deय\s+तिथि)[^\n]{0,40}/i,
  );
  const dueDate: FieldReading | null = input.invoice?.dueDate
    ? {
        confidence: input.invoice.dueDateFromTerms ? 0.7 : 0.9,
        evidence: dueSpan ? around(input.text, dueSpan.index, dueSpan.length) : null,
      }
    : null;

  const totalSpan = firstSpan(
    input.text,
    /(?:grand\s+total|invoice\s+total|total\s+amount|amount\s+payable|net\s+payable|amount\s+due|(?<!sub\s{0,2})(?<!sub-)total)[^\n]{0,40}/i,
  );
  const total: FieldReading | null =
    input.invoice?.totalMinor != null
      ? {
          confidence: 0.9,
          evidence: totalSpan ? around(input.text, totalSpan.index, totalSpan.length) : null,
        }
      : null;

  const taxSpan = firstSpan(input.text, /\b(?:cgst|sgst|igst|gst|vat|tax)\b[^\n]{0,40}/i);
  const tax: FieldReading | null =
    input.invoice?.taxMinor != null
      ? {
          confidence: 0.85,
          evidence: taxSpan ? around(input.text, taxSpan.index, taxSpan.length) : null,
        }
      : null;

  return { amount, date, party, type, reference, dueDate, total, tax };
}

/**
 * Reads every candidate it can find in the text.
 *
 * Nothing is dropped silently: text that carries no amount and no direction
 * still becomes a candidate with the missing facts marked, so the review screen
 * can explain what it could not read instead of pretending there was nothing.
 */
/** A statement is reviewed card by card, so the list has a visible ceiling. */
export const MAX_CANDIDATES = 30;

const PAGE_MARKER = /^[ \t]*\[Page (\d+)\][ \t]*$/gim;

/** Splits a document at its page markers, keeping the page each part came from. */
function splitPages(source: string): { page: number | null; text: string }[] {
  const matches = [...source.matchAll(PAGE_MARKER)];
  if (matches.length === 0) return [{ page: null, text: source }];

  const sections: { page: number | null; text: string }[] = [];
  const firstAt = matches[0].index ?? 0;
  if (source.slice(0, firstAt).trim()) sections.push({ page: null, text: source.slice(0, firstAt) });
  matches.forEach((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index ?? source.length : source.length;
    sections.push({ page: Number(match[1]), text: source.slice(start, end) });
  });
  return sections;
}

/**
 * A printed invoice read as one record.
 *
 * Without this, every amount line (subtotal, each tax, the total) would become
 * its own draft and the same bill would be offered five times. The markers are
 * document markers, and a timestamped conversation is excluded so a chat that
 * happens to mention an invoice stays message-by-message.
 */
function isSingleDocument(text: string): boolean {
  const markers = (text.match(/\b(?:tax\s+invoice|invoice\s*(?:no|number|#)|bill\s+to|billed\s+to|gstin|cgst|sgst|igst)\b/gi) ?? []).length;
  if (markers < 2) return false;
  return !/(?:\[\d{1,2}\/\d{1,2}\/\d{2,4},|^\s*\d{1,2}\/\d{1,2}\/\d{2,4},\s*\d{1,2}:\d{2})/m.test(text);
}

export function extractCandidates(text: string, options: ExtractOptions): ExtractedCandidate[] {
  const today = options.today;
  const source = (text ?? "").slice(0, 60_000);
  if (!source.trim()) return [];

  const sections = splitPages(source);
  const pageCount = sections.some((section) => section.page !== null)
    ? Math.max(...sections.map((section) => section.page ?? 1))
    : 1;
  const body = sections.map((section) => section.text).join("\n\n");
  const language = detectLanguage(body);

  const singleDocument = isSingleDocument(body);
  const chunks: { text: string; speaker: string | null; page: number | null }[] = singleDocument
    ? [{ text: body.slice(0, 8000), speaker: null, page: pageCount > 1 ? 1 : null }]
    : sections.flatMap((section) =>
        toChunks(section.text).map((chunk) => ({ ...chunk, page: section.page })),
      );
  const candidates: ExtractedCandidate[] = [];
  for (const chunk of chunks) {
    if (candidates.length >= MAX_CANDIDATES) break;
    // Evidence keeps the person's own wording and numerals; parsing reads a
    // normalised copy so Hindi, Tamil or Urdu digits behave like ASCII ones.
    // A single document keeps its line breaks: "Bill To" and an item row are
    // only labels and rows at the start of their own line.
    const raw = singleDocument
      ? chunk.text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()
      : tidy(chunk.text);
    if (!raw) continue;
    const parsed = normalizeDigits(raw);

    const link = paymentLinkFromText(parsed);
    const bankMessage = BANK_LIKE.test(parsed);
    const sms = bankMessage
      ? parseSms("KHATA-INTAKE", parsed, `${today}T12:00:00Z`, {
          timeZone: options.timeZone,
          businessName: options.businessName,
        })
      : null;

    // A due date is when the bill must be paid, not when it was raised. It is
    // removed before the entry date is read, so an invoice that prints only
    // "Due date" is dated today rather than being back-dated to its deadline.
    const issuedText = parsed.replace(
      /(?:due(?:\s*date|\s*on)?|payment\s+due|last\s+date|देय\s+तिथि)[^\n]*/gi,
      "",
    );
    const invoice = invoiceFromText(parsed, today, issuedText);
    const genericMoney = moneyFromText(parsed);
    // "Avl Bal Rs 30,000" is a balance, not a payment. parseSms already refused
    // to read it as an amount; falling back to the first number would undo that.
    const balanceOnly = Boolean(sms && sms.amountMinor === null && sms.balanceMinor !== null);
    const money = balanceOnly
      ? null
      : (sms?.amountMinor ?? link?.amountMinor ?? invoice?.totalMinor ?? genericMoney?.minor ?? null);
    const amountCount = genericMoney?.count ?? (money === null ? 0 : 1);
    const directionResult = link ? { direction: null, strength: "none" as const } : directionOf(parsed);
    // parseSms speaks in credit/debit; intake speaks in in/out.
    const smsDirection: IntakeDirection | undefined =
      sms?.direction === "credit" ? "in" : sms?.direction === "debit" ? "out" : undefined;
    const direction = smsDirection ?? directionResult.direction;
    const explicitDate = dateFromText(issuedText, today);
    const counterparty = invoiceCounterparty(invoice, options.businessName);
    const partyName =
      cleanPartyName(sms?.counterpartyName) ??
      cleanPartyName(link?.name) ??
      counterparty?.name ??
      partyNameFromText(parsed, chunk.speaker);
    const role =
      counterparty?.role ??
      roleOfText(parsed) ??
      (partyName ? (direction === "out" ? "supplier" : "customer") : null);
    const documentKind = documentKindOf(parsed);
    const hasParty = Boolean(partyName);
    const { type, reason } = typeOfChoice({ direction, role, hasParty, text: parsed, documentKind });
    const reference = referenceFromText(parsed) ?? sms?.bankReference ?? link?.reference ?? null;
    const { confidence, reasons } = confidenceOf({
      amountMinor: money,
      amountCount,
      directionStrength: directionResult.strength,
      dateFromText: Boolean(explicitDate),
      partyName,
      reference,
      vpa: sms?.counterpartyVpa ?? link?.vpa ?? vpaFromText(parsed),
      bankMessage,
      invoice,
    });

    const description =
      invoice?.invoiceNo ??
      link?.note ??
      invoiceRefFromText(parsed) ??
      (raw.length > 120 ? `${raw.slice(0, 117)}…` : raw);

    if (invoice) invoice.pageCount = pageCount;

    // Where each fact came from, in the order of trust the planner uses.
    const smsName = cleanPartyName(sms?.counterpartyName);
    const linkName = cleanPartyName(link?.name);
    const amountSource: ReadingInput["amountSource"] =
      money === null
        ? "none"
        : sms?.amountMinor != null
          ? "sms"
          : link?.amountMinor != null
            ? "link"
            : invoice?.totalMinor != null && money === invoice.totalMinor
              ? "invoice"
              : MONEY_WITH_AMOUNT.test(parsed)
                ? "marked"
                : "unmarked";
    const partySource: ReadingInput["partySource"] = smsName
      ? "record"
      : linkName
        ? "record"
        : counterparty
          ? "document"
          : partyName
            ? chunk.speaker && cleanPartyName(chunk.speaker) === partyName
              ? "speaker"
              : "pattern"
            : "none";
    const typeStrength: ReadingInput["typeStrength"] =
      reason === "credit_wording" || reason === "supplier_document" || reason === "invoice_document"
        ? "document"
        : directionResult.strength === "explicit"
          ? "explicit"
          : directionResult.strength === "weak"
            ? "weak"
            : "none";
    const relativeDate = explicitDate === null && /\b(?:today|yesterday)\b|आज|कल/i.test(issuedText);
    const fields = fieldReadings({
      text: parsed,
      issuedText,
      amountMinor: money,
      amountSource,
      date: explicitDate,
      dateRelative: relativeDate,
      partyName,
      partySource,
      type,
      typeStrength,
      reference,
      referenceLabelled:
        Boolean(link?.reference) ||
        /\b(?:UTR|U\.T\.R|RRN|ref(?:erence)?|txn|tid)\b/i.test(parsed),
      invoice,
    });

    candidates.push({
      index: candidates.length,
      evidence: raw.slice(0, 400),
      amountMinor: money,
      direction,
      type,
      date: explicitDate ?? sms?.businessDate ?? today,
      dateFromText: Boolean(explicitDate),
      partyName,
      partyRole: role,
      vpa: sms?.counterpartyVpa ?? link?.vpa ?? vpaFromText(parsed),
      reference,
      invoiceRef: invoice?.invoiceNo ?? invoiceRefFromText(parsed),
      description,
      documentKind,
      invoice,
      paymentLink: Boolean(link),
      personal: PERSONAL_MARK.test(raw),
      confidence,
      reasons: [...new Set([...reasons, reason])],
      language: language.code,
      page: chunk.page,
      pageCount,
      fields,
    });
  }

  return candidates;
}
