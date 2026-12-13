/**
 * Reading a UPI payment URI.
 *
 * `upi://pay?pa=...&pn=...&am=...` is a public handoff between apps, and reading
 * one is deterministic: the parameters are named, the amount has a documented
 * shape, and nothing has to be guessed. This module parses that URI and says so
 * when it cannot.
 *
 * Three things it deliberately does not do:
 *
 *   - It does not claim a payment happened. A URI is a request; the direction is
 *     never inferred from it, and settlement only ever comes from an imported
 *     bank or provider record.
 *   - It does not look inside Google Pay, PhonePe or Paytm. There is no support
 *     for reading another app's private database, and no such thing is attempted.
 *   - It does not treat a lookalike as a UPI ID. `pa` is validated with the same
 *     rule the rest of the app uses for a VPA.
 */
import { parseAmount } from "../money";
import { normaliseVpa } from "../upi/upi";

export interface UpiPaymentPayload {
  /** Lower-cased payee VPA. */
  vpa: string;
  payeeName: string | null;
  amountMinor: number | null;
  currency: string;
  note: string | null;
  reference: string | null;
  merchantCode: string | null;
  mode: string | null;
  /** The exact URI the payload came from, kept as evidence. */
  raw: string;
}

export type UpiParseFailure =
  | "empty"
  | "not_upi"
  | "invalid_vpa"
  | "invalid_amount"
  | "unsupported_currency"
  | "unsupported_action";

export type UpiParseResult =
  | { ok: true; payload: UpiPaymentPayload }
  | { ok: false; reason: UpiParseFailure; raw: string };

/** The URI out of a longer message, or null when there is none. */
export function findUpiUri(text: string): string | null {
  const match = String(text ?? "").match(/upi:\/\/[^\s"'<>]+/i);
  return match ? match[0] : null;
}

/**
 * An Android intent wrapper carries the same parameters before its `#Intent;`
 * suffix. Only the query is read; the intent extras are not interpreted.
 */
function unwrapIntent(source: string): string | null {
  const match = source.match(/intent:\/\/pay\?([^#]*)/i);
  if (!match) return null;
  return `upi://pay?${match[1]}`;
}

function tidyName(value: string | null): string | null {
  if (!value) return null;
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // A broken escape is left as it is rather than dropped: the review card
    // shows the reading and the person can correct it.
  }
  const cleaned = decoded.replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, 80) : null;
}

function limit(value: string | null, length: number): string | null {
  if (!value) return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, length) : null;
}

export function parseUpiUri(input: string): UpiParseResult {
  const text = String(input ?? "").trim();
  if (!text) return { ok: false, reason: "empty", raw: "" };

  const raw = findUpiUri(text) ?? unwrapIntent(text);
  if (!raw) return { ok: false, reason: "not_upi", raw: text.slice(0, 400) };

  const lower = raw.toLowerCase();
  if (!lower.startsWith("upi://")) return { ok: false, reason: "not_upi", raw };

  const queryAt = raw.indexOf("?");
  const action = raw.slice("upi://".length, queryAt < 0 ? undefined : queryAt).replace(/\/+$/, "").toLowerCase();
  // `upi://pay` is the documented action. Anything else (a collect request, a
  // mandate) is a different flow this build does not implement, and reading it
  // as a payment URI would be wrong.
  if (action && action !== "pay") {
    return { ok: false, reason: "unsupported_action", raw };
  }

  const params = new URLSearchParams(queryAt < 0 ? "" : raw.slice(queryAt + 1));
  const vpaRaw = params.get("pa") ?? params.get("payeeVpa") ?? "";
  const checked = normaliseVpa(vpaRaw);
  if (!checked.ok) {
    return { ok: false, reason: checked.reason === "empty" ? "invalid_vpa" : "invalid_vpa", raw };
  }

  const currencyRaw = (params.get("cu") ?? params.get("currency") ?? "INR").trim().toUpperCase();
  if (currencyRaw && currencyRaw !== "INR") {
    return { ok: false, reason: "unsupported_currency", raw };
  }

  const amountRaw = params.get("am") ?? params.get("amount") ?? "";
  let amountMinor: number | null = null;
  if (amountRaw.trim()) {
    const parsed = parseAmount(amountRaw);
    if (!parsed.ok || parsed.minor <= 0) {
      return { ok: false, reason: "invalid_amount", raw };
    }
    amountMinor = parsed.minor;
  }

  return {
    ok: true,
    payload: {
      vpa: checked.vpa,
      payeeName: tidyName(params.get("pn") ?? params.get("payeeName")),
      amountMinor,
      currency: "INR",
      note: limit(params.get("tn") ?? params.get("note"), 120),
      reference: limit(params.get("tr") ?? params.get("tid") ?? params.get("ref"), 60),
      merchantCode: limit(params.get("mc"), 12),
      mode: limit(params.get("mode"), 4),
      raw: raw.slice(0, 1000),
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Changed and conflicting payee information                                  */
/* -------------------------------------------------------------------------- */

export interface PaymentProfileIdentity {
  vpa: string;
  payeeName: string;
}

export type ProfileConflict =
  | "new"
  | "same"
  | "payee_name_changed"
  | "payee_vpa_changed";

/**
 * Compares what a QR or link says with what the business already saved.
 *
 * A name that changed for the same UPI ID matters: it is how a payee is
 * impersonated. A second UPI ID for the same name matters too, because paying
 * the wrong one sends money to the wrong account. Both are surfaced for review;
 * neither is auto-corrected.
 */
export function detectProfileConflict(
  reading: PaymentProfileIdentity,
  saved: PaymentProfileIdentity[],
): ProfileConflict {
  const vpa = reading.vpa.toLowerCase();
  const name = reading.payeeName?.trim().toLowerCase() ?? "";

  const sameVpa = saved.find((entry) => entry.vpa.toLowerCase() === vpa);
  if (sameVpa) {
    const savedName = sameVpa.payeeName.trim().toLowerCase();
    if (name && savedName && name !== savedName) return "payee_name_changed";
    return "same";
  }

  if (name) {
    const sameName = saved.find((entry) => entry.payeeName.trim().toLowerCase() === name);
    if (sameName && sameName.vpa.toLowerCase() !== vpa) return "payee_vpa_changed";
  }

  return "new";
}

/** A sentence the Add screen can understand, built only from what was read. */
export function upiPayloadSentence(payload: UpiPaymentPayload): string {
  const rupees = payload.amountMinor !== null ? (payload.amountMinor / 100).toFixed(2) : null;
  const parts = [
    payload.payeeName ? `UPI payment to ${payload.payeeName}` : "UPI payment",
    rupees ? `of ₹${rupees}` : null,
    `(${payload.vpa})`,
    payload.note ? `for ${payload.note}` : null,
    payload.reference ? `ref ${payload.reference}` : null,
  ].filter(Boolean);
  return parts.join(" ");
}
