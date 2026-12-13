/**
 * Source adapters: bytes and text in, a reading out.
 *
 * Each adapter is deterministic and side-effect free. It has no database, no
 * session and no posting path, which is what makes the same reading reproducible
 * in a test and impossible to use as a shortcut into the ledger.
 */
import "server-only";

import { normalisePhone } from "./phone";
import type { AdapterReading, AcquisitionFields, ReviewReason } from "./types";
import { parseUpiUri, type UpiPaymentPayload } from "./upi-uri";
import { analyseChat, needsReview } from "./whatsapp";

function field(value: string | number | null, confidence: number, evidence: string | null) {
  return { value, confidence, evidence };
}

/* -------------------------------------------------------------------------- */
/* UPI                                                                        */
/* -------------------------------------------------------------------------- */

export type UpiReading =
  | { ok: true; payload: UpiPaymentPayload; reading: AdapterReading }
  | { ok: false; reason: string };

export function readUpi(input: string, kind: "upi_qr" | "upi_link"): UpiReading {
  const parsed = parseUpiUri(input);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  const payload = parsed.payload;
  const fields: AcquisitionFields = {
    vpa: field(payload.vpa, 0.95, payload.raw),
    payeeName: payload.payeeName ? field(payload.payeeName, 0.9, payload.raw) : undefined,
    amountMinor: payload.amountMinor !== null ? field(payload.amountMinor, 0.9, payload.raw) : undefined,
    currency: field(payload.currency, 0.95, "cu"),
    reference: payload.reference ? field(payload.reference, 0.9, payload.raw) : undefined,
    note: payload.note ? field(payload.note, 0.8, payload.raw) : undefined,
  };

  const reading: AdapterReading = {
    // The stable external identity is the payee, not this one transaction: a
    // second QR for the same shop must be recognised as a change to the same
    // payee, not as an unrelated fact.
    sourceId: payload.vpa,
    evidenceRef: payload.raw,
    evidence: payload.raw,
    fields,
    reasons: [],
    match: { kind: "vpa", value: payload.vpa },
    // The same payee, amount and reference is the same fact. Two scans of the
    // same open-ended QR (no amount) are one saved payee, not two.
    identity: [
      kind,
      payload.vpa,
      payload.amountMinor !== null ? String(payload.amountMinor) : "",
      payload.reference ?? "",
    ],
  };

  return { ok: true, payload, reading };
}

/* -------------------------------------------------------------------------- */
/* Contacts                                                                   */
/* -------------------------------------------------------------------------- */

export interface RawContact {
  name?: string | null;
  phone?: string | null;
}

export type ContactReading =
  | { ok: true; reading: AdapterReading; name: string; phone: string }
  | { ok: false; reason: "invalid_phone" | "empty" };

/**
 * One selected contact into one reading.
 *
 * Only the name and number the person picked are used. A contact is never
 * assumed to be a customer, never assumed to have a UPI ID, and never marked
 * verified: the engine always adds `contact_not_customer`, and adding them to
 * the books is a separate, explicit click.
 */
export function readContact(contact: RawContact): ContactReading {
  const name = String(contact.name ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
  const rawPhone = String(contact.phone ?? "").trim();
  if (!rawPhone) return { ok: false, reason: "empty" };

  const phone = normalisePhone(rawPhone);
  if (!phone.ok) return { ok: false, reason: "invalid_phone" };

  const fields: AcquisitionFields = {
    phone: field(phone.e164, 0.95, rawPhone),
    contactName: name ? field(name, 0.8, "contact name") : undefined,
  };

  return {
    ok: true,
    name: name || phone.e164,
    phone: phone.e164,
    reading: {
      sourceId: phone.e164,
      evidenceRef: `contact:${phone.e164}`,
      evidence: `Contact ${name || "(no name)"} · ${phone.e164}`,
      fields,
      reasons: [],
      match: { kind: "phone", value: phone.e164 },
      identity: ["contacts", phone.e164, name.toLowerCase()],
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Shared conversations                                                       */
/* -------------------------------------------------------------------------- */

export interface ChatReadings {
  messages: number;
  readings: AdapterReading[];
  skipped: number;
}

/**
 * A shared conversation into readings, one per message that says something
 * about money.
 *
 * A promise, a claim of payment, a due amount and a dispute all become review
 * items; none becomes a transaction. The identity includes the line number and
 * wording, so re-sharing the same export updates the same rows.
 */
export function readChat(source: string, limit = 40): ChatReadings {
  const { messages, findings } = analyseChat(source);
  const readings: AdapterReading[] = [];
  let skipped = 0;

  for (const finding of findings) {
    if (!needsReview(finding.signals)) {
      skipped += 1;
      continue;
    }
    if (readings.length >= limit) {
      skipped += 1;
      continue;
    }

    const fields: AcquisitionFields = {
      amountMinor:
        finding.amountMinor !== null
          ? field(finding.amountMinor, finding.confidence, finding.message.text)
          : undefined,
      reference: finding.reference
        ? field(finding.reference, 0.8, finding.message.text)
        : undefined,
      date: finding.message.date ? field(finding.message.date, 0.7, "message timestamp") : undefined,
    };

    const reasons: ReviewReason[] = [];
    if (finding.signals.includes("payment_promise")) reasons.push("chat_promise");
    if (finding.signals.includes("dispute")) reasons.push("chat_dispute");
    if (finding.signals.includes("payment_completed")) reasons.push("payment_unverified");
    if (finding.signals.includes("amount_due")) reasons.push("request_only");

    readings.push({
      sourceId: `${finding.message.date ?? "undated"}#${finding.message.line}`,
      evidenceRef: `chat line ${finding.message.line}`,
      evidence: finding.sentence,
      fields,
      reasons,
      identity: [
        "whatsapp",
        String(finding.message.line),
        finding.message.date ?? "",
        finding.message.speaker ?? "",
        finding.message.text,
      ],
    });
  }

  return { messages: messages.length, readings, skipped };
}
