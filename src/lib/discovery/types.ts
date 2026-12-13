import "server-only";

/**
 * What an entry may already be.
 *
 * Three questions are answered here, and only here, so the review card, the
 * progress line and the confirm action can never disagree:
 *
 *   1. Is this the same payment that is already in the books? A reference that
 *      already sits on an entry of the same amount and direction is strong
 *      evidence. The same amount, person and day is a weaker hint. Two honest
 *      payments of the same amount on one day are a normal trade, so a hint is
 *      never a block.
 *   2. Has this reference been used before? Within the same business, a reused
 *      reference is either the same money described twice or a conflict.
 *   3. Does an imported bank line describe this entry? One line is an offer; two
 *      lines that fit are ambiguous, and the app then names neither.
 *
 * Every rule is pure and takes an index that is already scoped to one business.
 * No query runs here, nothing is written, and no match makes a payment verified.
 */

export type EntrySide = "in" | "out";

export type DuplicateLevel = "exact" | "possible";
export type DuplicateBasis = "reference" | "amount_party_date" | "amount_date";

export interface DuplicateHint {
  level: DuplicateLevel;
  basis: DuplicateBasis;
  transactionId: string;
  transactionRef: string;
  amountMinor: number;
  date: string;
  partyName: string | null;
}

/** A posted entry, reduced to what comparison needs. */
export interface EvidenceEntry {
  id: string;
  ref: string;
  amountMinor: number;
  date: string;
  side: EntrySide | null;
  partyId: string | null;
  partyName: string | null;
  reference: string | null;
}

/** An imported statement line that no entry has claimed yet. */
export interface EvidenceBankLine {
  id: string;
  statementId: string;
  amountMinor: number;
  date: string;
  side: EntrySide;
  reference: string | null;
  counterpartyName: string | null;
  narration: string;
}

/** A bank message that was already recorded or reconciled. */
export interface EvidenceMessage {
  id: string;
  amountMinor: number | null;
  date: string | null;
  side: EntrySide | null;
  reference: string | null;
  counterpartyName: string | null;
}

/**
 * One business's evidence, read once per request.
 *
 * The loader fills this; the rules below read it in memory. That keeps the
 * number of queries constant however many candidates a pasted chat produces.
 */
export interface EvidenceIndex {
  entries: EvidenceEntry[];
  bankLines: EvidenceBankLine[];
  messages: EvidenceMessage[];
}

export const EMPTY_EVIDENCE: EvidenceIndex = { entries: [], bankLines: [], messages: [] };

export interface ReferenceHit {
  kind: "entry" | "bank_line" | "message";
  id: string;
  /** The entry to open, when a hit is an entry. */
  transactionId: string | null;
  amountMinor: number | null;
  date: string | null;
  side: EntrySide | null;
}

/**
 * `shared`: the reference describes money of the same amount and direction.
 * `conflict`: the reference was used for something else. Neither is proof.
 */
export type ReferenceStatus = "shared" | "conflict";

export interface ReferenceCheck {
  reference: string;
  status: ReferenceStatus;
  hits: ReferenceHit[];
}

export type BankEvidence =
  | { status: "none" }
  | { status: "ambiguous"; count: number }
  | {
      status: "exact" | "probable";
      lineId: string;
      statementId: string;
      amountMinor: number;
      date: string;
      side: EntrySide;
      narration: string;
    };

export interface Findings {
  duplicate: DuplicateHint | null;
  reference: ReferenceCheck | null;
  bankLine: BankEvidence;
}

export interface FindingsInput {
  amountMinor: number | null;
  /** The date on the draft. */
  date: string;
  side: EntrySide | null;
  partyId: string | null;
  reference: string | null;
}

const DAY_MS = 86_400_000;

/** Whole days between two calendar dates; Infinity when either is unreadable. */
function dayGap(left: string, right: string): number {
  const a = Date.parse(`${left}T00:00:00Z`);
  const b = Date.parse(`${right}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.POSITIVE_INFINITY;
  return Math.abs(a - b) / DAY_MS;
}

/**
 * A reference is an identifier, not a sentence: case and padding do not change
 * it. Nothing is stripped from the middle, so a changed digit stays a change.
 */
function sameReference(left: string | null, right: string | null): boolean {
  if (!left || !right) return false;
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function asHint(entry: EvidenceEntry, level: DuplicateLevel, basis: DuplicateBasis): DuplicateHint {
  return {
    level,
    basis,
    transactionId: entry.id,
    transactionRef: entry.ref,
    amountMinor: entry.amountMinor,
    date: entry.date,
    partyName: entry.partyName,
  };
}

/**
 * The one existing entry this draft most likely repeats, or null.
 *
 * Order of trust: a reference on the same side and amount; then the same amount,
 * person and a date within one day; then the same amount and day with no person
 * to tie it to. When two entries already carry the reference, no single entry is
 * named — picking one would be a guess.
 */
export function duplicateFor(index: EvidenceIndex, input: FindingsInput): DuplicateHint | null {
  if (input.amountMinor === null || input.side === null) return null;
  const same = index.entries.filter(
    (entry) => entry.side === input.side && entry.amountMinor === input.amountMinor,
  );

  if (input.reference) {
    const byReference = same.filter((entry) => sameReference(entry.reference, input.reference));
    if (byReference.length === 1) return asHint(byReference[0], "exact", "reference");
    if (byReference.length > 1) return null;
  }

  if (input.partyId) {
    const byParty = same.find(
      (entry) => entry.partyId === input.partyId && dayGap(entry.date, input.date) <= 1,
    );
    return byParty ? asHint(byParty, "possible", "amount_party_date") : null;
  }

  const sameDay = same.filter((entry) => dayGap(entry.date, input.date) === 0);
  return sameDay.length === 1 ? asHint(sameDay[0], "possible", "amount_date") : null;
}

/**
 * Whether this reference already exists in the business, and whether it was used
 * for the same money or for something else.
 *
 * A reference shorter than four characters is not identifiable, so it is ignored
 * rather than matched loosely.
 */
export function referenceFor(
  index: EvidenceIndex,
  input: Pick<FindingsInput, "reference" | "amountMinor" | "side">,
): ReferenceCheck | null {
  const reference = input.reference?.trim();
  if (!reference || reference.length < 4) return null;

  const hits: ReferenceHit[] = [];
  for (const entry of index.entries) {
    if (!sameReference(entry.reference, reference)) continue;
    hits.push({
      kind: "entry",
      id: entry.id,
      transactionId: entry.id,
      amountMinor: entry.amountMinor,
      date: entry.date,
      side: entry.side,
    });
  }
  for (const line of index.bankLines) {
    if (!sameReference(line.reference, reference)) continue;
    hits.push({
      kind: "bank_line",
      id: line.id,
      transactionId: null,
      amountMinor: line.amountMinor,
      date: line.date,
      side: line.side,
    });
  }
  for (const message of index.messages) {
    if (!sameReference(message.reference, reference)) continue;
    hits.push({
      kind: "message",
      id: message.id,
      transactionId: null,
      amountMinor: message.amountMinor,
      date: message.date,
      side: message.side,
    });
  }

  if (hits.length === 0) return null;
  const conflict = hits.some(
    (hit) =>
      (hit.side !== null && hit.side !== input.side) ||
      (hit.amountMinor !== null && hit.amountMinor !== input.amountMinor),
  );
  return { reference, status: conflict ? "conflict" : "shared", hits: hits.slice(0, 6) };
}

/**
 * An imported bank line that may be this entry.
 *
 * The amount must be equal. A smaller line is a partial settlement, which this
 * card does not apply: saying "this may be it" would imply the rest is settled.
 * Two equidistant lines are reported as ambiguous instead of one being chosen.
 */
export function bankFor(index: EvidenceIndex, input: FindingsInput): BankEvidence {
  if (input.amountMinor === null || input.side === null) return { status: "none" };
  const same = index.bankLines.filter(
    (line) => line.side === input.side && line.amountMinor === input.amountMinor,
  );
  if (same.length === 0) return { status: "none" };

  const found = (
    status: "exact" | "probable",
    line: EvidenceBankLine,
  ): BankEvidence => ({
    status,
    lineId: line.id,
    statementId: line.statementId,
    amountMinor: line.amountMinor,
    date: line.date,
    side: line.side,
    narration: line.narration,
  });

  const exact = same.filter(
    (line) => sameReference(line.reference, input.reference) || dayGap(line.date, input.date) === 0,
  );
  if (exact.length > 1) return { status: "ambiguous", count: exact.length };
  if (exact.length === 1) return found("exact", exact[0]);

  const near = same.filter((line) => dayGap(line.date, input.date) <= 3);
  if (near.length > 1) return { status: "ambiguous", count: near.length };
  if (near.length === 1) return found("probable", near[0]);
  return { status: "none" };
}

/** All three answers, from one pass over the index. */
export function findingsFor(index: EvidenceIndex, input: FindingsInput): Findings {
  return {
    duplicate: duplicateFor(index, input),
    reference: input.reference ? referenceFor(index, input) : null,
    bankLine: bankFor(index, input),
  };
}

/**
 * True when the person must say, explicitly, that this is a new payment.
 *
 * Only an exact reference match asks. A possible duplicate and a reused
 * reference are shown, but never stop a legitimate second payment.
 */
export function duplicateNeedsConfirm(duplicate: DuplicateHint | null): boolean {
  return duplicate?.level === "exact";
}
