/**
 * Shared domain vocabulary. The UI, the posting engine and the reports all read
 * from these definitions so a transaction type can never mean two things.
 */

export const TX_TYPES = [
  "money_in",
  "money_out",
  "income",
  "expense",
  "credit_sale",
  "credit_purchase",
  "transfer",
  "reversal",
] as const;

export type TxType = (typeof TX_TYPES)[number];

export type EditableTxType = Exclude<TxType, "reversal">;

export type FlowDirection = "in" | "out" | "neutral";

export interface TxMeta {
  label: string;
  short: string;
  hint: string;
  direction: FlowDirection;
  cashFlow: boolean;
  needsParty: "customer" | "supplier" | null;
  needsCategory: boolean;
  needsAccount: boolean;
  defaultMethod: PaymentMethod | null;
}

export const TX_META: Record<TxType, TxMeta> = {
  money_in: {
    label: "Payment received",
    short: "Received",
    hint: "Money came in from a customer, settling what they owe.",
    direction: "in",
    cashFlow: true,
    needsParty: "customer",
    needsCategory: false,
    needsAccount: true,
    defaultMethod: null,
  },
  money_out: {
    label: "Payment made",
    short: "Paid",
    hint: "Money went out to a supplier, settling what you owe them.",
    direction: "out",
    cashFlow: true,
    needsParty: "supplier",
    needsCategory: false,
    needsAccount: true,
    defaultMethod: null,
  },
  income: {
    label: "Sale / income",
    short: "Income",
    hint: "Money received straight away for goods or services.",
    direction: "in",
    cashFlow: true,
    needsParty: null,
    needsCategory: true,
    needsAccount: true,
    defaultMethod: null,
  },
  expense: {
    label: "Expense",
    short: "Expense",
    hint: "Money spent on the business, paid at the time.",
    direction: "out",
    cashFlow: true,
    needsParty: null,
    needsCategory: true,
    needsAccount: true,
    defaultMethod: null,
  },
  credit_sale: {
    label: "Credit sale",
    short: "Credit sale",
    hint: "Goods or services given on credit. No money moves yet.",
    direction: "neutral",
    cashFlow: false,
    needsParty: "customer",
    needsCategory: true,
    needsAccount: false,
    defaultMethod: "credit",
  },
  credit_purchase: {
    label: "Credit purchase",
    short: "Credit bill",
    hint: "A supplier bill recorded now and paid later.",
    direction: "neutral",
    cashFlow: false,
    needsParty: "supplier",
    needsCategory: true,
    needsAccount: false,
    defaultMethod: "credit",
  },
  transfer: {
    label: "Transfer between accounts",
    short: "Transfer",
    hint: "Move money between your own accounts. Never income or expense.",
    direction: "neutral",
    cashFlow: false,
    needsParty: null,
    needsCategory: false,
    needsAccount: true,
    defaultMethod: null,
  },
  reversal: {
    label: "Reversal",
    short: "Reversal",
    hint: "Cancels an earlier entry with an equal and opposite posting.",
    direction: "neutral",
    cashFlow: false,
    needsParty: null,
    needsCategory: false,
    needsAccount: false,
    defaultMethod: null,
  },
};

export const EDITABLE_TX_TYPES: EditableTxType[] = [
  "money_in",
  "money_out",
  "income",
  "expense",
  "credit_sale",
  "credit_purchase",
  "transfer",
];

export const VERIFICATION_STATUSES = [
  "unverified",
  "pending",
  "successful",
  "failed",
  "reversed",
  "refunded",
  "matched",
  "unmatched",
  "needs_review",
] as const;

export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export type Tone = "neutral" | "positive" | "negative" | "warning" | "info";

export const VERIFICATION_META: Record<
  VerificationStatus,
  { label: string; description: string; tone: Tone }
> = {
  unverified: {
    label: "Unverified",
    description: "Written down by hand. Nothing has confirmed the money moved.",
    tone: "neutral",
  },
  pending: {
    label: "Pending",
    description: "Waiting for the payment to clear.",
    tone: "warning",
  },
  successful: {
    label: "Successful",
    description: "Confirmed as completed at the payment source.",
    tone: "positive",
  },
  failed: {
    label: "Failed",
    description: "The payment did not go through.",
    tone: "negative",
  },
  reversed: {
    label: "Reversed",
    description: "The entry was reversed in the ledger.",
    tone: "negative",
  },
  refunded: {
    label: "Refunded",
    description: "Money was returned to the payer.",
    tone: "info",
  },
  matched: {
    label: "Matched",
    description: "Agreed against a bank or UPI record.",
    tone: "positive",
  },
  unmatched: {
    label: "Unmatched",
    description: "A record exists but does not agree with the ledger.",
    tone: "warning",
  },
  needs_review: {
    label: "Needs review",
    description: "Something does not add up and a person should look at it.",
    tone: "warning",
  },
};

export const VERIFICATION_SOURCES = [
  "manual_entry",
  "upi_reference",
  "bank_statement",
  "payment_screenshot",
  "whatsapp_message",
  "bank_sms",
  "other",
] as const;

export type VerificationSource = (typeof VERIFICATION_SOURCES)[number];

export const SOURCE_LABELS: Record<VerificationSource, string> = {
  manual_entry: "Entered by hand",
  upi_reference: "UPI reference",
  bank_statement: "Bank statement",
  payment_screenshot: "Payment screenshot",
  whatsapp_message: "WhatsApp message",
  bank_sms: "Bank SMS notification",
  other: "Other evidence",
};

/**
 * How strong the evidence behind a verification status is.
 *
 * - `none`: nothing is attached.
 * - `declared`: a person typed a reference. It is a claim, not a match.
 * - `documentary`: a screenshot or message. Useful context, still not a match.
 * - `authoritative`: reconciled against an imported statement record. This is
 *   the only level that can stand behind `matched`.
 */
export const EVIDENCE_AUTHORITIES = ["none", "declared", "documentary", "authoritative"] as const;
export type EvidenceAuthority = (typeof EVIDENCE_AUTHORITIES)[number];

export const AUTHORITY_LABELS: Record<EvidenceAuthority, string> = {
  none: "No evidence",
  declared: "Declared by hand",
  documentary: "Document (not reconciled)",
  authoritative: "Reconciled to a statement",
};

/** Statuses that assert money moved. Only authoritative evidence may hold them. */
export const VERIFIED_STATUSES: VerificationStatus[] = ["matched", "successful"];

/** Statuses that describe a bill rather than a movement of money. */
export function isCreditType(type: string): boolean {
  return type === "credit_sale" || type === "credit_purchase";
}

export const PAYMENT_METHODS = [
  "cash",
  "upi",
  "bank_transfer",
  "cheque",
  "card",
  "credit",
  "other",
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: "Cash",
  upi: "UPI",
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  card: "Card",
  credit: "On credit",
  other: "Other",
};

export const ACCOUNT_KINDS = ["cash", "bank", "upi", "other"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = {
  cash: "Cash",
  bank: "Bank",
  upi: "UPI",
  other: "Other",
};

export const METHOD_FOR_ACCOUNT_KIND: Record<AccountKind, PaymentMethod> = {
  cash: "cash",
  bank: "bank_transfer",
  upi: "upi",
  other: "other",
};

export function isTxType(value: string): value is TxType {
  return (TX_TYPES as readonly string[]).includes(value);
}

export function isEditableTxType(value: string): value is EditableTxType {
  return (EDITABLE_TX_TYPES as readonly string[]).includes(value);
}

export function isVerificationStatus(value: string): value is VerificationStatus {
  return (VERIFICATION_STATUSES as readonly string[]).includes(value);
}

export function isPaymentMethod(value: string): value is PaymentMethod {
  return (PAYMENT_METHODS as readonly string[]).includes(value);
}

export function isEvidenceAuthority(value: string): value is EvidenceAuthority {
  return (EVIDENCE_AUTHORITIES as readonly string[]).includes(value);
}

/** A transaction's effect on the business: inflow, outflow, or neither. */
export function signedAmount(tx: { type: TxType; amount_minor: number }): number {
  const meta = TX_META[tx.type];
  if (meta.direction === "in") return tx.amount_minor;
  if (meta.direction === "out") return -tx.amount_minor;
  return 0;
}
