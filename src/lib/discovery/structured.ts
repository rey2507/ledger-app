import "server-only";

/**
 * The hand-off from an acquired item to a draft.
 *
 * A review item on `/sources` is not a sentence. It already carries an amount, a
 * payee, a UPI ID, a reference, a date and a direction, each with its own
 * confidence and the words it came from. That structure is carried into Add
 * instead of being flattened into text and read back out.
 *
 * Two rules:
 *
 *   - the item fills only what the text did not read. A reading always wins over
 *     the item, so the hand-off can never overwrite what the person wrote;
 *   - a field the item does not carry stays unknown. Nothing is copied from a
 *     neighbouring item, from history, or from the business name.
 */

import type { AcquisitionFields } from "../acquisition/types";
import type { ExtractedCandidate } from "../intake/extract";
import type { FieldName } from "../intake/plan";

export interface StructuredSource {
  itemId: string;
  sourceType: string;
  sourceRef: string;
  evidenceRef: string | null;
  retrievedAt: string;
  amountMinor: number | null;
  direction: "in" | "out" | null;
  date: string | null;
  partyName: string | null;
  vpa: string | null;
  reference: string | null;
}

function textOf(fields: AcquisitionFields, name: keyof AcquisitionFields): string | null {
  const value = fields[name]?.value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function amountOf(fields: AcquisitionFields): number | null {
  const value = fields.amountMinor?.value;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function directionOf(fields: AcquisitionFields): "in" | "out" | null {
  const value = fields.direction?.value;
  return value === "in" || value === "out" ? value : null;
}

function dateOf(fields: AcquisitionFields): string | null {
  const value = textOf(fields, "date");
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/** The structured reading of one review item, with every unknown kept as null. */
export function structuredFromItem(input: {
  itemId: string;
  sourceType: string;
  sourceRef: string;
  evidenceRef: string | null;
  retrievedAt: string;
  fields: AcquisitionFields;
}): StructuredSource {
  return {
    itemId: input.itemId,
    sourceType: input.sourceType,
    sourceRef: input.sourceRef,
    evidenceRef: input.evidenceRef,
    retrievedAt: input.retrievedAt,
    amountMinor: amountOf(input.fields),
    direction: directionOf(input.fields),
    date: dateOf(input.fields),
    partyName: textOf(input.fields, "payeeName") ?? textOf(input.fields, "contactName"),
    vpa: textOf(input.fields, "vpa")?.toLowerCase() ?? null,
    reference: textOf(input.fields, "reference"),
  };
}

/**
 * Fill the gaps in one reading from the item, and say which fields were filled.
 *
 * The direction becomes a money type only when the text had no type at all:
 * `money_in` / `money_out` describe the movement the item observed, and the
 * person can still change the type before confirming.
 */
export function applyStructure(
  candidate: ExtractedCandidate,
  source: StructuredSource | null,
): { candidate: ExtractedCandidate; fields: FieldName[] } {
  if (!source) return { candidate, fields: [] };
  const filled: FieldName[] = [];
  const next: ExtractedCandidate = { ...candidate, fields: { ...candidate.fields } };

  if (next.amountMinor === null && source.amountMinor !== null) {
    next.amountMinor = source.amountMinor;
    filled.push("amount");
  }
  if (next.type === null && source.direction) {
    next.type = source.direction === "in" ? "money_in" : "money_out";
    next.direction = source.direction;
    filled.push("type");
  } else if (next.direction === null && source.direction) {
    next.direction = source.direction;
  }
  if (!next.dateFromText && source.date) {
    next.date = source.date;
    filled.push("date");
  }
  if (!next.partyName && source.partyName) {
    next.partyName = source.partyName;
    filled.push("party");
  }
  if (!next.vpa && source.vpa) next.vpa = source.vpa;
  if (!next.reference && source.reference) {
    next.reference = source.reference;
    filled.push("reference");
  }

  return { candidate: next, fields: filled };
}

