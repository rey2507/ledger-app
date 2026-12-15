/**
 * The typed shape of one Ledger AI question.
 *
 * Before this module, two engines read the same sentence with two sets of
 * regular expressions. This is now the only place that turns words into a
 * question. `intent.ts` keeps the keyword rules; this module adds a party, a
 * custom date range, an amount, a reference and filters, and checks every field
 * before any query runs.
 *
 * Three rules:
 *
 *   - the rules run first, so the ordinary question never needs a model;
 *   - a model may only return this object, and `validateQueryPlan` refuses
 *     anything that does not match it exactly;
 *   - a `record` plan is a link to the review screen, never a write.
 *
 * The module is pure. It reads no database, no clock and no environment.
 */

import { parseLedgerQuestion } from "./intent";
import { extractNativeParty, nativeRetrievalOf, normalizeNativeText } from "./lexicon";
import { daysBetween, rangeFor, type DateRange, type PeriodKind } from "./period";

/** Intents that only read. None of them can change the books. */
export type RetrievalIntent =
  | "search_transactions"
  | "unmatched_payments"
  | "duplicate_candidates"
  | "suggest_classification"
  | "explain_reconciliation";

export type PlanIntent =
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
  | "unknown"
  | RetrievalIntent;

export const PLAN_INTENTS: readonly PlanIntent[] = [
  "received",
  "spent",
  "profit",
  "receivable",
  "payable",
  "balances",
  "biggest_expenses",
  "compare",
  "pending",
  "summary",
  "verification",
  "party",
  "record",
  "greeting",
  "unknown",
  "search_transactions",
  "unmatched_payments",
  "duplicate_candidates",
  "suggest_classification",
  "explain_reconciliation",
];

export type PlanRange =
  | { kind: "preset"; preset: PeriodKind }
  | { kind: "custom"; from: string; to: string }
  | { kind: "last_days"; days: number };

export interface QueryPlan {
  version: 1;
  intent: PlanIntent;
  /** `balance` asks for money; `verification` asks what backs it. */
  focus: "balance" | "verification";
  range: PlanRange;
  compareTo: PlanRange | null;
  party: {
    /** The words the person said. Never an id chosen by a model. */
    text: string | null;
    /** Filled only by the resolver, inside this business. */
    partyId: string | null;
    side: "customer" | "supplier" | "either";
  };
  amount: {
    minor: number | null;
    toMinor: number | null;
    relation: "exact" | "at_least" | "at_most" | "between" | "none";
  };
  reference: string | null;
  filters: {
    status: "posted" | "any";
    verification: "any" | "authoritative" | "unverified";
    source: "any" | "statement" | "sms" | "manual";
    /** The entry type, or `any`. Never a word list from a model. */
    type: PlanType;
    accountId: string | null;
    categoryId: string | null;
    limit: number;
  };
  confidence: number;
  source: "rules" | "model";
}

/** The transaction types the ledger stores. `any` means no type filter. */
export type PlanType =
  | "any"
  | "money_in"
  | "money_out"
  | "income"
  | "expense"
  | "credit_sale"
  | "credit_purchase"
  | "transfer";

export type PlanProblem = "unknown" | "ambiguous" | "invalid" | "out_of_scope";

export type PlanResult =
  | { ok: true; plan: QueryPlan }
  | { ok: false; reason: PlanProblem; detail?: string };

/** The most a plan may ask for at once. */
export const MAX_PLAN_ROWS = 50;
/** The furthest back a plan may look. */
export const MAX_PLAN_DAYS = 5 * 366;

/**
 * An id from a plan is opaque, but it is still bounded. A model may return an
 * account, category or party id; it may not return a huge string or punctuation
 * that no ledger id contains.
 */
const PLAN_IDENTIFIER = /^[A-Za-z0-9_-]{1,80}$/;
export function isPlanIdentifier(value: unknown): value is string {
  return typeof value === "string" && PLAN_IDENTIFIER.test(value);
}

/** ₹900 crore, the ceiling the ledger already uses. */
export const MAX_AMOUNT_MINOR = 90_000_000_000;

/* -------------------------------------------------------------------------- */
/* Party name extraction                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Words that look like a name but are part of the question. Without this list
 * "who owes me" would ask about a person called "who".
 */
const NOT_A_NAME = new Set([
  "who",
  "what",
  "how",
  "much",
  "many",
  "which",
  "when",
  "where",
  "why",
  "profit",
  "loss",
  "balance",
  "cash",
  "bank",
  "payment",
  "payments",
  "invoice",
  "invoices",
  "bill",
  "bills",
  "entry",
  "entries",
  "transaction",
  "transactions",
  "money",
  "total",
  "today",
  "yesterday",
  "week",
  "month",
  "year",
  "all",
  "show",
  "list",
  "find",
  "get",
  "give",
  "me",
  "my",
  "our",
  "recent",
  "latest",
  "last",
  "past",
  "previous",
  "days",
  "day",
  "above",
  "below",
  "over",
  "under",
  "between",
  "from",
  "to",
  "of",
  "paid",
  "pay",
  "only",
  "top",
  "first",
]);

/** A name must be plain words, with no stop word in it. */
function plausibleName(name: string): boolean {
  const words = name.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 5) return false;
  if (words.every((word) => NOT_A_NAME.has(word))) return false;
  if (words.some((word) => NOT_A_NAME.has(word) || /^\d+$/.test(word))) return false;
  return /\p{L}/u.test(name);
}

function cleanName(raw: string): string {
  return raw
    .replace(/[?!.,]+$/g, "")
    .replace(/\b(?:the|my|our|this|that)\s+/gi, "")
    .replace(/\b(?:customer|supplier|client|vendor|party)\s+/gi, "")
    .replace(/\b(?:the\s+)?(?:customer|supplier|client|vendor|party)\b.*$/i, "")
    .replace(/['’]s$/i, "")
    .replace(/\b(?:payment|invoice|bill|amount|account|balance|dues?)\b.*$/i, "")
    .replace(/\s+(?:owe|owes|paid|pay|due)\b.*$/i, "")
    .trim();
}

/**
 * The person a question is about, without guessing who they are.
 *
 * These are the patterns the second engine used. They now live in one place, so
 * a name is read the same way on every route.
 */
export function extractPartyName(question: string): string | null {
  // A period phrase contains words like "from" and "last". It is removed
  // before the name patterns run, so "from the last 30 days" is not a person.
  const q = question
    .trim()
    .replace(/\b(?:from|of|in|for)\s+(?:the\s+)?(?:last|past|previous)\s+\d{1,3}\s+(?:days?|din)\b/gi, " ")
    .replace(/\b(?:in|during|on)\s+[A-Za-z]+\s+\d{4}\b/g, " ");
  const patterns: RegExp[] = [
    /how much (?:does|do)\s+(.+?)\s+owe/i,
    /(?:does|did)\s+(.+?)\s+(?:owe|pay)\b/i,
    /(.+?)\s+owes?\s+me\b/i,
    /(?:what does|what did|how much did)\s+(.+?)\s+(?:owe|pay)\b/i,
    /(?:is|was|has)\s+(.+?)(?:['’]s)?\s+(?:payment|invoice|amount)\s+verified/i,
    /(.+?)(?:['’]s)\s+(?:payment|invoice|amount)\b/i,
    /(?:outstanding|balance|dues?|account)\s+(?:for|of)\s+(.+)/i,
    /(?:what about|tell me about|who is)\s+(.+)/i,
    // "payments from Asha", "paid to Asha", "received from Asha".
    /(?:payments?|transactions?|entries|receipts?|bills?)\s+(?:from|to|of|by)\s+(.+)/i,
    // "Ramesh ko kitna dena hai" and "Ramesh se kitna lena hai".
    /(.+?)\s+(?:ko|se)\s+kitna\b/i,
    // "5,000 from Suresh" puts the name last.
    /\b(?:from|to|paid to|received from|got from)\s+([\p{L}][\p{L}\s.&'’-]{0,40})$/iu,
    // "Asha payments" and "Asha's transactions".
    /^(.+?)(?:['’]s)?\s+(?:payments?|transactions?|entries|receipts?)\b/i,
  ];
  for (const pattern of patterns) {
    const match = q.match(pattern);
    if (!match) continue;
    const name = cleanName(match[1]);
    if (!name) continue;
    if (!plausibleName(name)) continue;
    return name;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Ranges, amounts, references, filters                                       */
/* -------------------------------------------------------------------------- */

const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const SLASH_DATE = /\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/g;

const MONTH_NUMBER: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};
const MONTH_NAME = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const MONTH_DAY_FIRST = new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_NAME})\\.?\\s+(\\d{4})\\b`, "gi");
const MONTH_MONTH_FIRST = new RegExp(`\\b(${MONTH_NAME})\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, "gi");

/** Dates written as a day and a month name, e.g. "1 November 2026". */
function monthNameDates(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(MONTH_DAY_FIRST)) {
    const month = MONTH_NUMBER[match[2].toLowerCase()];
    const value = month ? validIso(Number(match[3]), month, Number(match[1])) : null;
    if (value) found.push(value);
  }
  for (const match of text.matchAll(MONTH_MONTH_FIRST)) {
    const month = MONTH_NUMBER[match[1].toLowerCase()];
    const value = month ? validIso(Number(match[3]), month, Number(match[2])) : null;
    if (value) found.push(value);
  }
  return found;
}

function validIso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

/** A range the person said. Indian day-first order for a dotted or slashed date. */
export function parsePlanRange(text: string): PlanRange | null {
  const normalized = normalizeNativeText(text);
  const named = monthNameDates(normalized).sort();
  if (named.length === 1) return { kind: "custom", from: named[0], to: named[0] };
  if (named.length >= 2) {
    return { kind: "custom", from: named[0], to: named[named.length - 1] };
  }

  const iso = [...normalized.matchAll(ISO_DATE)]
    .map((match) => validIso(Number(match[1]), Number(match[2]), Number(match[3])))
    .filter((value): value is string => Boolean(value));
  if (iso.length === 1) return { kind: "custom", from: iso[0], to: iso[0] };
  if (iso.length >= 2) {
    const sorted = [...iso].sort();
    return { kind: "custom", from: sorted[0], to: sorted[sorted.length - 1] };
  }

  const slash = [...normalized.matchAll(SLASH_DATE)]
    .map((match) => validIso(Number(match[3]), Number(match[2]), Number(match[1])))
    .filter((value): value is string => Boolean(value));
  if (slash.length === 1) return { kind: "custom", from: slash[0], to: slash[0] };
  if (slash.length >= 2) {
    const sorted = [...slash].sort();
    return { kind: "custom", from: sorted[0], to: sorted[sorted.length - 1] };
  }

  const lastDays =
    /\blast\s+(\d{1,3})\s+days?\b/i.exec(normalized) ??
    /\bpichle\s+(\d{1,3})\s+din\b/i.exec(normalized) ??
    /(?:पिछले|पिछले)\s*(\d{1,3})\s*दिन/.exec(normalized);
  if (lastDays) {
    const days = Number(lastDays[1]);
    if (Number.isInteger(days) && days >= 1 && days <= 366) {
      return { kind: "last_days", days };
    }
  }
  return null;
}

/** How many rows a question asks to see, if it says so. */
export function parsePlanLimit(text: string): number | null {
  const normalized = normalizeNativeText(text);
  const match =
    /\b(?:only|top|first|latest|recent)\s+(\d{1,2})\b/i.exec(normalized) ??
    /\b(\d{1,2})\s+(?:payments?|entries|entry|transactions?|rows?|records?)\b/i.exec(normalized);
  const value = Number(match?.[1]);
  if (!Number.isInteger(value) || value < 1) return null;
  return Math.min(value, MAX_PLAN_ROWS);
}

const CRORE = 10_000_000;
const LAKH = 100_000;
const THOUSAND = 1_000;

/** The multiplier a word after a number gives it, or null. */
function amountUnit(word: string | undefined): number | null {
  if (!word) return null;
  const value = word.toLowerCase();
  if (value === "k" || value === "thousand") return THOUSAND;
  if (value === "lakh" || value === "lakhs" || value === "lac" || value === "lacs") return LAKH;
  if (value === "crore" || value === "crores" || value === "cr") return CRORE;
  return null;
}

/** Text with dates and counts removed, so only money words remain. */
function amountText(text: string): string {
  return text
    .replace(MONTH_DAY_FIRST, " ")
    .replace(MONTH_MONTH_FIRST, " ")
    .replace(ISO_DATE, " ")
    .replace(SLASH_DATE, " ")
    // A count of days is a period, never money.
    .replace(/\b(?:last|past|previous)\s+\d{1,3}\s+(?:days?|din)\b/gi, " ")
    .replace(/\b\d{1,3}\s+days?\b/gi, " ")
    // "show only 5 payments" is a row count, not ₹500.
    .replace(/\b(?:only|top|first|latest|recent)\s+\d{1,2}\b/gi, " ")
    .replace(/\b\d{1,2}\s+(?:payments?|entries|entry|transactions?|rows?|records?)\b/gi, " ")
    .replace(/\b(?:in|during|year|saal|वर्ष|साल)\s+(?:19|20)\d{2}\b/gi, " ");
}

/**
 * Rupees as the person typed them, in integer paise. Null when unreadable.
 *
 * A word after the number changes its size: `50k` is fifty thousand rupees,
 * `1.5 lakh` is one and a half lakh, and `2 crore` is two crore. A number with
 * a currency mark but no unit is plain rupees and paise.
 */
export function parsePlanAmount(text: string): {
  minor: number;
  toMinor: number | null;
  relation: "exact" | "at_least" | "at_most" | "between";
} | null {
  const withoutDates = amountText(normalizeNativeText(text));
  const values: number[] = [];
  const pattern = /(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?\s*(k|thousand|lakhs?|lacs?|crores?|cr)?\b/gi;
  for (const match of withoutDates.matchAll(pattern)) {
    const whole = Number(match[1].replace(/,/g, ""));
    const fraction = match[2] ? Number(`0.${match[2]}`) : 0;
    if (!Number.isFinite(whole)) continue;
    const unit = amountUnit(match[3]);
    const minor = unit
      ? Math.round((whole + fraction) * unit * 100)
      : whole * 100 + (match[2] ? Number(match[2].padEnd(2, "0")) : 0);
    if (!Number.isInteger(minor) || minor <= 0 || minor > MAX_AMOUNT_MINOR) continue;
    values.push(minor);
  }
  if (values.length === 0) return null;

  const normalized = normalizeNativeText(text);
  if (values.length >= 2 && /\b(?:between)\b/i.test(normalized)) {
    const sorted = [...values].sort((a, b) => a - b);
    return { minor: sorted[0], toMinor: sorted[sorted.length - 1], relation: "between" };
  }
  if (/\b(?:above|over|more than|greater than|at least|minimum|min)\b/i.test(normalized)) {
    return { minor: values[0], toMinor: null, relation: "at_least" };
  }
  if (/\b(?:below|under|less than|at most|maximum|max|up to|upto)\b/i.test(normalized)) {
    return { minor: values[0], toMinor: null, relation: "at_most" };
  }
  return { minor: values[0], toMinor: null, relation: "exact" };
}

/** A UTR, RRN or bill reference. Only a long digit run is trusted. */
export function parsePlanReference(text: string): string | null {
  const normalized = normalizeNativeText(text);
  const match = /\b(\d{12})\b/.exec(normalized) ?? /\b(?:utr|rrn|ref(?:erence)?)\s*[:#-]?\s*([a-z0-9]{6,24})\b/i.exec(normalized);
  return match ? match[1] : null;
}

function planType(text: string): PlanType {
  if (/\bcredit (?:sales?|sale)\b/i.test(text)) return "credit_sale";
  if (/\bcredit (?:purchases?|purchase)\b/i.test(text)) return "credit_purchase";
  if (/\btransfers?\b/i.test(text)) return "transfer";
  if (/\bexpenses?\b/i.test(text)) return "expense";
  if (/\bincome\b/i.test(text)) return "income";
  if (/\bmoney in\b/i.test(text)) return "money_in";
  if (/\bmoney out\b/i.test(text)) return "money_out";
  return "any";
}

function planFilters(text: string): QueryPlan["filters"] {
  const lower = text.toLowerCase();
  const verification = /(?:unverified|not verified|needs review|unmatched|not matched)/.test(lower)
    ? "unverified"
    : /(?:verified|matched|reconciled)/.test(lower)
      ? "authoritative"
      : "any";
  const source = /\bsms\b|message/.test(lower)
    ? "sms"
    : /statement|bank/.test(lower)
      ? "statement"
      : /manual|typed/.test(lower)
        ? "manual"
        : "any";
  const status = /\b(?:draft|unposted|any status|all statuses)\b/.test(lower) ? "any" : "posted";
  return {
    status,
    verification,
    source,
    type: planType(text),
    accountId: null,
    categoryId: null,
    limit: parsePlanLimit(text) ?? 20,
  };
}

/* -------------------------------------------------------------------------- */
/* Intent                                                                     */
/* -------------------------------------------------------------------------- */

function retrievalIntent(text: string): RetrievalIntent | null {
  const lower = text.toLowerCase();
  if (/(?:why|explain).*(?:not matched|unmatched|unreconciled|discrepan)|reconcil\w*.*(?:differ|explain|why)/.test(lower)) {
    return "explain_reconciliation";
  }
  if (/duplicate|double (?:payment|entry)|paid twice|same payment twice/.test(lower)) {
    return "duplicate_candidates";
  }
  if (/unmatched|not matched|unreconciled|pending (?:bank |statement )?lines?/.test(lower)) {
    return "unmatched_payments";
  }
  if (/(?:which|what) categor|suggest.*categor|classif|how should i (?:record|tag)/.test(lower)) {
    return "suggest_classification";
  }
  if (/(?:find|search|show|list|list out)\b.*(?:payment|transaction|entry|receipt)/.test(lower)) {
    return "search_transactions";
  }
  // A search word in a tier-1 language. The answer text is still English or
  // Hindi, so this is vocabulary support, not full language coverage.
  if (nativeRetrievalOf(text)) return "search_transactions";
  return null;
}

/**
 * Order of trust. A greeting and a write request come first, then a total, then
 * a named person, then a topic. This is the order the two old engines used, so
 * no question changes meaning.
 */
function resolveIntent(text: string, base: PlanIntent, name: string | null): PlanIntent {
  if (base === "greeting" || base === "record") return base;
  if (
    base === "profit" ||
    base === "balances" ||
    base === "summary" ||
    base === "compare" ||
    base === "biggest_expenses"
  ) {
    return base;
  }
  const retrieval = retrievalIntent(text);
  if (retrieval) return retrieval;
  if (name || base === "party") return "party";
  if (base === "verification" || /(?:verif|evidence|proof|सत्यापन|प्रमाण)/i.test(text)) {
    return "verification";
  }
  return base;
}

/** The rule tier: every question that does not need a model. */
export function planFromRules(question: string, today: string): PlanResult {
  const text = question.trim();
  if (!text) return { ok: false, reason: "unknown" };

  const parsed = parseLedgerQuestion(text);
  const base = parsed.intent as PlanIntent;
  const nativeParty = extractNativeParty(text);
  const name = extractPartyName(text) ?? nativeParty?.text ?? null;
  let intent = resolveIntent(text, base, name);
  // The summary answer covers a plain income or expense question. This keeps
  // the wording the second engine already used for those two words.
  if (intent === "unknown" && /\b(?:income|expenses?|earnings?)\b/i.test(text)) {
    intent = "summary";
  }
  if (intent === "unknown") return { ok: false, reason: "unknown" };

  if (intent === "party" && !name) return { ok: false, reason: "ambiguous", detail: "party_name" };

  const resolvedRange: PlanRange =
    parsePlanRange(text) ?? { kind: "preset", preset: parsed.period };

  if (!rangeIsValid(resolvedRange, today)) {
    return { ok: false, reason: "invalid", detail: "range" };
  }

  const amount = parsePlanAmount(text);
  const plan: QueryPlan = {
    version: 1,
    intent,
    focus: intent === "party" && /(?:verif|evidence|proof|सत्यापन|प्रमाण)/i.test(text) ? "verification" : "balance",
    range: resolvedRange,
    compareTo: null,
    party: {
      text: name,
      partyId: null,
      // A payable question looks on the supplier side. Anything else looks on
      // both sides, so a contact who is both a buyer and a supplier is found.
      side:
        /(?:supplier|payable|i owe|paid to|dena|देना)/i.test(text) || base === "payable"
          ? "supplier"
          : nativeParty?.side ?? "either",
    },
    amount: amount
      ? {
          minor: amount.minor,
          toMinor: amount.toMinor,
          relation: amount.relation,
        }
      : { minor: null, toMinor: null, relation: "none" },
    reference: parsePlanReference(text),
    filters: planFilters(text),
    confidence: 1,
    source: "rules",
  };
  const checked = validateQueryPlan(plan, today);
  if (!checked.ok) return checked;
  return checked;
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

const RANGE_KINDS = ["preset", "custom", "last_days"] as const;
const SIDES = ["customer", "supplier", "either"] as const;
const RELATIONS = ["exact", "at_least", "at_most", "between", "none"] as const;
const STATUSES = ["posted", "any"] as const;
const VERIFICATIONS = ["any", "authoritative", "unverified"] as const;
const SOURCES = ["any", "statement", "sms", "manual"] as const;
const TYPES: readonly PlanType[] = [
  "any",
  "money_in",
  "money_out",
  "income",
  "expense",
  "credit_sale",
  "credit_purchase",
  "transfer",
];
const PLAN_KEYS = new Set([
  "version",
  "intent",
  "focus",
  "range",
  "compareTo",
  "party",
  "amount",
  "reference",
  "filters",
  "confidence",
  "source",
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isoDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return validIso(Number(match[1]), Number(match[2]), Number(match[3]));
}

function rangeIsValid(range: PlanRange, today: string): boolean {
  if (range.kind === "preset") {
    return ["today", "yesterday", "week", "last_week", "month", "last_month", "year", "all", "default"].includes(
      range.preset,
    );
  }
  if (range.kind === "last_days") {
    return Number.isInteger(range.days) && range.days >= 1 && range.days <= 366;
  }
  const from = isoDate(range.from);
  const to = isoDate(range.to);
  if (!from || !to) return false;
  if (from > to) return false;
  if (to > today) return false;
  return daysBetween(from, today) <= MAX_PLAN_DAYS;
}

function readRange(value: unknown, today: string): PlanRange | null {
  if (!isObject(value)) return null;
  const kind = value.kind;
  if (!RANGE_KINDS.includes(kind as (typeof RANGE_KINDS)[number])) return null;
  if (kind === "preset") {
    if (typeof value.preset !== "string") return null;
    const range: PlanRange = { kind: "preset", preset: value.preset as PeriodKind };
    return rangeIsValid(range, today) ? range : null;
  }
  if (kind === "last_days") {
    if (typeof value.days !== "number") return null;
    const range: PlanRange = { kind: "last_days", days: value.days };
    return rangeIsValid(range, today) ? range : null;
  }
  if (typeof value.from !== "string" || typeof value.to !== "string") return null;
  const range: PlanRange = { kind: "custom", from: value.from, to: value.to };
  return rangeIsValid(range, today) ? range : null;
}

/**
 * The only door a model plan may pass through.
 *
 * Anything unexpected is refused. A near match is not repaired, because a
 * repaired plan is a guess about money.
 */
export function validateQueryPlan(value: unknown, today: string): PlanResult {
  if (!isObject(value)) return { ok: false, reason: "invalid", detail: "not_object" };
  for (const key of Object.keys(value)) {
    if (!PLAN_KEYS.has(key)) return { ok: false, reason: "invalid", detail: `unknown_key:${key}` };
  }
  if (value.version !== 1) return { ok: false, reason: "invalid", detail: "version" };
  if (typeof value.intent !== "string" || !PLAN_INTENTS.includes(value.intent as PlanIntent)) {
    return { ok: false, reason: "invalid", detail: "intent" };
  }
  if (value.intent === "unknown") return { ok: false, reason: "unknown", detail: "intent" };

  const focus = value.focus === "verification" ? "verification" : value.focus === "balance" ? "balance" : null;
  if (!focus) return { ok: false, reason: "invalid", detail: "focus" };

  const range = readRange(value.range, today);
  if (!range) return { ok: false, reason: "invalid", detail: "range" };

  let compareTo: PlanRange | null = null;
  if (value.compareTo !== null && value.compareTo !== undefined) {
    compareTo = readRange(value.compareTo, today);
    if (!compareTo) return { ok: false, reason: "invalid", detail: "compareTo" };
  }

  if (!isObject(value.party)) return { ok: false, reason: "invalid", detail: "party" };
  const partyText =
    value.party.text === null || value.party.text === undefined
      ? null
      : typeof value.party.text === "string"
        ? value.party.text.trim().slice(0, 80)
        : undefined;
  if (partyText === undefined) return { ok: false, reason: "invalid", detail: "party.text" };
  const partyId =
    value.party.partyId === null || value.party.partyId === undefined
      ? null
      : typeof value.party.partyId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value.party.partyId)
        ? value.party.partyId
        : undefined;
  if (partyId === undefined) return { ok: false, reason: "invalid", detail: "party.partyId" };
  if (!SIDES.includes(value.party.side as (typeof SIDES)[number])) {
    return { ok: false, reason: "invalid", detail: "party.side" };
  }

  if (!isObject(value.amount)) return { ok: false, reason: "invalid", detail: "amount" };
  const relation = value.amount.relation;
  if (!RELATIONS.includes(relation as (typeof RELATIONS)[number])) {
    return { ok: false, reason: "invalid", detail: "amount.relation" };
  }
  const readAmount = (input: unknown): number | null | undefined => {
    if (input === null || input === undefined) return null;
    if (typeof input !== "number" || !Number.isInteger(input)) return undefined;
    if (input <= 0 || input > MAX_AMOUNT_MINOR) return undefined;
    return input;
  };
  const minor = readAmount(value.amount.minor);
  const toMinor = readAmount(value.amount.toMinor);
  if (minor === undefined) return { ok: false, reason: "invalid", detail: "amount.minor" };
  if (toMinor === undefined) return { ok: false, reason: "invalid", detail: "amount.toMinor" };
  if (relation === "none" && (minor !== null || toMinor !== null)) {
    return { ok: false, reason: "invalid", detail: "amount.pair" };
  }
  if (relation === "between" && (minor === null || toMinor === null || toMinor < minor)) {
    return { ok: false, reason: "invalid", detail: "amount.between" };
  }
  if ((relation === "exact" || relation === "at_least" || relation === "at_most") && minor === null) {
    return { ok: false, reason: "invalid", detail: "amount.required" };
  }

  const reference =
    value.reference === null || value.reference === undefined
      ? null
      : typeof value.reference === "string" && value.reference.trim().length <= 64
        ? value.reference.trim()
        : undefined;
  if (reference === undefined) return { ok: false, reason: "invalid", detail: "reference" };

  if (!isObject(value.filters)) return { ok: false, reason: "invalid", detail: "filters" };
  const filters = value.filters;
  if (!STATUSES.includes(filters.status as (typeof STATUSES)[number])) {
    return { ok: false, reason: "invalid", detail: "filters.status" };
  }
  if (!VERIFICATIONS.includes(filters.verification as (typeof VERIFICATIONS)[number])) {
    return { ok: false, reason: "invalid", detail: "filters.verification" };
  }
  if (!SOURCES.includes(filters.source as (typeof SOURCES)[number])) {
    return { ok: false, reason: "invalid", detail: "filters.source" };
  }
  if (!TYPES.includes(filters.type as PlanType)) {
    return { ok: false, reason: "invalid", detail: "filters.type" };
  }
  const accountId = filters.accountId ?? null;
  if (accountId !== null && !isPlanIdentifier(accountId)) {
    return { ok: false, reason: "invalid", detail: "filters.accountId" };
  }
  const categoryId = filters.categoryId ?? null;
  if (categoryId !== null && !isPlanIdentifier(categoryId)) {
    return { ok: false, reason: "invalid", detail: "filters.categoryId" };
  }
  if (
    typeof filters.limit !== "number" ||
    !Number.isInteger(filters.limit) ||
    filters.limit < 1 ||
    filters.limit > MAX_PLAN_ROWS
  ) {
    return { ok: false, reason: "invalid", detail: "filters.limit" };
  }

  if (
    typeof value.confidence !== "number" ||
    !Number.isFinite(value.confidence) ||
    value.confidence < 0 ||
    value.confidence > 1
  ) {
    return { ok: false, reason: "invalid", detail: "confidence" };
  }
  if (value.source !== "rules" && value.source !== "model") {
    return { ok: false, reason: "invalid", detail: "source" };
  }

  return {
    ok: true,
    plan: {
      version: 1,
      intent: value.intent as PlanIntent,
      focus,
      range,
      compareTo,
      party: {
        text: partyText,
        partyId,
        side: value.party.side as QueryPlan["party"]["side"],
      },
      amount: {
        minor,
        toMinor,
        relation: relation as QueryPlan["amount"]["relation"],
      },
      reference,
      filters: {
        status: filters.status as QueryPlan["filters"]["status"],
        verification: filters.verification as QueryPlan["filters"]["verification"],
        source: filters.source as QueryPlan["filters"]["source"],
        type: filters.type as PlanType,
        accountId,
        categoryId,
        limit: filters.limit,
      },
      confidence: value.confidence,
      source: value.source as "rules" | "model",
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Ranges to dates and follow-ups                                             */
/* -------------------------------------------------------------------------- */

/** The inclusive business-date range a plan asks about. */
export function planDateRange(plan: QueryPlan, today: string): DateRange {
  if (plan.range.kind === "preset") return rangeFor(plan.range.preset, today);
  if (plan.range.kind === "last_days") {
    const fromDay = new Date(Date.parse(`${today}T00:00:00Z`) - (plan.range.days - 1) * 86_400_000);
    return { from: fromDay.toISOString().slice(0, 10), to: today, kind: "custom" };
  }
  return { from: plan.range.from, to: plan.range.to, kind: "custom" };
}

/**
 * A follow-up keeps the last plan and may change only the period and the
 * filters. A new intent, a new party and a new amount need a full sentence.
 */
export function followUpPlan(
  previous: QueryPlan | null,
  question: string,
  today: string,
): PlanResult {
  if (!previous) return { ok: false, reason: "unknown" };
  if (previous.intent === "greeting" || previous.intent === "record" || previous.intent === "unknown") {
    return { ok: false, reason: "out_of_scope" };
  }
  const explicit = parsePlanRange(question);
  const preset = parseLedgerQuestion(question).period;
  const range: PlanRange | null =
    explicit ?? (preset !== "default" ? { kind: "preset", preset } : null);
  if (!range) return { ok: false, reason: "unknown" };
  if (!rangeIsValid(range, today)) return { ok: false, reason: "invalid", detail: "range" };
  const name = extractPartyName(question);
  const next: QueryPlan = {
    ...previous,
    version: 1,
    range,
    party: name
      ? { text: name, partyId: null, side: previous.party.side }
      : previous.party,
    confidence: 0.8,
    source: "rules",
  };
  return validateQueryPlan(next, today);
}
