/**
 * Automatic form preparation.
 *
 * A plan takes what the text said and what the ledger already knows and decides
 * three things: which fields are filled without asking, which questions still
 * need an answer, and what uncertainty the person should be told about in plain
 * words. It is pure so the rules can be tested without a browser or a database;
 * the server glue in prepare.ts only gathers the context.
 *
 * The rule that matters most: a value is filled only when it is known. A
 * missing account is a question, never a guess — and an ambiguous person is a
 * choice offered to the person, never a selection made for them. A value the
 * ledger only *remembers* (the amount this person usually pays) is offered, not
 * filled, and taking the offer does not make it verified.
 *
 * Every filled field carries an origin, so the screen can say what it rests on:
 * the person's own words, a document, the ledger's records, or their history.
 */
import type { EditableTxType } from "../domain";
import type { BankEvidence, DuplicateHint, ReferenceCheck } from "../discovery/types";
import type { ExtractedCandidate, FieldReading, PartyRole } from "./extract";

export interface PlanParty {
  id: string;
  name: string;
  kind: PartyRole;
}

/** Where the reading came from. It decides how a field's origin is labelled. */
export type EntrySource = "text" | "document" | "image" | "whatsapp" | "voice" | "statement" | "recent";

export type FieldName =
  | "type"
  | "amount"
  | "date"
  | "party"
  | "account"
  | "category"
  | "reference"
  | "dueDate";

/** Why a value came from the ledger. */
export type RecordBasis = "party_match" | "last_used" | "only_one" | "bill_match";

/**
 * Why a field holds the value it holds.
 *
 * The cases are kept apart on purpose. What the person said is not the same as
 * what a document said, and neither is the same as a value the ledger supplied.
 * A suggested amount is its own case, so accepting it can never be mistaken for
 * a reading or for a verified fact.
 */
export type FieldOrigin =
  | { kind: "text"; evidence: string | null; confidence: number }
  | { kind: "document"; evidence: string | null; confidence: number }
  | { kind: "message"; evidence: string | null; confidence: number }
  | { kind: "voice"; evidence: string | null; confidence: number }
  | { kind: "record"; basis: RecordBasis; label: string | null }
  | { kind: "history"; basis: "usual_amount"; count: number }
  /**
   * A value the acquired item carried, not the pasted text. It keeps the item
   * id, so a later reader can see exactly which evidence supplied the field.
   */
  | { kind: "acquired_item"; itemId: string; sourceType: string };

/**
 * Something the records can supply if the person agrees.
 *
 * Only a value that cannot be read but is strongly remembered becomes an offer.
 * Nothing here is applied by the planner.
 */
export interface DraftOffer {
  kind: "amount";
  amountMinor: number;
  count: number;
  side: "in" | "out";
}

export interface PlanContext {
  accounts: { id: string; name: string }[];
  categories: { id: string; name: string; kind: "income" | "expense" }[];
  /** Last account money actually moved through in this business. */
  defaultAccountId: string | null;
  /** Last category used for each side of the book. */
  lastCategory: { income: string | null; expense: string | null };
  party:
    | { status: "matched"; party: PlanParty; basis: "exact" | "alias" | "partial" }
    | { status: "ambiguous"; candidates: PlanParty[] }
    | { status: "none" };
  /** The business's own UPI IDs, for matching a handle found in the text. */
  profiles: { id: string; upiId: string; isDefault: boolean }[];
  defaultOnly: boolean;
  matchedBill: { id: string; ref: string; remainingMinor: number } | null;
  /** Where the reading came from. Defaults to typed text. */
  source?: EntrySource;
  /** The amount this person is usually involved in, on the draft's side. */
  usualAmount?: { amountMinor: number; count: number; side: "in" | "out" } | null;
  /** The account the newest entry for this person used, if any. */
  usualAccountId?: string | null;
  /** An existing entry this draft may repeat. Advisory only. */
  duplicate?: DuplicateHint | null;
  /** The same reference already held by this business, if any. */
  reference?: ReferenceCheck | null;
  /** An imported bank line that may be this entry. */
  bankLine?: BankEvidence | null;
  /** The acquired item this draft was opened from, and the fields it filled. */
  structured?: { itemId: string; sourceType: string; fields: FieldName[] } | null;
}

export type PlanNote =
  | { key: "preparedFromRecords"; count: number }
  | { key: "partyNew"; name: string }
  | { key: "partyAmbiguous"; name: string; count: number }
  | { key: "partyKindMismatch"; name: string }
  | { key: "defaultAccount"; name: string }
  | { key: "billMatched"; ref: string }
  | { key: "trackingExcluded"; upiId: string }
  | { key: "uncertainDirection" }
  | { key: "paymentLink" }
  | { key: "noAmount" }
  | { key: "personal" }
  | { key: "lowConfidence" };

export interface PlannedDraft {
  status: "ready" | "needs_input" | "skipped";
  skipKey: "personal" | null;
  type: EditableTxType | null;
  amountMinor: number | null;
  date: string;
  partyId: string | null;
  partyName: string | null;
  partyKind: PartyRole | null;
  accountId: string | null;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  description: string;
  reference: string | null;
  /** A due date the document stated, or one its stated terms imply. */
  dueDate: string | null;
  /** Fields this draft is still waiting on. Empty means confirm-and-go. */
  asks: { type: boolean; amount: boolean; party: boolean; account: boolean; category: boolean };
  notes: PlanNote[];
  /** Where each filled field came from. A field with no entry was not filled. */
  origins: Partial<Record<FieldName, FieldOrigin>>;
  /** Values the records offer. The planner never applies one. */
  offers: DraftOffer[];
  /**
   * Fields filled from existing ledger records only. This is the number the
   * progress line reports, so a value read from the person's own sentence is
   * never counted as something the records supplied.
   */
  prepared: number;
  /** Fields read from the person's text, document or message. */
  preparedText: number;
  /** People the review card offers when the match was ambiguous. */
  partyOptions: PlanParty[];
  /** What the ledger already holds that may make this entry a repeat. */
  duplicate: DuplicateHint | null;
  /** Whether the draft's reference is already used, and how. */
  referenceCheck: ReferenceCheck | null;
  /** An imported bank line that may be this entry. Never applied here. */
  bankLine: BankEvidence | null;
}

const NEEDS_PARTY: Partial<Record<EditableTxType, PartyRole>> = {
  money_in: "customer",
  money_out: "supplier",
  credit_sale: "customer",
  credit_purchase: "supplier",
};

const NEEDS_ACCOUNT = new Set<EditableTxType>([
  "money_in",
  "money_out",
  "income",
  "expense",
  "transfer",
]);

const NEEDS_CATEGORY = new Set<EditableTxType>([
  "income",
  "expense",
  "credit_sale",
  "credit_purchase",
]);

function originKind(source: EntrySource | undefined): "text" | "document" | "message" | "voice" {
  if (source === "document" || source === "image") return "document";
  if (source === "whatsapp") return "message";
  if (source === "voice") return "voice";
  return "text";
}

/**
 * The origin of a value that was read out of the source.
 *
 * The words that produced the value are kept with it, so a surprising amount
 * can be traced to the sentence it came from.
 */
function readingOrigin(
  candidate: ExtractedCandidate,
  reading: FieldReading | null,
  source: EntrySource | undefined,
): FieldOrigin | null {
  if (!reading) return null;
  const kind = originKind(source);
  const evidence = reading.evidence ?? candidate.evidence;
  if (kind === "document") return { kind, evidence, confidence: reading.confidence };
  if (kind === "message") return { kind, evidence, confidence: reading.confidence };
  if (kind === "voice") return { kind, evidence, confidence: reading.confidence };
  return { kind: "text", evidence, confidence: reading.confidence };
}

export function planDraft(candidate: ExtractedCandidate, context: PlanContext): PlannedDraft {
  const notes: PlanNote[] = [];
  const asks = { type: false, amount: false, party: false, account: false, category: false };
  const origins: Partial<Record<FieldName, FieldOrigin>> = {};
  const offers: DraftOffer[] = [];

  let preparedText = 0;
  if (candidate.amountMinor !== null) preparedText += 1;
  if (candidate.partyName) preparedText += 1;
  if (candidate.dateFromText) preparedText += 1;
  if (candidate.reference) preparedText += 1;

  if (candidate.personal) {
    return {
      status: "skipped",
      skipKey: "personal",
      type: candidate.type,
      amountMinor: candidate.amountMinor,
      date: candidate.date,
      partyId: null,
      partyName: candidate.partyName,
      partyKind: null,
      accountId: null,
      accountName: null,
      categoryId: null,
      categoryName: null,
      description: candidate.description,
      reference: candidate.reference,
      dueDate: candidate.invoice?.dueDate ?? null,
      asks,
      notes: [{ key: "personal" }],
      origins,
      offers,
      prepared: 0,
      preparedText,
      partyOptions: [],
      duplicate: null,
      referenceCheck: null,
      bankLine: null,
    };
  }

  // Fields filled from existing records. Text readings are counted separately.
  let prepared = 0;

  // A draft is prepared from a reading, but a caller may pass a candidate with
  // no per-field readings at all. No reading means no origin, never a guess.
  const readings = candidate.fields ?? {
    amount: null,
    date: null,
    party: null,
    type: null,
    reference: null,
    dueDate: null,
    total: null,
    tax: null,
  };

  const type = candidate.type;
  if (!type) {
    asks.type = true;
    notes.push({ key: "uncertainDirection" });
  } else {
    const origin = readingOrigin(candidate, readings.type, context.source);
    if (origin) origins.type = origin;
  }

  if (candidate.paymentLink) notes.push({ key: "paymentLink" });

  let amountMinor = candidate.amountMinor;
  if (amountMinor === null) {
    asks.amount = true;
    notes.push({ key: "noAmount" });
  } else {
    const origin = readingOrigin(candidate, readings.amount, context.source);
    if (origin) origins.amount = origin;
  }

  // ---- person -------------------------------------------------------------
  let partyId: string | null = null;
  let partyName = candidate.partyName;
  let partyKind: PartyRole | null = null;
  let partyOptions: PlanParty[] = [];

  const requiredRole = type ? NEEDS_PARTY[type] ?? null : null;
  if (context.party.status === "matched") {
    const matched = context.party.party;
    partyOptions = [matched];
    if (requiredRole && matched.kind !== requiredRole) {
      asks.party = true;
      notes.push({ key: "partyKindMismatch", name: matched.name });
    } else {
      partyId = matched.id;
      partyName = matched.name;
      partyKind = matched.kind;
      // The name came from the text; the record says which person that is.
      origins.party = { kind: "record", basis: "party_match", label: matched.name };
    }
  } else if (context.party.status === "ambiguous") {
    asks.party = true;
    partyOptions = context.party.candidates;
    notes.push({
      key: "partyAmbiguous",
      name: candidate.partyName ?? "",
      count: context.party.candidates.length,
    });
  } else if (requiredRole) {
    asks.party = true;
    partyOptions = [];
    if (candidate.partyName) {
      notes.push({ key: "partyNew", name: candidate.partyName });
      const origin = readingOrigin(candidate, readings.party, context.source);
      if (origin) origins.party = origin;
    }
  }

  // ---- account ------------------------------------------------------------
  let accountId: string | null = null;
  let accountName: string | null = null;
  if (type && NEEDS_ACCOUNT.has(type)) {
    // The account used with this person last time is a better default than the
    // business's last account overall, and it is still only a default: the card
    // shows it and the person can change it.
    const usual =
      context.usualAccountId && context.accounts.some((account) => account.id === context.usualAccountId)
        ? context.usualAccountId
        : null;
    const last =
      context.defaultAccountId && context.accounts.some((account) => account.id === context.defaultAccountId)
        ? context.defaultAccountId
        : context.accounts.length === 1
          ? context.accounts[0].id
          : null;
    const chosen = usual ?? last;
    if (chosen) {
      accountId = chosen;
      accountName = context.accounts.find((account) => account.id === chosen)?.name ?? null;
      prepared += 1;
      origins.account = { kind: "record", basis: last ? "last_used" : "only_one", label: accountName };
      // The usual account for this person is explained by its own "last used"
      // label; the business-wide default still needs a sentence.
      if (accountName && !usual) notes.push({ key: "defaultAccount", name: accountName });
    } else {
      asks.account = true;
    }
  }

  // ---- category -----------------------------------------------------------
  let categoryId: string | null = null;
  let categoryName: string | null = null;
  if (type && NEEDS_CATEGORY.has(type)) {
    const wantsIncome = type === "income" || type === "credit_sale";
    const preferred = wantsIncome ? context.lastCategory.income : context.lastCategory.expense;
    const matching = context.categories.filter((category) =>
      wantsIncome ? category.kind === "income" : category.kind === "expense",
    );
    const last = preferred && matching.some((category) => category.id === preferred) ? preferred : null;
    const chosen = last ?? (matching.length === 1 ? matching[0].id : null);
    if (chosen) {
      categoryId = chosen;
      categoryName = matching.find((category) => category.id === chosen)?.name ?? null;
      prepared += 1;
      origins.category = { kind: "record", basis: last ? "last_used" : "only_one", label: categoryName };
    } else {
      asks.category = true;
    }
  }

  // ---- the business's own UPI ID -----------------------------------------
  // "Track only my default UPI ID" is enforced here too: text naming a handle
  // that the person asked us not to track is never matched automatically.
  if (candidate.vpa) {
    const profile = context.profiles.find(
      (entry) => entry.upiId.toLowerCase() === candidate.vpa?.toLowerCase(),
    );
    if (profile && (!context.defaultOnly || profile.isDefault)) {
      // The handle was written in the text, so this is not a record fill.
      preparedText += 1;
    } else if (profile && context.defaultOnly) {
      notes.push({ key: "trackingExcluded", upiId: profile.upiId });
      if (type && NEEDS_ACCOUNT.has(type)) asks.account = true;
    }
  }

  if (candidate.reference) {
    const origin = readingOrigin(candidate, readings.reference, context.source);
    if (origin) origins.reference = origin;
  }

  const dueDate = candidate.invoice?.dueDate ?? null;
  if (dueDate) {
    const origin = readingOrigin(candidate, readings.dueDate, context.source);
    if (origin) origins.dueDate = origin;
  }

  if (context.matchedBill) {
    notes.push({ key: "billMatched", ref: context.matchedBill.ref });
    prepared += 1;
  }

  // ---- what the records can offer ----------------------------------------
  // A missing amount is the only field a history may propose. It is never
  // filled here: the person must take the offer, and taking it leaves the
  // amount unverified.
  if (asks.amount && partyId && partyName && context.usualAmount && context.usualAmount.count > 0) {
    offers.push({
      kind: "amount",
      amountMinor: context.usualAmount.amountMinor,
      count: context.usualAmount.count,
      side: context.usualAmount.side,
    });
  }

  // ---- what the acquired item supplied -----------------------------------
  // The item's own fields keep their provenance. A field the text also read is
  // left with the reading, because the person's words are the closer evidence.
  if (context.structured) {
    for (const field of context.structured.fields) {
      if (!origins[field]) {
        origins[field] = {
          kind: "acquired_item",
          itemId: context.structured.itemId,
          sourceType: context.structured.sourceType,
        };
      }
    }
  }

  if (candidate.confidence < 0.5) notes.push({ key: "lowConfidence" });
  if (prepared > 0) notes.unshift({ key: "preparedFromRecords", count: prepared });

  const pending = Object.values(asks).some(Boolean);

  return {
    status: pending ? "needs_input" : "ready",
    skipKey: null,
    type,
    amountMinor,
    date: candidate.date,
    partyId,
    partyName,
    partyKind,
    accountId,
    accountName,
    categoryId,
    categoryName,
    description: candidate.description,
    reference: candidate.reference,
    dueDate,
    asks,
    notes,
    origins,
    offers,
    prepared,
    preparedText,
    partyOptions,
    duplicate: context.duplicate ?? null,
    referenceCheck: context.reference ?? null,
    bankLine: context.bankLine ?? null,
  };
}

/**
 * True when the draft still waits on an answer.
 *
 * The amount on screen is part of the answer: a draft that asks for an amount
 * is still waiting while the field is empty or holds something the ledger would
 * not accept. This is the one rule the card and the summary above it both use,
 * so the two can never disagree.
 */
export function draftPending(
  plan: Pick<PlannedDraft, "status" | "asks">,
  amountMinor: number | null,
): boolean {
  if (plan.status === "skipped") return false;
  return (
    plan.asks.type ||
    plan.asks.party ||
    plan.asks.account ||
    plan.asks.category ||
    amountMinor === null
  );
}

/** Types that move money now. Credit entries are never "paid" by definition. */
export function isCashType(type: EditableTxType): boolean {
  return type !== "credit_sale" && type !== "credit_purchase";
}
