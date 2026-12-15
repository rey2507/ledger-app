/**
 * What a Ledger AI question asks for.
 *
 * This is a deterministic reader, not a model call. It decides which figures
 * the server must compute before any text is generated, so the model never
 * chooses which ledger query runs and never sees more than one question's
 * worth of data.
 *
 * Keywords cover English, Devanagari Hindi/Marathi and romanised Hindi, because
 * a spoken question often arrives as "kitna paisa aaya is mahine" with no
 * Devanagari at all. The ten priority Indian languages are read from
 * `lexicon.ts`, and only after every English and Hindi check has declined the
 * question: new vocabulary can add an answer where there was none, but it can
 * never take a question away from an intent that already matched.
 */

import type { PeriodKind } from "./period";
import {
  isNativeWriteRequest,
  nativeIntentOf,
  nativeMixedIntentOf,
  nativeMixedPeriodOf,
  nativePeriodOf,
} from "./lexicon";

export type LedgerIntent =
  | "received"
  | "spent"
  | "profit"
  | "receivable"
  | "payable"
  | "balances"
  | "biggest_expenses"
  | "compare"
  | "pending"
  | "summary"
  | "verification"
  | "party"
  | "record"
  | "greeting"
  | "unknown";

export interface ParsedQuestion {
  intent: LedgerIntent;
  period: PeriodKind;
  /** True when the question names a person, so the party path handles it. */
  partyName?: string;
}

const WRITE_START = /^(?:record|add|log|enter|note|create|likho|likh|jama|jod|darj)\b/i;
const WRITE_WORD = /(?:record|add entry|likho|likh do|darj karo|jama karo|jod do)/i;

const ROMAN_WEEK = /\b(?:is hafte|iss hafte|hafte|hafta|last week|previous week|pichle hafte|pichhle hafte)\b/i;
const ROMAN_MONTH = /\b(?:is mahine|iss mahine|mahine|mahina|month|last month|pichle mahine|pichhle mahine)\b/i;
const ROMAN_TODAY = /\b(?:aaj|today|kal|yesterday)\b/i;

function periodOf(text: string): PeriodKind {
  if (/(last month|previous month|पिछले महीने|पिछले माह|guzre mahine|pichle mahine|pichhle mahine)/i.test(text)) {
    return "last_month";
  }
  if (/(last week|previous week|पिछले हफ्ते|पिछले सप्ताह|pichle hafte|pichhle hafte)/i.test(text)) {
    return "last_week";
  }
  if (/(yesterday|कल|kal\b)/i.test(text) && !/\baaj\b|\btoday\b/i.test(text)) {
    return "yesterday";
  }
  if (/(today|आज|aaj\b)/i.test(text)) return "today";
  if (/(this week|is hafte|iss hafte|is saptah|इस हफ्ते|इस सप्ताह|hafte|week)/i.test(text)) {
    return "week";
  }
  if (/(this year|is saal|iss saal|इस साल|साल|year)/i.test(text)) return "year";
  if (/(all time|ever|ab tak|अब तक|कुल अब तक|overall)/i.test(text)) return "all";
  if (ROMAN_MONTH.test(text) || /(महीने|महीना|माह)/.test(text)) return "month";
  if (ROMAN_WEEK.test(text) || ROMAN_TODAY.test(text)) return "week";
  const native = nativePeriodOf(text);
  if (native) return native;
  const mixedNative = nativeMixedPeriodOf(text);
  if (mixedNative) return mixedNative;
  return "default";
}

const GREETING = /^(?:hi|hello|hey|namaste|namaskar|नमस्ते|नमस्कार|hey there)\b/i;

export function parseLedgerQuestion(question: string): ParsedQuestion {
  const text = question.trim();
  const period = periodOf(text);

  if (GREETING.test(text) && text.split(/\s+/).length <= 4) {
    return { intent: "greeting", period };
  }

  if (WRITE_START.test(text) || (WRITE_WORD.test(text) && /\d/.test(text))) {
    return { intent: "record", period };
  }

  // A write verb in a tier-1 language is also a write request. Checked here,
  // before any read intent, so a question that mentions an amount is never
  // answered as a total.
  if (isNativeWriteRequest(text)) {
    return { intent: "record", period };
  }

  if (/(compare|comparison|versus|\bvs\b|तुलना|muqabla|pichle mahine se)/i.test(text)) {
    // "Compare this month with last month" names both periods. The one being
    // compared is the current one, so the older mention must not win above.
    const compared: PeriodKind = /(this month|is mahine|iss mahine|इस महीने)/i.test(text)
      ? "month"
      : /(this week|is hafte|iss hafte|इस हफ्ते)/i.test(text)
        ? "week"
        : period;
    return { intent: "compare", period: compared };
  }

  if (/(biggest expense|largest expense|top expense|most spen[dt]|where.*spend|सबसे ज़्यादा खर्च|sabse zyada kharch|kharch kahan)/i.test(text)) {
    return { intent: "biggest_expenses", period };
  }

  if (/(pending|unpaid|overdue|due bill|बकाया बिल|baki bill|bills? due)/i.test(text)) {
    return { intent: "pending", period };
  }

  if (/(profit|margin|मुनाफ़|मुनाफा|लाभ|नफ़ा|nafa|munafa)/i.test(text)) {
    return { intent: "profit", period };
  }

  if (/(how much (?:did|have) i (?:spend|pay)|spent|expenses?|खर्च|kharch|kharcha)/i.test(text)) {
    return { intent: "spent", period };
  }

  if (/(how much (?:money )?(?:did|have) i (?:receive|get|earn)|receive[ds]?\b|money in|came in|आया|मिला|kamai|aaya|aya\b)/i.test(text)) {
    return { intent: "received", period };
  }

  if (/(who owes|owes? me|receivable|outstanding|collect|बकाया|मिलना|udhaar|udhar|vasool)/i.test(text)) {
    return { intent: "receivable", period };
  }

  if (/(i owe|payable|to pay supplier|देना है|dena hai|supplier ko dena)/i.test(text)) {
    return { intent: "payable", period };
  }

  if (/(cash|bank|balance|where.*money|शेष|नकद|बैंक|paisa kahan|kitna paisa hai)/i.test(text)) {
    return { intent: "balances", period };
  }

  if (/(summar|performance|overview|how.*business|सारांश|business kaisa|kaisa chal raha)/i.test(text)) {
    return { intent: "summary", period };
  }

  if (/(verif|evidence|proof|सत्यापन|प्रमाण)/i.test(text)) {
    return { intent: "verification", period };
  }

  // Tier-1 languages. Reached only after every rule above said no, so an
  // existing English, Hindi or romanised-Hindi intent always wins.
  const nativeIntent = nativeIntentOf(text) ?? nativeMixedIntentOf(text);
  if (nativeIntent) {
    return { intent: nativeIntent, period };
  }

  // A name question is left to the existing party resolver, which never guesses
  // between two people and never borrows another tenant's balance.
  if (
    /(?:does|did|what does|how much does)\s+.+\s+(?:owe|pay)/i.test(text) ||
    /(?:outstanding|balance|dues?|account)\s+(?:for|of)\s+/i.test(text) ||
    /(?:what about|tell me about)\s+/i.test(text)
  ) {
    return { intent: "party", period };
  }

  return { intent: "unknown", period };
}

/** True when a question asks to change the books. Never answered by a model. */
export function isWriteRequest(question: string): boolean {
  return parseLedgerQuestion(question).intent === "record";
}
