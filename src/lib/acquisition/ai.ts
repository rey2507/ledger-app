/**
 * The AI seam.
 *
 * Deterministic extraction runs first, always. A model, when one is eventually
 * connected, is an *assistant* to that reading: it may propose values for text
 * the rules could not read, but it never gets a database handle, never writes a
 * record, and never confirms anything.
 *
 * The interface is deliberately narrow. A provider receives one document's text
 * and returns field suggestions with their own confidence. It has no business
 * id, no query function and no way to reach the ledger, so a prompt injection in
 * a document cannot ask it to read another tenant or post an entry.
 */
import "server-only";

import type { AcquisitionFields } from "./types";

export interface AnalysisRequest {
  /** The text to read. Never a database row, never another tenant's data. */
  text: string;
  /** A hint only: the script the text appears to use. */
  languageHint?: string | null;
  /** What the deterministic pass already read, so the model can only add. */
  known: AcquisitionFields;
}

export interface AnalysisSuggestion {
  fields: AcquisitionFields;
  /** 0–0.6. A model's reading is weaker than a printed total by design. */
  confidence: number;
  /** Short, human-readable notes shown beside the suggestion. */
  notes: string[];
}

export interface AnalysisProvider {
  readonly id: string;
  analyse(request: AnalysisRequest): Promise<AnalysisSuggestion | null>;
}

/**
 * The rules a provider must satisfy. Kept as data so the Connected Sources
 * screen can show them without paraphrasing, and so a future integration has
 * something concrete to comply with.
 */
export const AI_POLICY = {
  mayReadDatabase: false,
  mayWriteRecords: false,
  mayConfirmEntries: false,
  mayOverridePaymentEvidence: false,
  receivesBusinessId: false,
  receivesOtherTenantData: false,
  maxConfidence: 0.6,
  requiresDeterministicPass: true,
  requiresReviewBeforePosting: true,
} as const;

/**
 * What a future model is allowed to help with, stated once.
 *
 * These are designs, not features: nothing in this build calls a model. Listing
 * them here keeps the seam honest — each one returns suggestions for a person to
 * accept, and none of them can post, verify a payment or contradict the reading
 * a source produced.
 */
export const AI_CAPABILITIES = [
  {
    id: "multilingual_invoice",
    label: "Read an invoice in any of the interface languages",
    input: "document_text",
    output: "field_suggestions",
    requiresReview: true,
    mayConfirm: false,
  },
  {
    id: "complex_document",
    label: "Understand a long or unusual document whose fields the rules missed",
    input: "document_text",
    output: "field_suggestions",
    requiresReview: true,
    mayConfirm: false,
  },
  {
    id: "party_relationship",
    label: "Propose that two names refer to one person or business",
    input: "document_text",
    output: "match_suggestion",
    requiresReview: true,
    mayConfirm: false,
  },
  {
    id: "invoice_payment_match",
    label: "Propose that an invoice and a payment record describe the same event",
    input: "document_text",
    output: "match_suggestion",
    requiresReview: true,
    mayConfirm: false,
  },
  {
    id: "ambiguous_message",
    label: "Explain an unclear payment message without deciding it",
    input: "message_text",
    output: "explanation",
    requiresReview: true,
    mayConfirm: false,
  },
  {
    id: "source_inconsistency",
    label: "Point out that a source changed since it was last read",
    input: "document_text",
    output: "warning",
    requiresReview: true,
    mayConfirm: false,
  },
] as const;

export type AiCapability = (typeof AI_CAPABILITIES)[number];

let provider: AnalysisProvider | null = null;

/**
 * Registers a provider. Nothing in this build calls it: no model key is
 * configured, and a fake provider would be worse than none because it would make
 * the screen claim a capability that does not exist.
 */
export function registerAnalysisProvider(next: AnalysisProvider | null): void {
  provider = next;
}

export function analysisProviderId(): string | null {
  return provider?.id ?? null;
}

export type AnalysisOutcome =
  | { ok: true; suggestion: AnalysisSuggestion }
  | { ok: false; reason: "no_provider" | "no_suggestion" | "unavailable" };

export async function suggestWithModel(request: AnalysisRequest): Promise<AnalysisOutcome> {
  if (!provider) return { ok: false, reason: "no_provider" };
  try {
    const suggestion = await provider.analyse(request);
    if (!suggestion) return { ok: false, reason: "no_suggestion" };
    // The cap is enforced here, not trusted from the provider: a model cannot
    // rate its own reading above what a printed document earns.
    return {
      ok: true,
      suggestion: {
        fields: suggestion.fields,
        confidence: Math.max(0, Math.min(AI_POLICY.maxConfidence, suggestion.confidence)),
        notes: suggestion.notes.slice(0, 6),
      },
    };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
