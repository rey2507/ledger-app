/**
 * Shared shapes for the UPI utility.
 *
 * Nothing here implies a payment cleared. A status describes the request
 * lifecycle; evidence describes what the books can actually prove.
 */

export interface UpiProfile {
  id: string;
  business_id?: string;
  label: string;
  upi_id: string;
  payee_name: string;
  merchant_code: string | null;
  account_id: string | null;
  is_default: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export type PaymentRequestStatus =
  | "awaiting"
  | "partially_paid"
  | "paid"
  | "cancelled"
  | "expired";

export const PAYMENT_REQUEST_STATUSES: PaymentRequestStatus[] = [
  "awaiting",
  "partially_paid",
  "paid",
  "cancelled",
  "expired",
];

/**
 * What the ledger can prove about the money tied to a request.
 *
 * - `awaiting`: nothing has been recorded.
 * - `recorded_unverified`: a payment exists, but nothing imported confirms it.
 * - `verified`: every recorded rupee agrees with an imported statement line.
 * - `mixed`: part is reconciled, part is still only a claim.
 */
export type RequestEvidence = "awaiting" | "recorded_unverified" | "verified" | "mixed";

export interface PaymentRequestRow {
  id: string;
  ref: string;
  share_token: string;
  status: PaymentRequestStatus;
  amount_minor: number;
  description: string;
  note: string | null;
  issued_on: string;
  expires_at: string;
  created_at: string;
  paid_at: string | null;
  cancelled_at: string | null;
  party_id: string | null;
  party_name: string | null;
  party_kind: "customer" | "supplier" | null;
  invoice_transaction_id: string | null;
  invoice_ref: string | null;
  upi_profile_id: string;
  upi_id: string;
  payee_name: string;
  profile_label: string;
  settled_minor: number;
  verified_minor: number;
  payment_count: number;
}

export interface RequestPaymentRow {
  id: string;
  transaction_id: string;
  transaction_ref: string;
  amount_minor: number;
  created_at: string;
  created_by: string;
  reversed_at: string | null;
  statement_line_id: string | null;
  verification_status: string;
  verification_authority: string;
  method: string | null;
  reference_no: string | null;
}

export interface StatementImportRow {
  id: string;
  account_id: string;
  account_name: string;
  filename: string;
  format: "csv" | "tsv" | "xlsx";
  row_count: number;
  imported_count: number;
  duplicate_count: number;
  skipped_count: number;
  period_from: string | null;
  period_to: string | null;
  created_at: string;
  created_by: string;
}

export interface StatementLineRow {
  id: string;
  statement_id: string;
  line_no: number;
  value_date: string;
  narration: string;
  amount_minor: number;
  direction: "credit" | "debit";
  method: "upi" | "bank_transfer" | "card" | "cheque" | "other";
  counterparty_name: string | null;
  counterparty_vpa: string | null;
  upi_reference: string | null;
  bank_reference: string | null;
  status: "unmatched" | "matched" | "ignored" | "duplicate";
  matched_transaction_id: string | null;
  matched_party_id: string | null;
  matched_request_id: string | null;
  match_confidence: string | null;
  match_reason: string | null;
  created_at: string;
  filename?: string;
  account_name?: string;
}

export type MatchConfidence = "exact" | "strong" | "possible";

export interface MatchCandidate {
  party_id: string | null;
  party_name: string | null;
  party_kind: "customer" | "supplier" | null;
  request_id: string | null;
  request_ref: string | null;
  invoice_id: string | null;
  invoice_ref: string | null;
  /** An existing unverified payment that appears to be this line. */
  transaction_id: string | null;
  transaction_ref: string | null;
  allocate_minor: number;
  score: number;
  confidence: MatchConfidence;
  reasons: string[];
}

export function requestEvidence(
  status: PaymentRequestStatus,
  settledMinor: number,
  verifiedMinor: number,
): RequestEvidence {
  if (settledMinor <= 0) return "awaiting";
  if (verifiedMinor >= settledMinor) return "verified";
  if (verifiedMinor > 0) return "mixed";
  return "recorded_unverified";
}

/** A request past its expiry that still says awaiting is presented as expired. */
export function effectiveRequestStatus(
  request: { status: PaymentRequestStatus; expires_at: string; settled_minor: number },
  now: Date = new Date(),
): PaymentRequestStatus {
  if (request.status === "awaiting" && request.expires_at <= now.toISOString()) return "expired";
  return request.status;
}
