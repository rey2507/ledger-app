/**
 * Deterministic bank-SMS parser.
 *
 * The phone is a sensor, not a judge: it drops obvious OTP and promotional
 * messages and uploads the rest. Everything below decides what a message means,
 * and it is the single definition of that decision for the web app, the API and
 * the tests. Nothing here calls a network service, and no language model is
 * involved.
 *
 * Design rules
 * ------------
 * - Never guess silently. A missing amount or direction makes the message
 *   `not_transaction`, not a low-confidence payment.
 * - The transaction amount and the available balance are extracted separately;
 *   a balance can never become the payment amount.
 * - OTP, password and verification-code messages are classified before any
 *   amount is read, so their contents are never used to build a transaction.
 * - Confidence is a sum of observable facts with named reasons, so the UI can
 *   explain why a message is only a proposal.
 */

import { DEFAULT_TIMEZONE, zonedToUtc } from "../timezone";

export const SMS_PARSER_VERSION = "1.0.0";
export const SMS_TIMEZONE = DEFAULT_TIMEZONE;

export type SmsClassification =
  | "transaction"
  | "otp"
  | "promotional"
  | "not_transaction"
  | "unknown_sender";

export type SmsDirection = "credit" | "debit";
export type SmsConfidenceBand = "high" | "medium" | "low";

export interface ParsedSms {
  classification: SmsClassification;
  senderNormalised: string;
  bankCode: string | null;
  bankName: string | null;
  language: "en" | "hi";
  amountMinor: number | null;
  currency: string | null;
  direction: SmsDirection | null;
  occurredAt: string | null;
  businessDate: string | null;
  timeKnown: boolean;
  upiReference: string | null;
  bankReference: string | null;
  accountHint: string | null;
  counterpartyName: string | null;
  counterpartyVpa: string | null;
  narration: string;
  balanceMinor: number | null;
  isInternalTransfer: boolean;
  isReversal: boolean;
  confidence: number;
  confidenceBand: SmsConfidenceBand;
  reasons: string[];
}

export interface ParseOptions {
  /** Business name, used only to recognise a transfer to the business's own account. */
  businessName?: string;
  timeZone?: string;
}

/* -------------------------------------------------------------------------- */
/* Sender identity                                                            */
/* -------------------------------------------------------------------------- */

const BANK_BY_SENDER: Record<string, { code: string; name: string }> = {
  HDFCBK: { code: "HDFC", name: "HDFC Bank" },
  HDFC: { code: "HDFC", name: "HDFC Bank" },
  ICICIB: { code: "ICICI", name: "ICICI Bank" },
  ICICI: { code: "ICICI", name: "ICICI Bank" },
  SBINB: { code: "SBI", name: "State Bank of India" },
  SBIINB: { code: "SBI", name: "State Bank of India" },
  SBI: { code: "SBI", name: "State Bank of India" },
  AXISBK: { code: "AXIS", name: "Axis Bank" },
  AXIS: { code: "AXIS", name: "Axis Bank" },
  KOTAKB: { code: "KOTAK", name: "Kotak Mahindra Bank" },
  KOTAK: { code: "KOTAK", name: "Kotak Mahindra Bank" },
  PNBSMS: { code: "PNB", name: "Punjab National Bank" },
  PNB: { code: "PNB", name: "Punjab National Bank" },
  BOBSMS: { code: "BOB", name: "Bank of Baroda" },
  BOB: { code: "BOB", name: "Bank of Baroda" },
  CANBNK: { code: "CANARA", name: "Canara Bank" },
  CANARA: { code: "CANARA", name: "Canara Bank" },
  IDBIBK: { code: "IDBI", name: "IDBI Bank" },
  YESBNK: { code: "YES", name: "Yes Bank" },
  INDUSB: { code: "INDUSIND", name: "IndusInd Bank" },
  RBLBNK: { code: "RBL", name: "RBL Bank" },
  UNIONB: { code: "UNION", name: "Union Bank of India" },
  CENTBK: { code: "CENTRAL", name: "Central Bank of India" },
  IOBANK: { code: "IOB", name: "Indian Overseas Bank" },
  PAYTMB: { code: "PAYTM", name: "Paytm Payments Bank" },
  PHONEPE: { code: "PHONEPE", name: "PhonePe" },
  AMZNPY: { code: "AMAZONPAY", name: "Amazon Pay" },
  AIRTEL: { code: "AIRTEL", name: "Airtel Payments Bank" },
  JUPITER: { code: "JUPITER", name: "Jupiter" },
  FIBNBK: { code: "FIB", name: "Federal Bank" },
};

const SENDER_PREFIX = /^(?:AD|VM|AX|JD|TM|BZ|MM|BT|CP|TA|VK|AO|BW|GL)-/i;
const SENDER_SUFFIX = /-(?:S|T|P|G|I|N)$/i;

export function normaliseSender(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(SENDER_PREFIX, "")
    .replace(SENDER_SUFFIX, "");
}

export function bankForSender(raw: string): { code: string; name: string } | null {
  const normalised = normaliseSender(raw);
  const direct = BANK_BY_SENDER[normalised];
  if (direct) return direct;
  // A few operators append a two-letter circle code (HDFCBK-S etc.).
  for (const [key, value] of Object.entries(BANK_BY_SENDER)) {
    if (normalised.startsWith(key)) return value;
  }
  return null;
}

function looksLikeBankSender(raw: string): boolean {
  return /^[A-Z]{2}-[A-Z0-9]{4,10}(?:-[A-Z])?$/.test(raw.trim().toUpperCase());
}

/* -------------------------------------------------------------------------- */
/* Text helpers                                                               */
/* -------------------------------------------------------------------------- */

const CREDIT_WORDS =
  /\b(?:credited|credit|received|receipt|deposited|deposit|refund(?:ed)?|reversal|reversed|cashback|added|inward)\b/i;
const DEBIT_WORDS =
  /\b(?:debited|debit|withdrawn|withdrawal|paid|sent|spent|purchase[ds]?|outward|transferred|payment of)\b/i;
const CREDIT_WORDS_HI = /(?:जमा|क्रेडिट|प्राप्त|मिले|आय)/;
const DEBIT_WORDS_HI = /(?:निकासी|डेबिट|भुगतान|खर्च|भेजे|गए)/;

const OTP_WORDS =
  /\b(?:otp|o\.t\.p|one[\s-]?time\s+(?:password|code)|verification\s+code|login\s+code|auth(?:entication)?\s+code|passcode|do\s+not\s+share|never\s+share)\b/i;
const OTP_WORDS_HI = /(?:ओटीपी|सत्यापन\s+कोड|पासवर्ड|साझा\s+न\s+करें)/;

const PROMO_WORDS =
  /\b(?:offer|discount|loan|insurance|pre[\s-]?approved|apply now|click here|unsubscribe|limited period|t&c|cashback offer|win(?:ner)?|voucher|coupon)\b/i;

const BALANCE_WORDS = /(?:avl|avail|available|closing|ledger|running)?\s*bal(?:ance)?\b/i;

/* -------------------------------------------------------------------------- */
/* Amounts                                                                    */
/* -------------------------------------------------------------------------- */

interface AmountHit {
  minor: number;
  index: number;
  raw: string;
  balance: boolean;
}

const CURRENCY_AMOUNT =
  /(?:₹|rs\.?|inr|usd|aed|gbp|eur|\$)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi;
// A bare number after a direction word is often an account or reference, not
// money. This fallback therefore insists on a currency marker.
const DIRECTION_AMOUNT =
  /\b(?:debited|credited|paid|received|sent|deposited|withdrawn|spent)\b[^0-9₹]{0,24}(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi;
const BALANCE_TEXT =
  /(?:avl|avail(?:able)?|closing|running|ledger)\s*bal(?:ance)?\s*(?:is|:|-)?\s*(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi;

function toMinor(raw: string): number | null {
  const cleaned = raw.replace(/,/g, "");
  if (!/^[0-9]+(?:\.[0-9]{1,2})?$/.test(cleaned)) return null;
  const [whole, fraction = ""] = cleaned.split(".");
  const minor = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  if (!Number.isSafeInteger(minor) || minor <= 0) return null;
  if (minor > 1_000_000_000_000) return null;
  return minor;
}

function amountHits(body: string): AmountHit[] {
  const hits: AmountHit[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(CURRENCY_AMOUNT)) {
    const value = toMinor(match[1]);
    if (value === null) continue;
    const index = match.index ?? 0;
    const key = `${index}:${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const before = body.slice(Math.max(0, index - 32), index);
    // A balance is only a balance when its label sits immediately before the
    // number. "Avl Bal: INR 5,000, spent INR 200" must not hide the payment.
    const balance = BALANCE_WORDS.test(before) &&
      /(?:avl|avail|available|closing|running|ledger)?\s*bal(?:ance)?\s*(?:is|:|-)?\s*(?:₹|rs\.?|inr)?\s*$/i.test(
        before,
      );
    hits.push({ minor: value, index, raw: match[0], balance });
  }
  for (const match of body.matchAll(DIRECTION_AMOUNT)) {
    const value = toMinor(match[1]);
    if (value === null) continue;
    const index = match.index ?? 0;
    const key = `${index}:${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ minor: value, index, raw: match[0], balance: false });
  }
  return hits.sort((a, b) => a.index - b.index);
}

function balanceFrom(body: string): number | null {
  for (const match of body.matchAll(BALANCE_TEXT)) {
    const value = toMinor(match[1]);
    if (value !== null) return value;
  }
  const labelled = body.match(/bal(?:ance)?\s*(?:is|:|-)?\s*(?:₹|rs\.?|inr)\s*([0-9][0-9,]*\.[0-9]{1,2})/i);
  return labelled ? toMinor(labelled[1]) : null;
}

function directionPositions(body: string): { position: number; direction: SmsDirection }[] {
  const found: { position: number; direction: SmsDirection }[] = [];
  // Fresh global copies: the shared expressions are used with `.test()` too and
  // a stateful lastIndex would make classification depend on call order.
  for (const match of body.matchAll(new RegExp(CREDIT_WORDS.source, "gi"))) {
    if (match.index !== undefined) found.push({ position: match.index, direction: "credit" });
  }
  for (const match of body.matchAll(new RegExp(DEBIT_WORDS.source, "gi"))) {
    if (match.index !== undefined) found.push({ position: match.index, direction: "debit" });
  }
  for (const match of body.matchAll(new RegExp(CREDIT_WORDS_HI.source, "g"))) {
    if (match.index !== undefined) found.push({ position: match.index, direction: "credit" });
  }
  for (const match of body.matchAll(new RegExp(DEBIT_WORDS_HI.source, "g"))) {
    if (match.index !== undefined) found.push({ position: match.index, direction: "debit" });
  }
  return found.sort((a, b) => a.position - b.position);
}

/* -------------------------------------------------------------------------- */
/* Dates, references, counterparties                                          */
/* -------------------------------------------------------------------------- */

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

function parseDate(body: string, receivedAt: string, timeZone: string): {
  businessDate: string;
  time: string;
  timeKnown: boolean;
  explicit: boolean;
} {
  let day: number | null = null;
  let month: number | null = null;
  let year: number | null = null;

  const iso = body.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  }

  if (day === null) {
    const named = body.match(
      /\b(\d{1,2})[-\s/](jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[-\s/](\d{2,4})\b/i,
    );
    if (named) {
      day = Number(named[1]);
      month = MONTHS[named[2].toLowerCase()] ?? null;
      year = Number(named[3]);
    }
  }

  if (day === null) {
    const numeric = body.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/);
    if (numeric) {
      const first = Number(numeric[1]);
      const second = Number(numeric[2]);
      // Indian bank messages are day-first. Only an impossible first component
      // switches the interpretation.
      if (first > 12 && second <= 12) {
        day = first;
        month = second;
      } else if (second > 12 && first <= 12) {
        day = second;
        month = first;
      } else {
        day = first;
        month = second;
      }
      year = Number(numeric[3]);
    }
  }

  if (year !== null && year < 100) year += 2000;

  const timeMatch = body.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?\b/i);
  let time = "12:00";
  let timeKnown = false;
  if (timeMatch) {
    let hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    const meridiem = timeMatch[3]?.toLowerCase();
    if (meridiem === "pm" && hour < 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
    if (hour >= 0 && hour < 24 && minute >= 0 && minute < 60) {
      time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      timeKnown = true;
    }
  }

  let date = day !== null && month !== null && year !== null ? isoDate(year, month, day) : null;
  const explicit = date !== null;
  if (!date) {
    const received = new Date(receivedAt);
    date = (Number.isNaN(received.getTime()) ? new Date() : received)
      .toLocaleDateString("en-CA", { timeZone });
  }
  return { businessDate: date, time, timeKnown, explicit };
}

function extractReferences(body: string): {
  upiReference: string | null;
  bankReference: string | null;
  accountHint: string | null;
  counterpartyVpa: string | null;
} {
  const upiLabelled =
    body.match(/\b(?:UTR|U\.T\.R|RRN|UPI\s*(?:ref(?:erence)?|txn|transaction)?\s*(?:no|id)?)[:\s#-]*([0-9]{12})\b/i) ??
    body.match(/\b(?:ref(?:erence)?\s*(?:no|number|id)?)[:\s#-]*([0-9]{12})\b/i);
  const generic = body.match(/\b(\d{12})\b/);
  const upiReference = (upiLabelled?.[1] ?? generic?.[1] ?? null) || null;

  let bankReference: string | null = null;
  const bankRef = body.match(/\b(?:ref(?:erence)?\s*(?:no|number|id)?|txn\s*(?:id|no))\s*[:\s#-]*([A-Z0-9]{6,22})\b/i);
  if (bankRef && /[A-Z]/i.test(bankRef[1])) bankReference = bankRef[1].toUpperCase();
  if (!bankReference && upiReference) bankReference = upiReference;

  const account = body.match(
    /\b(?:a\/c|acct|account|card)\s*(?:no\.?|number)?\s*(?:ending|xx|\*+)?[\s:-]*([0-9]{3,4})\b/i,
  );
  const accountHint = account?.[1] ?? null;

  const vpaMatch = body.match(/\b([a-zA-Z0-9][a-zA-Z0-9._-]{1,40}@[a-zA-Z]{2,24})\b/);
  const counterpartyVpa = vpaMatch?.[1]?.toLowerCase() ?? null;

  return { upiReference, bankReference, accountHint, counterpartyVpa };
}

const NOT_A_NAME =
  /^(?:upi|imps|neft|rtgs|bank|a\/c|account|payment|transfer|ref|txn|txnid|success|successful|your|the|and|for|via|using|info)$/i;

function cleanName(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let value = raw
    .replace(/\s+/g, " ")
    .replace(/^(?:m\/s|messrs)\.?\s+/i, "")
    .replace(/\s+(?:via|using|ref|reference|upi|neft|imps|rtgs)\b.*$/i, "")
    .replace(/[.,;:]+$/g, "")
    .trim();
  if (value.length < 2 || value.length > 60) return null;
  if (NOT_A_NAME.test(value)) return null;
  if (/^\d+$/.test(value)) return null;
  if (!/[a-z]/i.test(value)) return null;
  if (value === value.toUpperCase() && value.length > 3) {
    value = value
      .toLowerCase()
      .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  }
  return value;
}

function extractCounterparty(body: string): string | null {
  const parenthetical = body.match(
    /\b(?:from|to|by|at)\s+([A-Za-z][A-Za-z .&'-]{1,40}?)\s*\(([^)]+@[^)]+)\)/i,
  );
  const fromParenthetical = cleanName(parenthetical?.[1]);
  if (fromParenthetical) return fromParenthetical;

  const upiParts = body.match(
    /\b(?:UPI|IMPS|NEFT|RTGS)\/(?:P2M|P2A|DR|CR)?\/?[0-9]*\/([^/]{2,50})\//i,
  );
  const fromParts = cleanName(upiParts?.[1]);
  if (fromParts) return fromParts;

  const info = body.match(/\bInfo[:\s]+([^.;|]{2,50})/i);
  const fromInfo = cleanName(info?.[1]);
  if (fromInfo) return fromInfo;

  const named =
    body.match(
      /\b(?:received from|paid to|payment to|sent to|transferred to|from|to|by|at)\s+([A-Za-z][A-Za-z .&'()\/-]{2,50}?)(?=\s+(?:on|via|using|ref|with|for|UPI|Rs|INR|₹)\b|[.,;]|$)/i,
    ) ?? null;
  return cleanName(named?.[1]);
}

/* -------------------------------------------------------------------------- */
/* Classification                                                             */
/* -------------------------------------------------------------------------- */

function confidenceBand(score: number): SmsConfidenceBand {
  if (score >= 0.8) return "high";
  if (score >= 0.55) return "medium";
  return "low";
}

function isOtp(body: string): boolean {
  return OTP_WORDS.test(body) || OTP_WORDS_HI.test(body);
}

function isPromotional(body: string): boolean {
  return PROMO_WORDS.test(body) && !CREDIT_WORDS.test(body) && !DEBIT_WORDS.test(body);
}

function detectLanguage(body: string): "en" | "hi" {
  return /[\u0900-\u097F]/.test(body) ? "hi" : "en";
}

/**
 * Parses one message. Pure: the same input always produces the same result, so
 * a stored event can be re-parsed and compared after a parser upgrade.
 */
export function parseSms(
  sender: string,
  body: string,
  receivedAt: string,
  options: ParseOptions = {},
): ParsedSms {
  const timeZone = options.timeZone ?? SMS_TIMEZONE;
  const text = (body ?? "").replace(/\s+/g, " ").trim();
  const narration = text.slice(0, 500);
  const senderNormalised = normaliseSender(sender);
  const bank = bankForSender(sender);
  const language = detectLanguage(text);

  const base: ParsedSms = {
    classification: "not_transaction",
    senderNormalised,
    bankCode: bank?.code ?? null,
    bankName: bank?.name ?? null,
    language,
    amountMinor: null,
    currency: null,
    direction: null,
    occurredAt: null,
    businessDate: null,
    timeKnown: false,
    upiReference: null,
    bankReference: null,
    accountHint: null,
    counterpartyName: null,
    counterpartyVpa: null,
    narration,
    balanceMinor: null,
    isInternalTransfer: false,
    isReversal: false,
    confidence: 0,
    confidenceBand: "low",
    reasons: [],
  };

  if (!text) return { ...base, reasons: ["empty_message"] };

  // Before any amount is read. An OTP is never a transaction, whatever else the
  // message contains and whatever the amount says.
  if (isOtp(text)) {
    return { ...base, classification: "otp", reasons: ["otp_message"] };
  }

  const amounts = amountHits(text);
  const directions = directionPositions(text);

  if (amounts.length === 0 || directions.length === 0) {
    const promo = isPromotional(text);
    return {
      ...base,
      classification: promo ? "promotional" : "not_transaction",
      balanceMinor: balanceFrom(text),
      reasons: [promo ? "promotional_message" : "no_transaction_signals"],
    };
  }

  const transactional = amounts.filter((hit) => !hit.balance);
  if (transactional.length === 0) {
    return {
      ...base,
      classification: "not_transaction",
      balanceMinor: amounts.find((hit) => hit.balance)?.minor ?? null,
      reasons: ["balance_only"],
    };
  }

  // Pick a direction and an amount from the same part of the message. When the
  // two disagree, the message is ambiguous and confidence drops accordingly.
  let best:
    | { hit: AmountHit; direction: SmsDirection; distance: number; ambiguous: boolean }
    | null = null;
  for (const hit of transactional) {
    for (const word of directions) {
      const distance = Math.abs(hit.index - word.position);
      const ambiguous =
        directions.some((other) => other.direction !== word.direction && Math.abs(other.position - hit.index) < 24);
      if (!best || distance < best.distance) {
        best = { hit, direction: word.direction, distance, ambiguous };
      }
    }
  }
  if (!best) {
    return { ...base, classification: "not_transaction", reasons: ["no_amount_direction_pair"] };
  }

  const reasons: string[] = [];
  const reference = extractReferences(text);
  const date = parseDate(text, receivedAt, timeZone);
  const counterpartyName = extractCounterparty(text);
  const lower = text.toLowerCase();
  const businessName = options.businessName?.trim().toLowerCase() ?? "";

  const isReversal = /\b(?:reversal|reversed|refund(?:ed)?|chargeback|returned)\b/i.test(text);
  const isInternalTransfer =
    /\b(?:self|own account|internal transfer|between your accounts|to your account|from your account)\b/i.test(text) ||
    (businessName.length >= 3 && lower.includes(businessName)) ||
    (!reference.counterpartyVpa && /\btransfer\b/i.test(text) && /\bself\b/i.test(text));

  let confidence = 0.35;
  if (bank) {
    confidence += 0.2;
    reasons.push(`known_bank:${bank.code}`);
  } else if (looksLikeBankSender(sender)) {
    confidence += 0.05;
    reasons.push("unrecognised_bank_sender");
  } else {
    confidence -= 0.15;
    reasons.push("unknown_sender");
  }

  if (date.explicit) {
    confidence += 0.15;
    reasons.push("explicit_date");
  } else {
    reasons.push("date_from_received_at");
  }
  if (date.timeKnown) {
    confidence += 0.05;
    reasons.push("explicit_time");
  }
  if (reference.upiReference) {
    confidence += 0.12;
    reasons.push("upi_reference");
  }
  if (reference.counterpartyVpa) {
    confidence += 0.06;
    reasons.push("counterparty_vpa");
  }
  if (counterpartyName) {
    confidence += 0.08;
    reasons.push("counterparty_name");
  }
  if (best.ambiguous) {
    confidence -= 0.25;
    reasons.push("ambiguous_direction");
  }
  if (transactional.length > 1) confidence -= 0.05;
  if (isReversal) reasons.push("reversal_or_refund");
  if (isInternalTransfer) reasons.push("possible_internal_transfer");
  if (reference.accountHint) reasons.push(`account_hint:${reference.accountHint}`);

  confidence = Math.max(0, Math.min(0.97, Number(confidence.toFixed(2))));
  const received = new Date(receivedAt);
  const occurredAt =
    date.businessDate && date.time
      ? zonedToUtc(date.businessDate, date.time, timeZone)
      : Number.isNaN(received.getTime())
        ? null
        : received.toISOString();

  return {
    ...base,
    classification: bank ? "transaction" : looksLikeBankSender(sender) ? "transaction" : "unknown_sender",
    bankCode: bank?.code ?? null,
    bankName: bank?.name ?? null,
    amountMinor: best.hit.minor,
    currency: /usd|\$|aed|gbp|eur/i.test(text) && !/inr|₹|rs\.?/i.test(text) ? "OTHER" : "INR",
    direction: best.direction,
    occurredAt,
    businessDate: date.businessDate,
    timeKnown: date.timeKnown,
    upiReference: reference.upiReference,
    bankReference: reference.bankReference,
    accountHint: reference.accountHint,
    counterpartyName,
    counterpartyVpa: reference.counterpartyVpa,
    balanceMinor: balanceFrom(text),
    isInternalTransfer,
    isReversal,
    confidence,
    confidenceBand: confidenceBand(confidence),
    reasons: [...new Set(reasons)],
  };
}

/** Normalises a person or merchant name for comparison (not for display). */
export function normaliseMerchantName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097F ]+/g, " ")
    .replace(/\b(?:pvt|private|ltd|limited|llp|and|&)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
