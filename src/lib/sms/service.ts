/**
 * The SMS intelligence service.
 *
 * Pipeline, in order and without shortcuts:
 *   1. deterministic classification (OTP/promotion/transaction)
 *   2. bank-specific deterministic parsing
 *   3. counterparty extraction (inside the parser)
 *   4. optional AI interpretation, only for ambiguity and only with consent
 *   5. customer/supplier matching against this business's own records
 *   6. business/personal classification (unknown is never assumed)
 *   7. duplicate detection against payments and statement lines
 *   8. confidence assessment
 *   9. a proposal — never an automatic ledger write
 *
 * The device cannot post. Only a person in the web app calls
 * `confirmSmsEvent`, which posts through the existing ledger engine and stores
 * bank-notification (documentary) evidence. SMS evidence can never produce
 * `matched`; that requires an imported statement line.
 */

import "server-only";

import { all, newId, nowIso, one, run } from "../db";
import { insertAudit, insertVerificationEvent } from "../db/events";
import { createTransaction } from "../ledger";
import { minorToInput } from "../money";
import { allocatePayment } from "../queries/outstanding";
import { DEFAULT_TIMEZONE, businessDate, toBusinessTime } from "../timezone";
import { aiConfigured, interpretAmbiguity } from "./ai";
import { MAX_AI_CALLS_PER_BATCH, reserveAiCall } from "./ai-budget";
import { sha256Hex } from "./crypto";
import {
  adoptSmsEventTransaction,
  claimSmsEvent,
  findEquivalentForConfirm,
  findLinkedSmsTransaction,
  releaseSmsEventClaim,
} from "./dedup";
import { suggestSmsMatch, type SmsMatch } from "./match";
import { SMS_PARSER_VERSION, parseSms, type ParsedSms } from "./parse";
import { touchSync } from "./devices";

export const MAX_EVENTS_PER_BATCH = 200;
const MAX_BODY_LENGTH = 4000;
const MAX_DAILY_BATCHES = 500;

export type SmsEventStatus =
  | "detected"
  | "needs_review"
  | "proposed"
  | "recorded"
  | "reconciled"
  | "duplicate"
  | "personal"
  | "dismissed"
  | "failed";

export interface SmsEventRow {
  id: string;
  business_id: string;
  device_id: string | null;
  source: "android" | "manual";
  provider_message_id: string | null;
  sender: string;
  received_at: string;
  body: string;
  classification: ParsedSms["classification"];
  bank_code: string | null;
  language: string;
  parser_version: string;
  confidence: number;
  confidence_band: "high" | "medium" | "low";
  confidence_reasons: string | null;
  amount_minor: number | null;
  currency: string | null;
  direction: "credit" | "debit" | null;
  occurred_at: string | null;
  business_date: string | null;
  upi_reference: string | null;
  bank_reference: string | null;
  account_hint: string | null;
  counterparty_name: string | null;
  counterparty_vpa: string | null;
  narration: string | null;
  balance_minor: number | null;
  is_internal_transfer: number;
  is_reversal: number;
  business_classification: "business" | "personal" | "unknown";
  suggested_transaction_type: string | null;
  suggested_party_id: string | null;
  suggested_invoice_id: string | null;
  suggested_request_id: string | null;
  match_score: number | null;
  match_reason: string | null;
  duplicate_of_transaction_id: string | null;
  status: SmsEventStatus;
  review_reason: string | null;
  transaction_id: string | null;
  ai_used: number;
  ai_note: string | null;
  created_at: string;
  updated_at: string;
  recorded_at: string | null;
  reconciled_at: string | null;
  party_name?: string | null;
}

export interface IncomingSms {
  messageId?: string;
  sender: string;
  receivedAt: string;
  body: string;
}

export interface IngestResult {
  ok: true;
  accepted: number;
  duplicates: number;
  rejected: number;
  results: {
    messageId: string;
    status: string;
    eventId?: string;
    reason?: string;
    amountMinor?: number | null;
    direction?: "credit" | "debit" | null;
    counterparty?: string | null;
    band?: "high" | "medium" | "low" | null;
  }[];
}

type IngestFailure = { ok: false; reason: string };

/* -------------------------------------------------------------------------- */
/* Ingest                                                                     */
/* -------------------------------------------------------------------------- */

function fingerprintBasis(source: "android" | "manual", event: IncomingSms): string {
  return source === "manual"
    ? `manual|${event.sender}|${event.body}`
    : `${event.sender}|${event.receivedAt}|${event.body}`;
}

function decide(
  parsed: ParsedSms,
  match: SmsMatch,
): { status: SmsEventStatus; reviewReason: string | null; suggestedType: string | null } {
  if (parsed.classification === "otp") return { status: "dismissed", reviewReason: "otp_excluded", suggestedType: null };
  if (parsed.classification === "promotional") {
    return { status: "dismissed", reviewReason: "promotional", suggestedType: null };
  }
  if (parsed.classification === "not_transaction") {
    return { status: "dismissed", reviewReason: "not_a_transaction", suggestedType: null };
  }
  if (parsed.classification === "unknown_sender") {
    return { status: "needs_review", reviewReason: "unknown_sender", suggestedType: null };
  }
  if (!parsed.amountMinor || !parsed.direction || !parsed.businessDate) {
    return { status: "needs_review", reviewReason: "incomplete", suggestedType: null };
  }
  if (parsed.currency && parsed.currency !== "INR") {
    return { status: "needs_review", reviewReason: "unsupported_currency", suggestedType: null };
  }
  if (match.duplicateTransactionId || match.duplicateEventId || match.statementLineId) {
    return { status: "duplicate", reviewReason: "already_recorded", suggestedType: null };
  }
  if (parsed.isInternalTransfer) {
    return { status: "needs_review", reviewReason: "internal_transfer", suggestedType: "transfer" };
  }
  if (parsed.isReversal) {
    return {
      status: "needs_review",
      reviewReason: "reversal_or_refund",
      suggestedType: parsed.direction === "credit" ? "money_in" : "money_out",
    };
  }
  const suggestedType = parsed.direction === "credit" ? "money_in" : "money_out";
  if (match.partyId && parsed.confidenceBand === "high") {
    return { status: "proposed", reviewReason: null, suggestedType };
  }
  return {
    status: "needs_review",
    reviewReason: match.partyId ? "confirm_party" : parsed.confidenceBand === "low" ? "low_confidence" : "no_party",
    suggestedType,
  };
}

export async function ingestSmsBatch(input: {
  businessId: string;
  deviceId: string | null;
  source: "android" | "manual";
  batchKey: string;
  actor: string;
  events: IncomingSms[];
  timeZone?: string;
  businessName?: string;
  aiConsent?: boolean;
}): Promise<IngestResult | IngestFailure> {
  if (input.events.length === 0) return { ok: false, reason: "noEvents" };
  if (input.events.length > MAX_EVENTS_PER_BATCH) return { ok: false, reason: "batchTooLarge" };

  const timeZone = input.timeZone ?? DEFAULT_TIMEZONE;

  if (input.deviceId) {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const runs = Number(
      (await one<{ n: number }>(
        `SELECT COUNT(*) AS n FROM sms_sync_runs WHERE device_id = ? AND created_at >= ?`,
        [input.deviceId, since],
      ))?.n ?? 0,
    );
    if (runs >= MAX_DAILY_BATCHES) return { ok: false, reason: "tooManySyncs" };

    const previous = await one<{ result_json: string | null }>(
      `SELECT result_json FROM sms_sync_runs WHERE device_id = ? AND batch_key = ?`,
      [input.deviceId, input.batchKey],
    );
    if (previous?.result_json) {
      try {
        return JSON.parse(previous.result_json) as IngestResult;
      } catch {
        // A corrupt receipt is not a reason to reject a retry; fall through.
      }
    }
  }

  let accepted = 0;
  let duplicates = 0;
  let rejected = 0;
  const results: IngestResult["results"] = [];

  let aiCallsThisBatch = 0;

  for (const incoming of input.events) {
    const sender = (incoming.sender ?? "").trim().slice(0, 64);
    const body = (incoming.body ?? "").trim();
    const receivedAt = (incoming.receivedAt ?? "").trim();
    const messageId = (incoming.messageId ?? "").trim().slice(0, 128);

    if (!sender || body.length < 3 || body.length > MAX_BODY_LENGTH || Number.isNaN(Date.parse(receivedAt))) {
      rejected += 1;
      results.push({ messageId, status: "rejected", reason: "invalid" });
      continue;
    }

    const basis = fingerprintBasis(input.source, { ...incoming, sender, body, receivedAt });
    const fingerprint = await sha256Hex(basis);
    const bodyHash = await sha256Hex(body);
    const existing = await one<{
      id: string;
      status: SmsEventStatus;
      amount_minor: number | null;
      direction: "credit" | "debit" | null;
      counterparty_name: string | null;
      confidence_band: "high" | "medium" | "low";
    }>(
      `SELECT id, status, amount_minor, direction, counterparty_name, confidence_band
       FROM sms_events WHERE business_id = ? AND event_fingerprint = ?`,
      [input.businessId, fingerprint],
    );
    if (existing) {
      duplicates += 1;
      results.push({
        messageId,
        status: existing.status,
        eventId: existing.id,
        reason: "duplicate",
        amountMinor: existing.amount_minor,
        direction: existing.direction,
        counterparty: existing.counterparty_name,
        band: existing.confidence_band,
      });
      continue;
    }

    const parsed = parseSms(sender, body, receivedAt, {
      businessName: input.businessName,
      timeZone,
    });
    const match =
      parsed.amountMinor && parsed.direction && parsed.businessDate
        ? await suggestSmsMatch({
            businessId: input.businessId,
            parsed,
            today: businessDate(new Date(), timeZone),
          })
        : { partyId: null, partyName: null, duplicateTransactionId: null, duplicateEventId: null, statementLineId: null, invoiceId: null, invoiceRef: null, requestId: null, score: 0, reason: "no_match" } as SmsMatch;

    const decision = decide(parsed, match);

    let businessClassification: "business" | "personal" | "unknown" = match.partyId ? "business" : "unknown";
    let aiUsed = 0;
    let aiNote: string | null = null;
    if (
      input.aiConsent &&
      aiConfigured() &&
      aiCallsThisBatch < MAX_AI_CALLS_PER_BATCH &&
      parsed.classification === "transaction" &&
      parsed.confidenceBand !== "high" &&
      decision.status === "needs_review"
    ) {
      // The budget is claimed before the provider call. A refusal is silent:
      // the deterministic result is already good enough to review.
      const budget = await reserveAiCall({
        businessId: input.businessId,
        deviceId: input.deviceId,
        day: businessDate(new Date(), timeZone),
      });
      if (budget.ok) {
        aiCallsThisBatch += 1;
        const suggestion = await interpretAmbiguity({
          parsed,
          businessName: input.businessName ?? "Business",
          consent: true,
        });
        if (suggestion) {
          aiUsed = 1;
          aiNote = suggestion.note || `${suggestion.businessClassification} (AI suggestion)`;
          if (suggestion.businessClassification !== "unknown") {
            businessClassification = suggestion.businessClassification;
          }
        }
      }
    }

    const storeBody = ["otp", "promotional", "not_transaction"].includes(parsed.classification)
      ? `[excluded:${parsed.classification}]`
      : body;

    const id = newId();
    const at = nowIso();
    try {
      await run(
        `INSERT INTO sms_events
           (id, business_id, device_id, source, provider_message_id, sender, received_at, body, body_hash,
            event_fingerprint, classification, bank_code, language, parser_version, confidence,
            confidence_band, confidence_reasons, amount_minor, currency, direction, occurred_at,
            business_date, upi_reference, bank_reference, account_hint, counterparty_name, counterparty_vpa,
            narration, balance_minor, is_internal_transfer, is_reversal, business_classification,
            suggested_transaction_type, suggested_party_id, suggested_invoice_id, suggested_request_id,
            match_score, match_reason, duplicate_of_transaction_id, duplicate_of_event_id, status,
            review_reason, ai_used, ai_note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                 ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.businessId,
          input.deviceId,
          input.source,
          messageId || null,
          sender,
          receivedAt,
          storeBody,
          bodyHash,
          fingerprint,
          parsed.classification,
          parsed.bankCode,
          parsed.language,
          SMS_PARSER_VERSION,
          parsed.confidence,
          parsed.confidenceBand,
          parsed.reasons.join(","),
          parsed.amountMinor,
          parsed.currency,
          parsed.direction,
          parsed.occurredAt,
          parsed.businessDate,
          parsed.upiReference,
          parsed.bankReference,
          parsed.accountHint,
          parsed.counterpartyName,
          parsed.counterpartyVpa,
          storeBody === body ? parsed.narration : null,
          parsed.balanceMinor,
          parsed.isInternalTransfer ? 1 : 0,
          parsed.isReversal ? 1 : 0,
          businessClassification,
          decision.suggestedType,
          match.partyId,
          match.invoiceId,
          match.requestId,
          match.score,
          match.reason,
          match.duplicateTransactionId,
          match.duplicateEventId,
          decision.status,
          decision.reviewReason,
          aiUsed,
          aiNote,
          at,
          at,
        ],
      );
      accepted += 1;
      results.push({
        messageId,
        status: decision.status,
        eventId: id,
        amountMinor: parsed.amountMinor,
        direction: parsed.direction,
        counterparty: parsed.counterpartyName,
        band: parsed.confidenceBand,
      });
    } catch {
      // The unique fingerprint is the real guard. A concurrent retry that lost
      // the race is reported as a duplicate, not as an error to the phone.
      const raced = await one<{ id: string; status: SmsEventStatus }>(
        `SELECT id, status FROM sms_events WHERE business_id = ? AND event_fingerprint = ?`,
        [input.businessId, fingerprint],
      );
      duplicates += 1;
      results.push({
        messageId,
        status: raced?.status ?? "duplicate",
        eventId: raced?.id,
        reason: "duplicate",
      });
    }
  }

  const receipt: IngestResult = { ok: true, accepted, duplicates, rejected, results };

  if (input.deviceId) {
    try {
      await run(
        `INSERT INTO sms_sync_runs
           (id, business_id, device_id, batch_key, event_count, accepted_count, duplicate_count,
            rejected_count, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newId(),
          input.businessId,
          input.deviceId,
          input.batchKey.slice(0, 120),
          input.events.length,
          accepted,
          duplicates,
          rejected,
          JSON.stringify(receipt),
          nowIso(),
        ],
      );
    } catch {
      // The batch was already recorded by a retry; the events themselves are
      // idempotent, so the receipt is allowed to be missing.
    }
    await touchSync({ deviceId: input.deviceId, businessId: input.businessId });
  }

  await insertAudit(
    input.businessId,
    "sms_event",
    input.deviceId ?? "manual",
    "sms_batch_ingested",
    input.actor,
    `Detected ${accepted} SMS message${accepted === 1 ? "" : "s"} (${duplicates} duplicate, ${rejected} rejected)`,
    { accepted, duplicates, rejected, source: input.source },
  );

  return receipt;
}

/**
 * Fallback for a phone that cannot use SMS permission: paste messages in the web
 * app. One message per block, optionally prefixed by its sender id.
 */
export async function ingestPastedSms(input: {
  businessId: string;
  actor: string;
  text: string;
  timeZone?: string;
  businessName?: string;
}): Promise<IngestResult | IngestFailure> {
  const blocks = input.text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .slice(0, 50);
  if (blocks.length === 0) return { ok: false, reason: "noEvents" };

  const events: IncomingSms[] = blocks.map((block) => {
    const lines = block.split(/\n/);
    let sender = "MANUAL";
    if (lines.length > 1 && /^(?:[A-Z]{2}-)?[A-Z0-9]{4,12}$/.test(lines[0].trim())) {
      sender = lines[0].trim();
      lines.shift();
    }
    return {
      sender,
      receivedAt: nowIso(),
      body: lines.join(" ").trim() || block,
    };
  });

  return ingestSmsBatch({
    businessId: input.businessId,
    deviceId: null,
    source: "manual",
    batchKey: `manual-${newId()}`,
    actor: input.actor,
    events,
    timeZone: input.timeZone,
    businessName: input.businessName,
    aiConsent: false,
  });
}

/* -------------------------------------------------------------------------- */
/* Review and recording                                                       */
/* -------------------------------------------------------------------------- */

export async function listReviewEvents(businessId: string, limit = 30): Promise<SmsEventRow[]> {
  return all<SmsEventRow>(
    `SELECT e.*, p.name AS party_name
     FROM sms_events e
     LEFT JOIN parties p ON p.id = e.suggested_party_id
     WHERE e.business_id = ? AND e.status IN ('needs_review','proposed')
     ORDER BY CASE e.confidence_band WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
              e.received_at DESC
     LIMIT ?`,
    [businessId, limit],
  );
}

export async function listRecentEvents(businessId: string, limit = 25): Promise<SmsEventRow[]> {
  return all<SmsEventRow>(
    `SELECT e.*, p.name AS party_name
     FROM sms_events e
     LEFT JOIN parties p ON p.id = e.suggested_party_id
     WHERE e.business_id = ? AND e.status NOT IN ('dismissed')
     ORDER BY e.received_at DESC
     LIMIT ?`,
    [businessId, limit],
  );
}

export async function getSmsEvent(businessId: string, id: string): Promise<SmsEventRow | null> {
  return one<SmsEventRow>(`SELECT * FROM sms_events WHERE id = ? AND business_id = ?`, [id, businessId]);
}

export async function smsSummary(businessId: string, timeZone = DEFAULT_TIMEZONE) {
  const from = businessDate(new Date(Date.now() - 30 * 86_400_000), timeZone);
  const row = await one<{
    detected: number;
    recorded: number;
    review: number;
    duplicate: number;
    reconciled: number;
  }>(
    `SELECT
       COALESCE(SUM(CASE WHEN status NOT IN ('dismissed') THEN 1 ELSE 0 END), 0) AS detected,
       COALESCE(SUM(CASE WHEN status IN ('recorded','reconciled') THEN 1 ELSE 0 END), 0) AS recorded,
       COALESCE(SUM(CASE WHEN status IN ('needs_review','proposed') THEN 1 ELSE 0 END), 0) AS review,
       COALESCE(SUM(CASE WHEN status = 'duplicate' THEN 1 ELSE 0 END), 0) AS duplicate,
       COALESCE(SUM(CASE WHEN status = 'reconciled' THEN 1 ELSE 0 END), 0) AS reconciled
     FROM sms_events
     WHERE business_id = ? AND business_date >= ?`,
    [businessId, from],
  );
  const devices = await one<{ active: number; errors: number; lastSync: string | null }>(
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active,
       COALESCE(SUM(CASE WHEN last_error IS NOT NULL THEN 1 ELSE 0 END), 0) AS errors,
       MAX(last_sync_at) AS lastSync
     FROM sms_devices WHERE business_id = ? AND status <> 'revoked'`,
    [businessId],
  );
  return {
    detected: Number(row?.detected ?? 0),
    recorded: Number(row?.recorded ?? 0),
    review: Number(row?.review ?? 0),
    duplicate: Number(row?.duplicate ?? 0),
    reconciled: Number(row?.reconciled ?? 0),
    devices: Number(devices?.active ?? 0),
    errors: Number(devices?.errors ?? 0),
    lastSync: devices?.lastSync ?? null,
  };
}

export async function confirmSmsEvent(input: {
  businessId: string;
  actor: string;
  eventId: string;
  partyId: string;
  accountId: string;
  invoiceId?: string;
  timeZone?: string;
}): Promise<{ ok: true; transactionRef: string; warnings: string[] } | { ok: false; reason: string }> {
  const timeZone = input.timeZone ?? DEFAULT_TIMEZONE;
  const event = await getSmsEvent(input.businessId, input.eventId);
  if (!event) return { ok: false, reason: "notFound" };
  // An event is linked to at most one ledger entry. This also covers an event
  // that was flagged for review *after* it was recorded: flagging never makes a
  // second posting possible.
  if (event.transaction_id) {
    const tx = await one<{ ref: string }>(
      `SELECT ref FROM transactions WHERE id = ? AND business_id = ?`,
      [event.transaction_id, input.businessId],
    );
    return tx ? { ok: true, transactionRef: tx.ref, warnings: [] } : { ok: false, reason: "notFound" };
  }
  // A message the ingest matcher already found in the ledger has nothing left
  // to post. Naming the entry it found lets the person open the payment that
  // already exists, instead of being told only that the message was handled.
  if (event.status === "duplicate") {
    if (event.duplicate_of_transaction_id) {
      const existing = await one<{ ref: string }>(
        `SELECT ref FROM transactions WHERE id = ? AND business_id = ? AND status = 'posted'`,
        [event.duplicate_of_transaction_id, input.businessId],
      );
      if (existing) {
        return { ok: true, transactionRef: existing.ref, warnings: ["already_in_ledger"] };
      }
    }
    return { ok: false, reason: "alreadyHandled" };
  }
  if (!["needs_review", "proposed", "detected"].includes(event.status)) {
    return { ok: false, reason: "alreadyHandled" };
  }
  if (!event.amount_minor || !event.direction || !event.business_date) {
    return { ok: false, reason: "incomplete" };
  }

  const kind = event.direction === "credit" ? "customer" : "supplier";
  const party = await one<{ id: string; name: string; kind: string }>(
    `SELECT id, name, kind FROM parties WHERE id = ? AND business_id = ? AND is_archived = 0`,
    [input.partyId, input.businessId],
  );
  if (!party) return { ok: false, reason: "partyRequired" };
  if (party.kind !== kind) return { ok: false, reason: "partyKindMismatch" };

  const account = await one<{ id: string; name: string }>(
    `SELECT id, name FROM financial_accounts WHERE id = ? AND business_id = ? AND is_archived = 0`,
    [input.accountId, input.businessId],
  );
  if (!account) return { ok: false, reason: "accountRequired" };

  let invoice: { id: string; amount_minor: number; allocated: number } | null = null;
  if (input.invoiceId) {
    const row = await one<{
      id: string;
      type: string;
      status: string;
      party_id: string | null;
      amount_minor: number;
      allocated: number;
    }>(
      `SELECT t.id, t.type, t.status, t.party_id, t.amount_minor,
              COALESCE((SELECT SUM(pa.amount_minor) FROM payment_allocations pa
                        WHERE pa.invoice_transaction_id = t.id AND pa.reversed_at IS NULL), 0) AS allocated
       FROM transactions t WHERE t.id = ? AND t.business_id = ?`,
      [input.invoiceId, input.businessId],
    );
    if (!row) return { ok: false, reason: "notFound" };
    const expected = kind === "customer" ? "credit_sale" : "credit_purchase";
    if (row.type !== expected || row.status !== "posted") return { ok: false, reason: "invoiceRequired" };
    if (row.party_id !== party.id) return { ok: false, reason: "invoicePartyMismatch" };
    if (Number(row.amount_minor) - Number(row.allocated) <= 0) return { ok: false, reason: "invoiceSettled" };
    invoice = { id: row.id, amount_minor: Number(row.amount_minor), allocated: Number(row.allocated) };
  }

  // The ledger may have changed since this message arrived: a statement, a hand
  // entry, or an earlier confirmation could have posted the same payment. Check
  // again now, right before the write, and take the claim that makes this the
  // only confirmation allowed to post.
  if (!(await claimSmsEvent({ businessId: input.businessId, eventId: event.id }))) {
    const linked = await findLinkedSmsTransaction({
      businessId: input.businessId,
      eventId: event.id,
    });
    return linked
      ? { ok: true, transactionRef: linked.transactionRef, warnings: ["already_recorded"] }
      : { ok: false, reason: "inProgress" };
  }

  // A confirmation that finished between the first read and the claim is now
  // visible. Read the event again while holding the claim.
  const current = await getSmsEvent(input.businessId, event.id);
  if (!current) {
    await releaseSmsEventClaim({ businessId: input.businessId, eventId: event.id });
    return { ok: false, reason: "notFound" };
  }
  if (current.transaction_id) {
    await releaseSmsEventClaim({ businessId: input.businessId, eventId: event.id });
    const tx = await one<{ ref: string }>(
      `SELECT ref FROM transactions WHERE id = ? AND business_id = ?`,
      [current.transaction_id, input.businessId],
    );
    return tx
      ? { ok: true, transactionRef: tx.ref, warnings: ["already_recorded"] }
      : { ok: false, reason: "notFound" };
  }

  // A message dismissed while the claim was being taken must not post.
  if (!["needs_review", "proposed", "detected"].includes(current.status)) {
    await releaseSmsEventClaim({ businessId: input.businessId, eventId: current.id });
    return { ok: false, reason: "alreadyHandled" };
  }

  const duplicate = await findEquivalentForConfirm({
    businessId: input.businessId,
    eventId: current.id,
    direction: current.direction as "credit" | "debit",
    amountMinor: Number(current.amount_minor),
    businessDate: current.business_date as string,
    reference: current.upi_reference || current.bank_reference || null,
  });
  if (duplicate) {
    const adopted = await adoptSmsEventTransaction({
      businessId: input.businessId,
      actor: input.actor,
      eventId: current.id,
      transactionId: duplicate.transactionId,
      basis: duplicate.basis,
      statementLineId: duplicate.statementLineId,
    });
    await releaseSmsEventClaim({ businessId: input.businessId, eventId: current.id });
    if (!adopted) return { ok: false, reason: "inProgress" };
    return {
      ok: true,
      transactionRef: duplicate.transactionRef,
      warnings: ["reused_existing"],
    };
  }

  const description =
    (event.counterparty_name ?? "").trim().slice(0, 180) ||
    `${event.direction === "credit" ? "UPI receipt" : "UPI payment"}${event.upi_reference ? ` ${event.upi_reference}` : ""}`;
  const method = event.counterparty_vpa || /\bupi\b/i.test(event.narration ?? "") ? "upi" : "bank_transfer";

  const created = await createTransaction(
    {
      type: event.direction === "credit" ? "money_in" : "money_out",
      amount: minorToInput(event.amount_minor),
      date: event.business_date,
      time: toBusinessTime(event.occurred_at ?? event.received_at, timeZone) || "12:00",
      description,
      notes: `Detected from a bank SMS (${event.sender}). Bank-notification evidence, not a statement.`,
      partyId: party.id,
      categoryId: "",
      accountId: account.id,
      counterAccountId: "",
      method,
      referenceNo: event.upi_reference || event.bank_reference || "",
      dueDate: "",
      verificationStatus: "needs_review",
      verificationSource: "bank_sms",
      evidenceRef: event.id,
    },
    { businessId: input.businessId, actor: input.actor, timeZone },
  );
  if (!created.ok) {
    await releaseSmsEventClaim({ businessId: input.businessId, eventId: event.id });
    return { ok: false, reason: "generic" };
  }

  const at = nowIso();
  await run(
    `INSERT INTO verification_evidence
       (id, business_id, transaction_id, evidence_type, authority, reference, statement_id,
        statement_line_ref, amount_minor, captured_at, captured_by, note)
     VALUES (?, ?, ?, 'bank_sms', 'documentary', ?, NULL, NULL, ?, ?, ?, ?)`,
    [
      newId(),
      input.businessId,
      created.id,
      event.id,
      event.amount_minor,
      at,
      input.actor,
      `Bank SMS from ${event.sender} at ${event.received_at}. Notification only; not reconciled.`,
    ],
  );
  await run(
    `UPDATE sms_events SET status = 'recorded', transaction_id = ?, recorded_at = ?, updated_at = ?
     WHERE id = ? AND business_id = ? AND status IN ('needs_review','proposed','detected')`,
    [created.id, at, at, event.id, input.businessId],
  );
  // The entry is linked, so the claim has done its job. Releasing it here, not
  // at the end, keeps allocations from holding the message longer than the
  // posting itself.
  await releaseSmsEventClaim({ businessId: input.businessId, eventId: event.id });

  await insertVerificationEvent(
    input.businessId,
    created.id,
    "unverified",
    "needs_review",
    "bank_sms",
    "Recorded from a bank notification; awaiting a statement for confirmation.",
    input.actor,
  );
  await insertAudit(
    input.businessId,
    "sms_event",
    event.id,
    "sms_payment_recorded",
    input.actor,
    `Recorded ${created.ref} from a bank SMS`,
    {
      transactionId: created.id,
      transactionRef: created.ref,
      amountMinor: event.amount_minor,
      direction: event.direction,
      partyId: party.id,
      accountId: account.id,
      confidence: event.confidence,
      parserVersion: event.parser_version,
    },
  );

  const warnings: string[] = [];
  if (invoice) {
    const remaining = invoice.amount_minor - invoice.allocated;
    const allocated = await allocatePayment({
      businessId: input.businessId,
      paymentTransactionId: created.id,
      invoiceTransactionId: invoice.id,
      amountMinor: Math.min(event.amount_minor, remaining),
      actor: input.actor,
      note: "Payment detected from a bank SMS",
    });
    if (!allocated.ok) warnings.push(`allocation_${allocated.reason}`);
  }

  return { ok: true, transactionRef: created.ref, warnings };
}

export async function dismissSmsEvent(input: {
  businessId: string;
  actor: string;
  eventId: string;
  personal?: boolean;
}): Promise<boolean> {
  const event = await getSmsEvent(input.businessId, input.eventId);
  if (!event) return false;
  if (event.status === "recorded" || event.status === "reconciled") return false;
  await run(
    `UPDATE sms_events SET status = ?, business_classification = ?, review_reason = ?, updated_at = ?
     WHERE id = ? AND business_id = ?`,
    [
      input.personal ? "personal" : "dismissed",
      input.personal ? "personal" : event.business_classification,
      input.personal ? "marked_personal" : "dismissed_by_user",
      nowIso(),
      input.eventId,
      input.businessId,
    ],
  );
  await insertAudit(
    input.businessId,
    "sms_event",
    input.eventId,
    input.personal ? "sms_marked_personal" : "sms_dismissed",
    input.actor,
    input.personal ? "Marked a bank SMS as personal; it was not posted" : "Dismissed a bank SMS without posting",
    { amountMinor: event.amount_minor, direction: event.direction },
  );
  return true;
}

/** Re-queues a recorded event for review without touching its ledger entry. */
export async function flagSmsEventForReview(input: {
  businessId: string;
  actor: string;
  eventId: string;
  reason: string;
}): Promise<boolean> {
  const event = await getSmsEvent(input.businessId, input.eventId);
  if (!event) return false;
  await run(`UPDATE sms_events SET status = 'needs_review', review_reason = ?, updated_at = ? WHERE id = ? AND business_id = ?`, [
    input.reason.slice(0, 80),
    nowIso(),
    input.eventId,
    input.businessId,
  ]);
  await insertAudit(
    input.businessId,
    "sms_event",
    input.eventId,
    "sms_flagged_for_review",
    input.actor,
    "Flagged an SMS-detected payment for review",
    { reason: input.reason.slice(0, 80), transactionId: event.transaction_id },
  );
  return true;
}
