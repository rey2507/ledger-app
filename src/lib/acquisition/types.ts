/**
 * The shape every source produces.
 *
 * One result type, whoever the source is: a QR code, a shared link, a chosen
 * contact, a chat export or a document. The engine fills duplicates, matching
 * and review requirements the same way for all of them, so a new source can be
 * added without teaching the review screen, the audit trail or the posting
 * engine anything new.
 *
 * Two rules are encoded in the types rather than left to convention:
 *
 *   - `consent` is part of the result. An item without granted permission is
 *     refused before it is stored.
 *   - `review.reasons` always contains `payment_unverified` for anything that
 *     describes a payment. Scanning a QR, opening a payment app or uploading a
 *     screenshot is evidence of a request, never of settlement.
 */

export const ACQUISITION_SOURCE_TYPES = [
  "upi_qr",
  "upi_link",
  "document",
  "folder",
  "contacts",
  "bank_statement",
  "whatsapp",
  "sms",
  "email",
  "account_aggregator",
  "payment_provider",
  "whatsapp_business",
] as const;

export type AcquisitionSourceType = (typeof ACQUISITION_SOURCE_TYPES)[number];

export function isAcquisitionSourceType(value: unknown): value is AcquisitionSourceType {
  return (
    typeof value === "string" &&
    (ACQUISITION_SOURCE_TYPES as readonly string[]).includes(value)
  );
}

export type ConsentStatus = "granted" | "denied" | "revoked" | "not_requested";

export const CONSENT_STATUSES: ConsentStatus[] = [
  "granted",
  "denied",
  "revoked",
  "not_requested",
];

/** The field vocabulary. A source fills only the fields it actually read. */
export type AcquisitionFieldName =
  | "payeeName"
  | "vpa"
  | "amountMinor"
  | "currency"
  | "reference"
  | "note"
  | "date"
  | "dueDate"
  | "direction"
  | "phone"
  | "contactName"
  | "invoiceNo";

export type AcquisitionFieldValue = string | number | null;

export interface AcquiredField {
  value: AcquisitionFieldValue;
  /** 0–0.95. Never 1: a reading is evidence, not proof. */
  confidence: number;
  /** The words or bytes the value came from, kept so it can be traced. */
  evidence: string | null;
}

export type AcquisitionFields = Partial<Record<AcquisitionFieldName, AcquiredField>>;

/**
 * Why a person still has to look at an item.
 *
 * These are stable codes, not sentences: the screen translates them, and the
 * audit trail keeps them, so a later reader can see what the system was unsure
 * about at the time.
 */
export type ReviewReason =
  | "amount_missing"
  | "payee_unknown"
  | "payee_ambiguous"
  | "payee_conflict"
  | "payment_unverified"
  | "request_only"
  | "low_confidence"
  | "repeat_source"
  | "changed_source"
  | "permission_denied"
  | "unsupported_source"
  | "contact_not_customer"
  | "chat_promise"
  | "chat_dispute"
  | "no_reference";

export type MatchBasis = "vpa" | "phone" | "name" | "alias" | null;

export interface MatchCandidate {
  id: string;
  name: string;
  kind: "customer" | "supplier";
}

export interface MatchResult {
  status: "none" | "matched" | "ambiguous" | "conflict";
  partyId: string | null;
  partyName: string | null;
  basis: MatchBasis;
  candidates: MatchCandidate[];
  /** A human-readable note for the review card; never used for logic. */
  detail: string | null;
}

export const NO_MATCH: MatchResult = {
  status: "none",
  partyId: null,
  partyName: null,
  basis: null,
  candidates: [],
  detail: null,
};

export type DuplicateStatus = "new" | "repeat" | "changed";

export interface DuplicateInfo {
  status: DuplicateStatus;
  /** The earlier item this one repeats or changes, when there is one. */
  ofId: string | null;
}

export interface AcquisitionOutcome {
  itemId: string;
  sourceType: AcquisitionSourceType;
  sourceId: string;
  retrievedAt: string;
  /** The original evidence: a document id, the URI, the contact row. */
  evidenceRef: string | null;
  /** The wording or identifiers the fields rest on. */
  evidence: string;
  fields: AcquisitionFields;
  confidence: number;
  consent: ConsentStatus;
  duplicate: DuplicateInfo;
  match: MatchResult;
  review: {
    status: "needs_review" | "ready";
    reasons: ReviewReason[];
  };
}

/**
 * What a source adapter hands the engine.
 *
 * It has already read the bytes or text; it has not touched the database, has
 * not matched a person and has not decided whether the item is duplicated. That
 * separation is what keeps one source from inventing its own rules.
 */
export interface AdapterReading {
  /** The external identity of this fact: a VPA, a phone number, a message key. */
  sourceId: string;
  evidenceRef: string | null;
  evidence: string;
  fields: AcquisitionFields;
  /** Extra review reasons the adapter itself knows about. */
  reasons: ReviewReason[];
  /** What to match against records. Omitted when there is nothing to match. */
  match?: { kind: "vpa" | "phone" | "name"; value: string };
  /** Parts that make two readings the same fact. Never include the timestamp. */
  identity: string[];
}

export type AdapterFailure =
  | "empty"
  | "not_upi"
  | "invalid_vpa"
  | "invalid_amount"
  | "unsupported_currency"
  | "unsupported_action"
  | "no_contacts"
  | "no_findings"
  | "permission_denied"
  | "unsupported";

export type AdapterResult =
  | { ok: true; reading: AdapterReading }
  | { ok: false; reason: AdapterFailure };

/** A source's declared capabilities, for the Connected Sources screen. */
export type SourceAvailability =
  | "available"
  | "android_only"
  | "needs_provider"
  | "unsupported";

export type SourceAutomation = "automatic" | "on_request" | "manual";

export interface SourceDescriptor {
  type: AcquisitionSourceType;
  /** True only when this build can actually read the source today. */
  implemented: boolean;
  availability: SourceAvailability;
  automation: SourceAutomation;
  /** Permissions the platform asks for, in plain words. Empty means none. */
  permissions: string[];
  /** Where the person goes to connect or use it. */
  href: string | null;
  /** What the source reads, and what it never does. */
  reads: string;
  /** The blocker, when it is not available in this build. */
  limit: string | null;
}
