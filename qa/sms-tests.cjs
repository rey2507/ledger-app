#!/usr/bin/env node
/**
 * Bank-SMS intelligence — regression harness.
 *
 * Every message below is synthetic. The banks named are real institutions, but
 * the account numbers, names, UPI IDs, amounts and references are invented. No
 * network call is made, no real payment is claimed, and no message came from a
 * phone.
 *
 * Covered:
 *   - deterministic parsing across Indian bank formats, English/Hindi/Hinglish
 *   - OTP and promotional exclusion (and that their text is not retained)
 *   - amount vs available balance, UTR/VPA/account extraction, dates and times
 *   - confidence bands and the "never assume income/expense" rule
 *   - matching, duplicate detection and the review queue
 *   - confirming through the real ledger engine, with documentary evidence only
 *   - device pairing, bearer auth, pause, revocation and tenant isolation
 *   - idempotent uploads and offline retry
 *   - AI hallucination guards and the consent gate
 *   - statement reconciliation reusing an SMS-detected payment (no duplicate)
 *   - balanced journals after all of the above
 *
 * Usage: node qa/sms-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-sms-"));
process.env.KHATA_DB = "sqlite";
process.env.KHATA_DB_PATH = path.join(workDir, "ledger.db");
process.env.KHATA_DATA_DIR = workDir;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");
process.env.KHATA_BACKUP_DIR = path.join(workDir, "backups");
process.env.NEXT_TELEMETRY_DISABLED = "1";
delete process.env.KHATA_SMS_AI_ENABLED;
delete process.env.OPENAI_API_KEY;
delete process.env.KHATA_SMS_AI_ENDPOINT;

const { ROOT } = require("./lib/ts-hook.cjs");
const { all, one, run, scalar } = require("../src/lib/db/index.ts");
const { seedBusiness, seedInvoice } = require("./lib/sms-seed.cjs");
const parse = require("../src/lib/sms/parse.ts");
const sms = require("../src/lib/sms/service.ts");
const devices = require("../src/lib/sms/devices.ts");
const ai = require("../src/lib/sms/ai.ts");
const budget = require("../src/lib/sms/ai-budget.ts");
const upi = require("../src/lib/upi/service.ts");
const { createTransaction } = require("../src/lib/ledger.ts");
const { hasAuthoritativeEvidence } = require("../src/lib/verification.ts");

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail && !condition ? ` — ${detail}` : ""}`);
}
function section(name) {
  console.log(`\n— ${name}`);
}
async function throws(fn) {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}
async function count(sql, params = []) {
  return Number((await scalar(sql, params)) ?? 0);
}

const TODAY = "2026-12-04";

const MESSAGES = {
  hdfcCredit:
    "Rs.2,500.00 credited to A/c XX1234 on 04-12-26 at 10:32 from RAVI KUMAR (customer@oktest). UTR 123456789012. Avl Bal Rs.18,400.00",
  iciciDebit:
    "INR 750.00 debited from A/c XX9876 on 04-12-26 to SUPPLIER CO. UPI Ref 987654321098.",
  sbiHindi:
    "Rs.1,200.00 आपके खाता XX4567 में जमा किया गया है। 04-12-26 09:15. UTR 555666777888.",
  axisHinglish:
    "Rs 500.00 debited from A/c XX2222 on 04/12/26. Sent to SWIGGY. UPI Ref 111222333444.",
  kotakRefund:
    "Rs 1,000.00 credited to A/c XX3333 on 04-12-26. Refund for reversed UPI txn 999888777666. Avl Bal Rs 9,000.00",
  pnbBalance:
    "Your A/c XX1111 balance is Rs 12,345.00 as on 04-12-26.",
  otp:
    "123456 is your OTP for HDFC Bank login. Do not share it with anyone.",
  otpWithAmount:
    "OTP 998877 for a transaction of Rs 500.00 at Amazon. Never share this code.",
  promotion:
    "Pre-approved loan of Rs 5,00,000 for you. Apply now. T&C apply.",
  unknownSender:
    "Rs 1,000.00 credited to A/c XX4444 on 04-12-26. UTR 222333444555.",
  usd:
    "USD 50.00 debited from card ending 1234 on 04-12-26.",
  internal:
    "Rs 5,000.00 transferred from A/c XX1111 to own account A/c XX2222 on 04-12-26 at 15:40.",
  statement:
    "Rs 1,500.00 credited to A/c XX1234 on 04-12-26 at 11:00 from RAVI KUMAR (customer@oktest). UTR 777888999000. Avl Bal Rs 20,000.00",
};

(async () => {
  console.log(`Workspace: ${workDir}`);

  /* ------------------------------------------------------------------------ */
  section("Sender identity and bank formats");
  check("strips the AD- operator prefix", parse.normaliseSender("AD-HDFCBK") === "HDFCBK");
  check("strips the VM- operator prefix", parse.normaliseSender("VM-ICICIB") === "ICICIB");
  check("recognises HDFC", parse.bankForSender("AD-HDFCBK")?.code === "HDFC");
  check("recognises ICICI", parse.bankForSender("VM-ICICIB")?.code === "ICICI");
  check("recognises SBI", parse.bankForSender("AD-SBINB")?.code === "SBI");
  check("recognises Axis", parse.bankForSender("AX-AXISBK")?.code === "AXIS");
  check("recognises Kotak", parse.bankForSender("AD-KOTAKB")?.code === "KOTAK");
  check("recognises PNB", parse.bankForSender("AD-PNBSMS")?.code === "PNB");
  check("recognises Bank of Baroda", parse.bankForSender("AD-BOBSMS")?.code === "BOB");
  check("recognises Paytm Payments Bank", parse.bankForSender("AD-PAYTMB")?.code === "PAYTM");
  check("recognises PhonePe sender", parse.bankForSender("AD-PHONEPE")?.code === "PHONEPE");
  check("recognises Amazon Pay sender", parse.bankForSender("AD-AMZNPY")?.code === "AMAZONPAY");
  check("an unknown sender has no bank", parse.bankForSender("UNKNOWN") === null);

  /* ------------------------------------------------------------------------ */
  section("Deterministic transaction parsing");
  const hdfc = parse.parseSms("AD-HDFCBK", MESSAGES.hdfcCredit, "2026-12-04T05:02:00.000Z");
  check("classifies a bank credit as a transaction", hdfc.classification === "transaction");
  check("extracts the transaction amount in paise", hdfc.amountMinor === 250000, String(hdfc.amountMinor));
  check("does not confuse the balance with the amount", hdfc.balanceMinor === 1840000, String(hdfc.balanceMinor));
  check("detects the credit direction", hdfc.direction === "credit");
  check("extracts the UTR", hdfc.upiReference === "123456789012");
  check("extracts the payer VPA", hdfc.counterpartyVpa === "customer@oktest");
  check("extracts the payer name", hdfc.counterpartyName === "Ravi Kumar", hdfc.counterpartyName ?? "null");
  check("extracts the account hint", hdfc.accountHint === "1234");
  check("parses the day-first date", hdfc.businessDate === "2026-12-04", hdfc.businessDate ?? "null");
  check("parses the time", hdfc.timeKnown === true && hdfc.occurredAt?.endsWith("05:02:00.000Z"));
  check("marks it high confidence", hdfc.confidenceBand === "high" && hdfc.confidence >= 0.9, String(hdfc.confidence));
  check("records named reasons", hdfc.reasons.includes("upi_reference") && hdfc.reasons.includes("known_bank:HDFC"));

  const icici = parse.parseSms("VM-ICICIB", MESSAGES.iciciDebit, "2026-12-04T06:00:00.000Z");
  check("detects a debit", icici.direction === "debit");
  check("extracts a merchant counterparty", icici.counterpartyName === "Supplier Co", icici.counterpartyName ?? "null");
  check("extracts a UPI reference written as UPI Ref", icici.upiReference === "987654321098");
  check("recognises an ICICI account hint", icici.accountHint === "9876");

  const hindi = parse.parseSms("AD-SBINB", MESSAGES.sbiHindi, "2026-12-04T03:45:00.000Z");
  check("detects Hindi जमा as a credit", hindi.direction === "credit");
  check("reads the Hindi amount", hindi.amountMinor === 120000);
  check("detects the Hindi language", hindi.language === "hi");
  check("parses the date beside Hindi text", hindi.businessDate === "2026-12-04");

  const hinglish = parse.parseSms("AX-AXISBK", MESSAGES.axisHinglish, "2026-12-04T07:00:00.000Z");
  check("detects Hinglish 'Sent to' as a debit", hinglish.direction === "debit");
  check("extracts SWIGGY as the counterparty", hinglish.counterpartyName === "Swiggy", hinglish.counterpartyName ?? "null");
  check("parses a slash date", hinglish.businessDate === "2026-12-04");

  const refund = parse.parseSms("AD-KOTAKB", MESSAGES.kotakRefund, "2026-12-04T08:00:00.000Z");
  check("flags a refund/reversal message", refund.isReversal === true);
  check("still extracts the refund amount", refund.amountMinor === 100000);

  const named = parse.parseSms("AD-HDFCBK", "Rs 100.00 debited on 02-Apr-2026 at 14:05 from A/c XX5555.", "2026-12-04T00:00:00.000Z");
  check("parses a named month", named.businessDate === "2026-04-02", named.businessDate ?? "null");
  check("parses a 24-hour time", named.occurredAt?.endsWith("08:35:00.000Z"), named.occurredAt ?? "null");

  const monthFirst = parse.parseSms("AD-HDFCBK", "Rs 100.00 debited on 05/25/2026.", "2026-12-04T00:00:00.000Z");
  check("switches to month-first only when day-first is impossible", monthFirst.businessDate === "2026-05-25", monthFirst.businessDate ?? "null");

  const internal = parse.parseSms("AD-HDFCBK", MESSAGES.internal, "2026-12-04T10:10:00.000Z", {
    businessName: "Kaveri Electricals",
  });
  check("flags a transfer to the business's own account", internal.isInternalTransfer === true);
  check("recognises the debit side of an internal transfer", internal.direction === "debit");

  const usd = parse.parseSms("AD-HDFCBK", MESSAGES.usd, "2026-12-04T00:00:00.000Z");
  check("parses a foreign-currency amount", usd.amountMinor === 5000);
  check("marks a foreign currency as unsupported", usd.currency === "OTHER");

  /* ------------------------------------------------------------------------ */
  section("OTP, promotional and non-transaction exclusion");
  const otp = parse.parseSms("AD-HDFCBK", MESSAGES.otp, "2026-12-04T00:00:00.000Z");
  check("classifies an OTP", otp.classification === "otp");
  check("never gives an OTP a payment amount", otp.amountMinor === null);
  const otpAmount = parse.parseSms("AD-HDFCBK", MESSAGES.otpWithAmount, "2026-12-04T00:00:00.000Z");
  check("an OTP with a Rs amount is still an OTP", otpAmount.classification === "otp" && otpAmount.amountMinor === null);
  const promo = parse.parseSms("AD-HDFCBK", MESSAGES.promotion, "2026-12-04T00:00:00.000Z");
  check("classifies a loan promotion", promo.classification === "promotional");
  const balanceOnly = parse.parseSms("AD-PNBSMS", MESSAGES.pnbBalance, "2026-12-04T00:00:00.000Z");
  check("a balance-only message is not a transaction", balanceOnly.classification === "not_transaction");
  check("still reads a balance-only balance separately", balanceOnly.balanceMinor === 1234500);
  check("an unknown sender is flagged", parse.parseSms("UNKNOWN", MESSAGES.unknownSender, "2026-12-04T00:00:00.000Z").classification === "unknown_sender");
  check("an empty message is not a transaction", parse.parseSms("AD-HDFCBK", "   ", "2026-12-04T00:00:00.000Z").classification === "not_transaction");

  /* ------------------------------------------------------------------------ */
  section("Fixtures");
  const a = await seedBusiness("Kaveri Electricals", "A");
  const b = await seedBusiness("Beta Studio", "B");
  const invoice = await seedInvoice(a);
  check("seeded a credit sale", invoice.ok === true);
  const pairing = await devices.createPairingCode({ businessId: a.businessId, userId: a.userId, label: "Counter phone" });
  check("creates a pairing code", pairing.ok === true);
  const registered = pairing.ok
    ? await devices.registerDevice({ code: pairing.code, label: "Counter phone", appVersion: "0.1.0" })
    : { ok: false };
  check("registers the device with the right code", registered.ok === true);
  const wrongCode = await devices.registerDevice({ code: "AAAA-AAAA" });
  check("refuses a wrong pairing code", wrongCode.ok === false);
  const reused = pairing.ok ? await devices.registerDevice({ code: pairing.code }) : { ok: false };
  check("a pairing code works only once", reused.ok === false);
  const token = registered.ok ? registered.token : "";
  const authRequest = () =>
    new Request("http://localhost/api/sms/events", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
  const auth = await devices.authenticateDevice(authRequest());
  check("accepts the device token", auth.ok === true && auth.value.businessId === a.businessId);
  const tampered = await devices.authenticateDevice(
    new Request("http://localhost/api/sms/events", {
      headers: { authorization: `Bearer ${token.slice(0, -2)}xx` },
    }),
  );
  check("refuses a tampered token", tampered.ok === false);

  /* ------------------------------------------------------------------------ */
  section("Ingest, confidence and proposals");
  const before = await count(`SELECT COUNT(*) FROM transactions WHERE business_id = ?`, [a.businessId]);
  const events = [
    { messageId: "m1", sender: "AD-HDFCBK", receivedAt: "2026-12-04T05:02:00.000Z", body: MESSAGES.hdfcCredit },
    { messageId: "m2", sender: "VM-ICICIB", receivedAt: "2026-12-04T06:00:00.000Z", body: MESSAGES.iciciDebit },
    { messageId: "m3", sender: "AD-SBINB", receivedAt: "2026-12-04T03:45:00.000Z", body: MESSAGES.sbiHindi },
    { messageId: "m4", sender: "AX-AXISBK", receivedAt: "2026-12-04T07:00:00.000Z", body: MESSAGES.axisHinglish },
    { messageId: "m5", sender: "AD-KOTAKB", receivedAt: "2026-12-04T08:00:00.000Z", body: MESSAGES.kotakRefund },
    { messageId: "m6", sender: "AD-PNBSMS", receivedAt: "2026-12-04T09:00:00.000Z", body: MESSAGES.pnbBalance },
    { messageId: "m7", sender: "AD-HDFCBK", receivedAt: "2026-12-04T09:05:00.000Z", body: MESSAGES.otp },
    { messageId: "m8", sender: "AD-HDFCBK", receivedAt: "2026-12-04T09:10:00.000Z", body: MESSAGES.promotion },
    { messageId: "m9", sender: "UNKNOWN", receivedAt: "2026-12-04T09:20:00.000Z", body: MESSAGES.unknownSender },
    { messageId: "m10", sender: "AD-HDFCBK", receivedAt: "2026-12-04T09:30:00.000Z", body: MESSAGES.internal },
    { messageId: "m11", sender: "AD-HDFCBK", receivedAt: "2026-12-04T09:40:00.000Z", body: MESSAGES.usd },
  ];
  const batch = await sms.ingestSmsBatch({
    businessId: a.businessId,
    deviceId: registered.ok ? registered.deviceId : null,
    source: "android",
    batchKey: "batch-1",
    actor: a.userId,
    events,
    businessName: a.name,
  });
  check("accepts the batch", batch.ok === true && batch.accepted === events.length, batch.ok ? String(batch.accepted) : batch.reason);
  check("nothing was posted automatically", (await count(`SELECT COUNT(*) FROM transactions WHERE business_id = ?`, [a.businessId])) === before);
  check("OTP text is not retained", (await one(`SELECT body FROM sms_events WHERE provider_message_id = 'm7'`))?.body === "[excluded:otp]");
  check("promotion text is not retained", (await one(`SELECT body FROM sms_events WHERE provider_message_id = 'm8'`))?.body === "[excluded:promotional]");
  check("the OTP row has no amount", (await one(`SELECT amount_minor FROM sms_events WHERE provider_message_id = 'm7'`))?.amount_minor === null);

  const hdfcEvent = await one(`SELECT * FROM sms_events WHERE provider_message_id = 'm1'`);
  check("HDFC message becomes a proposal", hdfcEvent.status === "proposed", hdfcEvent.status);
  check("proposal is matched to the customer", hdfcEvent.suggested_party_id === a.customerId);
  check("proposal is linked to the open bill", hdfcEvent.suggested_invoice_id === invoice.id);
  check("balance is stored apart from the amount", hdfcEvent.balance_minor === 1840000 && hdfcEvent.amount_minor === 250000);
  check("the parser version is recorded", hdfcEvent.parser_version === parse.SMS_PARSER_VERSION);

  const iciciEvent = await one(`SELECT * FROM sms_events WHERE provider_message_id = 'm2'`);
  check("ICICI debit is matched to the supplier", iciciEvent.suggested_party_id === a.supplierId, iciciEvent.match_reason);
  check("ICICI debit is a proposal", iciciEvent.status === "proposed");

  const unknownEvent = await one(`SELECT * FROM sms_events WHERE provider_message_id = 'm9'`);
  check("an unknown sender waits for review", unknownEvent.status === "needs_review" && unknownEvent.review_reason === "unknown_sender");
  check("an unknown sender is never assumed to be business income", unknownEvent.suggested_transaction_type === null);
  check("an unknown sender is never classified personal either", unknownEvent.business_classification === "unknown");
  check("a low-confidence message never auto-posts", unknownEvent.transaction_id === null);

  const refundEvent = await one(`SELECT * FROM sms_events WHERE provider_message_id = 'm5'`);
  check("a refund is flagged for review", refundEvent.status === "needs_review" && refundEvent.review_reason === "reversal_or_refund");
  const internalEvent = await one(`SELECT * FROM sms_events WHERE provider_message_id = 'm10'`);
  check("an internal transfer asks for review", internalEvent.review_reason === "internal_transfer");
  const usdEvent = await one(`SELECT * FROM sms_events WHERE provider_message_id = 'm11'`);
  check("a foreign-currency message is not posted", usdEvent.review_reason === "unsupported_currency");
  const balanceEvent = await one(`SELECT * FROM sms_events WHERE provider_message_id = 'm6'`);
  check("a balance-only message is dismissed", balanceEvent.status === "dismissed");

  /* ------------------------------------------------------------------------ */
  section("Idempotency and offline retry");
  const eventCount = await count(`SELECT COUNT(*) FROM sms_events WHERE business_id = ?`, [a.businessId]);
  const replay = await sms.ingestSmsBatch({
    businessId: a.businessId,
    deviceId: registered.ok ? registered.deviceId : null,
    source: "android",
    batchKey: "batch-1",
    actor: a.userId,
    events,
    businessName: a.name,
  });
  check("replaying the same batch returns the stored receipt", replay.ok === true && replay.accepted === events.length);
  check("replaying the same batch writes no new events", (await count(`SELECT COUNT(*) FROM sms_events WHERE business_id = ?`, [a.businessId])) === eventCount);

  const reupload = await sms.ingestSmsBatch({
    businessId: a.businessId,
    deviceId: registered.ok ? registered.deviceId : null,
    source: "android",
    batchKey: "batch-2",
    actor: a.userId,
    events,
    businessName: a.name,
  });
  check("a new batch with the same messages is detected as duplicate", reupload.ok === true && reupload.duplicates === events.length);
  check("duplicate uploads add no rows", (await count(`SELECT COUNT(*) FROM sms_events WHERE business_id = ?`, [a.businessId])) === eventCount);

  const tokens = await count(`SELECT COUNT(*) FROM sms_sync_runs WHERE device_id = ?`, [registered.ok ? registered.deviceId : "x"]);
  check("a batch receipt is stored for the device", tokens >= 2);

  /* ------------------------------------------------------------------------ */
  section("Confirming through the ledger engine");
  const confirm = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: hdfcEvent.id,
    partyId: a.customerId,
    accountId: a.accountId,
    invoiceId: invoice.id,
  });
  check("confirming posts a payment", confirm.ok === true, confirm.ok ? "" : confirm.reason);
  const postedRef = confirm.ok ? confirm.transactionRef : "";
  const posted = await one(`SELECT * FROM transactions WHERE ref = ? AND business_id = ?`, [postedRef, a.businessId]);
  check("the posted entry is money in", posted?.type === "money_in");
  check("the SMS amount is the entry amount", posted?.amount_minor === 250000);
  check("the entry is recorded as unverified, not matched", posted?.verification_status === "needs_review");
  check("SMS evidence is documentary, never authoritative", posted?.verification_authority === "documentary");
  check("the evidence source is the bank SMS", posted?.verification_source === "bank_sms");
  check("the event is linked to the entry", (await one(`SELECT status FROM sms_events WHERE id = ?`, [hdfcEvent.id]))?.status === "recorded");
  const allocation = await one(
    `SELECT amount_minor FROM payment_allocations WHERE payment_transaction_id = ? AND reversed_at IS NULL`,
    [posted?.id],
  );
  check("the bill was partially settled through allocatePayment", allocation?.amount_minor === 250000);
  const evidenceRow = await one(
    `SELECT authority, evidence_type FROM verification_evidence WHERE transaction_id = ? AND evidence_type = 'bank_sms'`,
    [posted?.id],
  );
  check("a bank_sms evidence row is stored", evidenceRow?.authority === "documentary");
  check("no authoritative evidence exists yet", (await hasAuthoritativeEvidence(a.businessId, posted?.id)) === false);
  check(
    "the confirmation is audited",
    (await count(`SELECT COUNT(*) FROM audit_events WHERE business_id = ? AND action = 'sms_payment_recorded'`, [a.businessId])) >= 1,
  );

  const again = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: hdfcEvent.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  check("confirming twice returns the same entry", again.ok === true && again.transactionRef === postedRef);
  check(
    "confirming twice does not double-post",
    (await count(`SELECT COUNT(*) FROM transactions WHERE business_id = ? AND amount_minor = 250000 AND type = 'money_in'`, [a.businessId])) === 1,
  );

  const wrongParty = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: iciciEvent.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  check("a customer cannot settle a supplier payment", wrongParty.ok === false && wrongParty.reason === "partyKindMismatch");

  const dismiss = await sms.dismissSmsEvent({ businessId: a.businessId, actor: a.userId, eventId: refundEvent.id });
  check("a refund can be dismissed without posting", dismiss === true);
  check("dismissal posts nothing", (await one(`SELECT transaction_id FROM sms_events WHERE id = ?`, [refundEvent.id]))?.transaction_id === null);
  const personal = await sms.dismissSmsEvent({ businessId: a.businessId, actor: a.userId, eventId: usdEvent.id, personal: true });
  check("a message can be marked personal", personal === true);
  check("personal messages are not posted", (await one(`SELECT status FROM sms_events WHERE id = ?`, [usdEvent.id]))?.status === "personal");

  /* ------------------------------------------------------------------------ */
  section("Duplicate detection against the ledger");
  const duplicateBody = MESSAGES.hdfcCredit;
  const duplicateIngest = await sms.ingestSmsBatch({
    businessId: a.businessId,
    deviceId: null,
    source: "manual",
    batchKey: "dup-1",
    actor: a.userId,
    events: [{ sender: "AD-HDFCBK", receivedAt: "2026-12-04T12:00:00.000Z", body: duplicateBody }],
    businessName: a.name,
  });
  check("the same message at a new time is ingested", duplicateIngest.ok === true && duplicateIngest.accepted === 1);
  const duplicateEvent = await one(
    `SELECT status, duplicate_of_transaction_id FROM sms_events WHERE business_id = ? AND provider_message_id IS NULL ORDER BY created_at DESC LIMIT 1`,
    [a.businessId],
  );
  check("it is marked as already in the ledger", duplicateEvent?.status === "duplicate");
  check("it points at the existing entry", duplicateEvent?.duplicate_of_transaction_id === posted?.id);

  /* ------------------------------------------------------------------------ */
  section("AI guard rails");
  check("AI is off without an explicit server switch", ai.aiConfigured({}) === false);
  const noConsent = await ai.interpretAmbiguity({
    parsed: hindi,
    businessName: a.name,
    consent: false,
  });
  check("no AI call without consent", noConsent === null);
  const disabled = await ai.interpretAmbiguity(
    { parsed: hindi, businessName: a.name, consent: true },
    { env: {}, fetchImpl: async () => new Response("{}") },
  );
  check("no AI call without configuration", disabled === null);
  const hallucination = ai.sanitiseAiSuggestion(
    { businessClassification: "personal", counterpartyName: "Invented Merchant", note: "looks personal" },
    hindi,
  );
  check("drops a counterparty the message does not contain", hallucination?.counterpartyName === null);
  check("keeps an allowlisted classification", hallucination?.businessClassification === "personal");
  const validName = ai.sanitiseAiSuggestion({ counterpartyName: "Ravi Kumar", note: "" }, hdfc);
  check("keeps a counterparty that appears in the message", validName?.counterpartyName === "Ravi Kumar");
  check("rejects a non-object AI response", ai.sanitiseAiSuggestion("no", hdfc) === null);
  const injected = ai.sanitiseAiSuggestion(
    { businessClassification: "business", direction: "debit", amountMinor: 999, upiReference: "forged" },
    hdfc,
  );
  check(
    "AI cannot inject an amount, direction or reference",
    injected !== null && !("amountMinor" in injected) && !("direction" in injected) && !("upiReference" in injected),
  );
  const providerDown = await ai.interpretAmbiguity(
    { parsed: hindi, businessName: a.name, consent: true },
    {
      env: {
        KHATA_SMS_AI_ENABLED: "1",
        OPENAI_API_KEY: "test-key",
        KHATA_SMS_AI_ENDPOINT: "https://example.invalid/ai",
      },
      fetchImpl: async () => {
        throw new Error("provider down");
      },
    },
  );
  check("a provider failure falls back silently", providerDown === null);
  const stub = await ai.interpretAmbiguity(
    { parsed: hindi, businessName: a.name, consent: true },
    {
      env: {
        KHATA_SMS_AI_ENABLED: "1",
        OPENAI_API_KEY: "test-key",
        KHATA_SMS_AI_ENDPOINT: "https://example.invalid/ai",
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    businessClassification: "business",
                    counterpartyName: "Not In The Message",
                    note: "supplier payment",
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        ),
    },
  );
  check("parses a JSON AI response", stub?.businessClassification === "business");
  check("the AI cannot add a hallucinated name", stub?.counterpartyName === null);
  check("AI was never used for an ingest without consent", (await count(`SELECT COUNT(*) FROM sms_events WHERE business_id = ? AND ai_used = 1`, [a.businessId])) === 0);
  check("the AI request minimises account numbers", !ai.minimiseNarration(hdfc).includes("1234"));

  /* ------------------------------------------------------------------------ */
  section("AI usage limits, payload minimisation and tenant isolation");
  check(
    "the default Freebuff endpoint is usable without an endpoint variable",
    ai.aiConfigured({ KHATA_SMS_AI_ENABLED: "1", OPENAI_API_KEY: "test-key" }) === true,
  );
  check(
    "a plain-HTTP endpoint is refused",
    ai.aiConfigured({
      KHATA_SMS_AI_ENABLED: "1",
      OPENAI_API_KEY: "test-key",
      KHATA_SMS_AI_ENDPOINT: "http://example.invalid/ai",
    }) === false,
  );
  let sentBody = "";
  await ai.interpretAmbiguity(
    { parsed: hindi, businessName: a.name, consent: true },
    {
      env: {
        KHATA_SMS_AI_ENABLED: "1",
        OPENAI_API_KEY: "test-key",
        KHATA_SMS_AI_ENDPOINT: "https://example.invalid/ai",
      },
      fetchImpl: async (_url, init) => {
        sentBody = String(init.body ?? "");
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify({ businessClassification: "unknown" }) } }] }),
          { status: 200 },
        );
      },
    },
  );
  check("the AI payload omits the amount", sentBody.length > 0 && !sentBody.includes("amountMinor"));
  check("the AI payload omits the UPI reference", !sentBody.includes("upiReference"));
  check("the AI payload is bounded to one short output", sentBody.includes('"max_tokens":200'));

  const budgetEnv = { KHATA_SMS_AI_DAILY_LIMIT: "2", KHATA_SMS_AI_DEVICE_DAILY_LIMIT: "1" };
  const firstCall = await budget.reserveAiCall({
    businessId: a.businessId,
    deviceId: registered.deviceId,
    day: "2099-01-01",
    env: budgetEnv,
  });
  const secondCall = await budget.reserveAiCall({
    businessId: a.businessId,
    deviceId: registered.deviceId,
    day: "2099-01-01",
    env: budgetEnv,
  });
  check("the first AI call is allowed", firstCall.ok === true);
  check(
    "a device cannot exceed its daily AI ceiling",
    secondCall.ok === false && secondCall.reason === "device_limit",
  );
  const businessOnce = { KHATA_SMS_AI_DAILY_LIMIT: "1", KHATA_SMS_AI_DEVICE_DAILY_LIMIT: "10" };
  const b1 = await budget.reserveAiCall({ businessId: a.businessId, day: "2099-01-02", env: businessOnce });
  const b2 = await budget.reserveAiCall({ businessId: a.businessId, day: "2099-01-02", env: businessOnce });
  check("the business daily ceiling is enforced", b1.ok === true && b2.ok === false && b2.reason === "business_limit");
  const usage = await budget.aiUsageToday({ businessId: a.businessId, day: "2099-01-01" });
  check("usage is counted server-side", usage.businessCalls === 1 && usage.deviceCalls === 1);
  check(
    "an AI counter cannot be attached to another business's device",
    (await throws(() =>
      run(
        `INSERT INTO sms_ai_usage (id, business_id, scope, scope_id, used_on, calls, created_at, updated_at)
         VALUES (?, ?, 'device', ?, '2099-01-03', 0, ?, ?)`,
        [crypto.randomUUID(), b.businessId, registered.deviceId, new Date().toISOString(), new Date().toISOString()],
      ),
    )) === true,
  );

  /* ------------------------------------------------------------------------ */
  section("Statement reconciliation without a duplicate");
  const statementIngest = await sms.ingestSmsBatch({
    businessId: a.businessId,
    deviceId: null,
    source: "manual",
    batchKey: "stmt-1",
    actor: a.userId,
    events: [{ sender: "AD-HDFCBK", receivedAt: "2026-12-04T05:30:00.000Z", body: MESSAGES.statement }],
    businessName: a.name,
  });
  check("the second receipt is ingested", statementIngest.ok === true && statementIngest.accepted === 1);
  const smsReceipt = await one(
    `SELECT * FROM sms_events WHERE business_id = ? AND upi_reference = '777888999000'`,
    [a.businessId],
  );
  const recorded = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: smsReceipt.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  check("the receipt is recorded from SMS", recorded.ok === true);
  const txBeforeStatement = await count(`SELECT COUNT(*) FROM transactions WHERE business_id = ?`, [a.businessId]);

  const csv = [
    "Value Date,Narration,Debit,Credit,Ref No",
    '04/12/2026,"UPI/RAVI KUMAR/customer@oktest/UTR 777888999000",,1500.00,777888999000',
  ].join("\n");
  const imported = await upi.importStatement({
    businessId: a.businessId,
    actor: a.userId,
    accountId: a.accountId,
    filename: "statement-dec.csv",
    bytes: new TextEncoder().encode(csv),
  });
  check("the statement line imports", imported.ok === true && imported.imported === 1, imported.ok ? "" : imported.reason);
  const lines = imported.ok
    ? await upi.listStatementLines(a.businessId, { status: "unmatched", limit: 5, today: TODAY })
    : [];
  const line = lines.find((row) => row.amount_minor === 150000);
  check("the statement line is available", !!line);
  const reconciled = line
    ? await upi.recordStatementLine({
        businessId: a.businessId,
        actor: a.userId,
        lineId: line.id,
        partyId: a.customerId,
      })
    : { ok: false };
  check("recording the line succeeds", reconciled.ok === true, reconciled.ok ? "" : reconciled.reason);
  check("the SMS payment is reused, not duplicated", reconciled.ok && reconciled.warnings.includes("reused_sms"));
  check(
    "no extra transaction is created by the statement",
    (await count(`SELECT COUNT(*) FROM transactions WHERE business_id = ?`, [a.businessId])) === txBeforeStatement,
  );
  const reusedTx = await one(`SELECT * FROM transactions WHERE ref = ? AND business_id = ?`, [
    recorded.ok ? recorded.transactionRef : "",
    a.businessId,
  ]);
  check("the reused entry now has authoritative evidence", reusedTx?.verification_authority === "authoritative" && reusedTx?.verification_status === "matched");
  check("the SMS event is marked reconciled", (await one(`SELECT status FROM sms_events WHERE id = ?`, [smsReceipt.id]))?.status === "reconciled");
  check("statement evidence is authoritative", reusedTx?.id ? (await hasAuthoritativeEvidence(a.businessId, reusedTx.id)) === true : false);

  /* ------------------------------------------------------------------------ */
  section("Duplicate posting at confirmation and statement linking");

  const ingestOne = (batchKey, body, receivedAt) =>
    sms.ingestSmsBatch({
      businessId: a.businessId,
      deviceId: null,
      source: "manual",
      batchKey,
      actor: a.userId,
      events: [{ sender: "AD-HDFCBK", receivedAt, body }],
      businessName: a.name,
    });
  const statementCsv = (rows) => ["Value Date,Narration,Debit,Credit,Ref No", ...rows].join("\n");
  const importCsv = (bytes, filename) =>
    upi.importStatement({
      businessId: a.businessId,
      actor: a.userId,
      accountId: a.accountId,
      filename,
      bytes: new TextEncoder().encode(bytes),
    });
  const lineFor = async (reference) => {
    const rows = await upi.listStatementLines(a.businessId, {
      status: "unmatched",
      limit: 100,
      today: TODAY,
    });
    return rows.find((row) => row.upi_reference === reference || row.bank_reference === reference) ?? null;
  };
  const transactionCount = () =>
    count(`SELECT COUNT(*) FROM transactions WHERE business_id = ?`, [a.businessId]);
  const eventOf = (reference) =>
    one(
      `SELECT * FROM sms_events WHERE business_id = ? AND (upi_reference = ? OR bank_reference = ?)
       ORDER BY created_at DESC LIMIT 1`,
      [a.businessId, reference, reference],
    );

  // A. The statement posted first. The message arrives afterwards and must open
  // that entry, not add a second one.
  const statementFirst = statementCsv([
    '05/12/2026,"UPI/RAVI KUMAR/customer@oktest/UTR 640001112222",,1820.00,640001112222',
  ]);
  const importedA = await importCsv(statementFirst, "statement-a.csv");
  check("A: the statement line imports", importedA.ok === true && importedA.imported === 1, importedA.ok ? "" : importedA.reason);
  const lineA = await lineFor("640001112222");
  check("A: the line is available for review", !!lineA);
  const recordA = lineA
    ? await upi.recordStatementLine({
        businessId: a.businessId,
        actor: a.userId,
        lineId: lineA.id,
        partyId: a.customerId,
      })
    : { ok: false };
  check("A: the statement posts the payment", recordA.ok === true, recordA.ok ? "" : recordA.reason);
  const afterStatementA = await transactionCount();

  await ingestOne(
    "dup-a",
    "Rs.1,820.00 credited to A/c XX1234 on 05-12-26 at 11:20 from RAVI KUMAR (customer@oktest). UTR 640001112222. Avl Bal Rs 21,820.00",
    "2026-12-05T06:00:00.000Z",
  );
  const eventA = await eventOf("640001112222");
  const confirmA = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: eventA.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  check(
    "A: confirming an SMS for an entry the statement already posted opens that entry",
    confirmA.ok === true && recordA.ok && confirmA.transactionRef === recordA.transactionRef,
    confirmA.ok ? confirmA.transactionRef : confirmA.reason,
  );
  check("A: no second entry is posted", (await transactionCount()) === afterStatementA);
  check(
    "A: exactly one entry carries that reference",
    (await count(`SELECT COUNT(*) FROM transactions WHERE business_id = ? AND reference_no = ?`, [
      a.businessId,
      "640001112222",
    ])) === 1,
  );

  // B. The message is still waiting when the statement arrives. The statement
  // posts the payment and the message is linked to that entry.
  await ingestOne(
    "dup-b",
    "Rs.2,460.00 credited to A/c XX1234 on 06-12-26 at 10:15 from RAVI KUMAR (customer@oktest). UTR 640002223333. Avl Bal Rs 24,280.00",
    "2026-12-06T05:00:00.000Z",
  );
  const eventB = await eventOf("640002223333");
  check("B: the message is waiting for review", eventB.status === "proposed" || eventB.status === "needs_review");
  check("B: the message has no entry yet", eventB.transaction_id === null);
  const beforeB = await transactionCount();
  const statementB = statementCsv([
    '06/12/2026,"UPI/RAVI KUMAR/customer@oktest/UTR 640002223333",,2460.00,640002223333',
  ]);
  const importedB = await importCsv(statementB, "statement-b.csv");
  check("B: the statement line imports", importedB.ok === true && importedB.imported === 1, importedB.ok ? "" : importedB.reason);
  const lineB = await lineFor("640002223333");
  const recordB = lineB
    ? await upi.recordStatementLine({
        businessId: a.businessId,
        actor: a.userId,
        lineId: lineB.id,
        partyId: a.customerId,
      })
    : { ok: false };
  check("B: recording the line succeeds", recordB.ok === true, recordB.ok ? "" : recordB.reason);
  check("B: exactly one entry is posted", (await transactionCount()) === beforeB + 1);
  const eventBAfter = await eventOf("640002223333");
  check("B: the waiting message is linked to that entry", eventBAfter.transaction_id === (recordB.ok ? recordB.transactionId : "x"));
  check("B: the linked message is reconciled", eventBAfter.status === "reconciled");
  const confirmB = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: eventB.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  check(
    "B: confirming afterwards returns the same entry",
    confirmB.ok === true && recordB.ok && confirmB.transactionRef === recordB.transactionRef,
    confirmB.ok ? confirmB.transactionRef : confirmB.reason,
  );
  check("B: confirming afterwards posts nothing", (await transactionCount()) === beforeB + 1);

  // C. The ledger changes after the message arrives but before it is confirmed.
  // This is the check that used to run only at ingest.
  await ingestOne(
    "dup-c",
    "Rs.1,980.00 credited to A/c XX1234 on 09-12-26 at 12:05 from RAVI KUMAR (customer@oktest). UTR 810001112222. Avl Bal Rs 26,260.00",
    "2026-12-09T06:30:00.000Z",
  );
  const eventC = await eventOf("810001112222");
  const handEntry = await createTransaction(
    {
      type: "money_in",
      amount: "1980.00",
      date: "2026-12-09",
      time: "12:30",
      description: "Receipt entered by hand",
      notes: "Entered before the message was confirmed",
      partyId: a.customerId,
      categoryId: "",
      accountId: a.accountId,
      counterAccountId: "",
      method: "upi",
      referenceNo: "810001112222",
      dueDate: "",
      verificationStatus: "unverified",
      verificationSource: "manual_entry",
      evidenceRef: "",
    },
    { businessId: a.businessId, actor: a.userId, timeZone: "Asia/Kolkata" },
  );
  check("C: a matching entry is added by hand after the message arrived", handEntry.ok === true);
  const beforeC = await transactionCount();
  const confirmC = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: eventC.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  check(
    "C: confirmation re-checks the ledger and reuses the existing entry",
    confirmC.ok === true && handEntry.ok && confirmC.transactionRef === handEntry.ref,
    confirmC.ok ? confirmC.transactionRef : confirmC.reason,
  );
  check("C: no duplicate is posted at confirmation", (await transactionCount()) === beforeC);
  check(
    "C: the reuse is audited",
    (await count(
      `SELECT COUNT(*) FROM audit_events WHERE business_id = ? AND action = 'sms_confirmation_reused_existing'`,
      [a.businessId],
    )) >= 1,
  );

  // D. Confirming the same message again must be a no-op.
  const repeatC = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: eventC.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  check(
    "D: a repeated confirmation returns the same entry",
    repeatC.ok === true && confirmC.ok && repeatC.transactionRef === confirmC.transactionRef,
  );
  check("D: a repeated confirmation posts nothing", (await transactionCount()) === beforeC);

  // E. Two confirmations at the same moment. Exactly one may post.
  await ingestOne(
    "dup-e",
    "Rs.1,340.00 credited to A/c XX1234 on 10-12-26 at 09:45 from RAVI KUMAR (customer@oktest). UTR 810002223333. Avl Bal Rs 27,600.00",
    "2026-12-10T04:00:00.000Z",
  );
  const eventE = await eventOf("810002223333");
  const beforeE = await transactionCount();
  const concurrent = await Promise.all([
    sms.confirmSmsEvent({
      businessId: a.businessId,
      actor: a.userId,
      eventId: eventE.id,
      partyId: a.customerId,
      accountId: a.accountId,
    }),
    sms.confirmSmsEvent({
      businessId: a.businessId,
      actor: a.userId,
      eventId: eventE.id,
      partyId: a.customerId,
      accountId: a.accountId,
    }),
  ]);
  check("E: at least one concurrent confirmation succeeds", concurrent.some((result) => result.ok === true));
  check(
    "E: the other attempt either returns the same entry or asks to retry",
    concurrent.every((result) => result.ok === true || result.reason === "inProgress"),
    concurrent.map((result) => (result.ok ? result.transactionRef : result.reason)).join(", "),
  );
  check("E: the two attempts create exactly one entry", (await transactionCount()) === beforeE + 1);
  const settledE = await eventOf("810002223333");
  const settledRefE = settledE.transaction_id
    ? (await one(`SELECT ref FROM transactions WHERE id = ? AND business_id = ?`, [settledE.transaction_id, a.businessId]))?.ref
    : null;
  const confirmE = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: eventE.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  check("E: a later confirmation returns the one entry", confirmE.ok === true && confirmE.transactionRef === settledRefE);
  check("E: a later confirmation posts nothing", (await transactionCount()) === beforeE + 1);
  check(
    "E: the claim is released",
    (await count(`SELECT COUNT(*) FROM sms_event_claims WHERE business_id = ?`, [a.businessId])) === 0,
  );

  // F. Two genuine payments of the same amount on the same day. Both are kept,
  // and a statement line with one reference picks that one only.
  await ingestOne(
    "dup-f1",
    "Rs.700.00 credited to A/c XX1234 on 07-12-26 at 13:00 from RAVI KUMAR (customer@oktest). UTR 730001112222",
    "2026-12-07T07:30:00.000Z",
  );
  await ingestOne(
    "dup-f2",
    "Rs.700.00 credited to A/c XX1234 on 07-12-26 at 18:00 from RAVI KUMAR (customer@oktest). UTR 730002223333",
    "2026-12-07T12:30:00.000Z",
  );
  const eventF1 = await eventOf("730001112222");
  const eventF2 = await eventOf("730002223333");
  const beforeF = await transactionCount();
  const firstF = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: eventF1.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  const secondF = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: eventF2.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  check("F: both genuine payments are posted", firstF.ok === true && secondF.ok === true);
  check("F: the ledger has two entries, not one", (await transactionCount()) === beforeF + 2);
  check(
    "F: the two entries keep their own references",
    firstF.ok && secondF.ok && firstF.transactionRef !== secondF.transactionRef,
  );
  const statementF = statementCsv([
    '07/12/2026,"UPI/RAVI KUMAR/customer@oktest/UTR 730001112222",,700.00,730001112222',
  ]);
  const importedF = await importCsv(statementF, "statement-f.csv");
  const lineF = await lineFor("730001112222");
  const recordF = importedF.ok && lineF
    ? await upi.recordStatementLine({
        businessId: a.businessId,
        actor: a.userId,
        lineId: lineF.id,
        partyId: a.customerId,
      })
    : { ok: false };
  check("F: the statement line is recorded", recordF.ok === true, recordF.ok ? "" : recordF.reason);
  check(
    "F: it confirms the payment with the same reference",
    recordF.ok === true && firstF.ok && recordF.transactionRef === firstF.transactionRef,
  );
  check("F: no third entry is created", (await transactionCount()) === beforeF + 2);
  check("F: the other payment is left alone", secondF.ok === true && (await transactionCount()) === beforeF + 2);

  // G. Similar details, different reference. The two records must stay apart.
  await ingestOne(
    "dup-g",
    "Rs.1,130.00 credited to A/c XX1234 on 08-12-26 at 15:20 from RAVI KUMAR (customer@oktest). UTR 730005556666",
    "2026-12-08T09:50:00.000Z",
  );
  const eventG = await eventOf("730005556666");
  const beforeG = await transactionCount();
  const statementG = statementCsv([
    '08/12/2026,"UPI/RAVI KUMAR/customer@oktest/UTR 730009997777",,1130.00,730009997777',
  ]);
  const importedG = await importCsv(statementG, "statement-g.csv");
  const lineG = await lineFor("730009997777");
  const recordG = importedG.ok && lineG
    ? await upi.recordStatementLine({
        businessId: a.businessId,
        actor: a.userId,
        lineId: lineG.id,
        partyId: a.customerId,
      })
    : { ok: false };
  check("G: the statement line is recorded", recordG.ok === true, recordG.ok ? "" : recordG.reason);
  const eventGAfterLine = await eventOf("730005556666");
  check(
    "G: a different reference is not linked to the statement entry",
    eventGAfterLine.transaction_id === null && eventGAfterLine.status !== "reconciled",
  );
  const confirmG = await sms.confirmSmsEvent({
    businessId: a.businessId,
    actor: a.userId,
    eventId: eventG.id,
    partyId: a.customerId,
    accountId: a.accountId,
  });
  check("G: the message still posts its own payment", confirmG.ok === true);
  check(
    "G: the ledger now has two separate payments of the same amount",
    (await transactionCount()) === beforeG + 2,
  );
  check(
    "G: the two entries have different references",
    confirmG.ok && recordG.ok && confirmG.transactionRef !== recordG.transactionRef,
  );

  // H. The same statement again.
  const linesBeforeH = await count(`SELECT COUNT(*) FROM statement_lines WHERE business_id = ?`, [a.businessId]);
  const reimportB = await importCsv(statementB, "statement-b.csv");
  check(
    "H: re-importing the same statement is refused",
    reimportB.ok === false && reimportB.reason === "fileAlreadyImported",
    reimportB.ok ? "imported" : reimportB.reason,
  );
  check(
    "H: no statement line is added twice",
    (await count(`SELECT COUNT(*) FROM statement_lines WHERE business_id = ?`, [a.businessId])) === linesBeforeH,
  );
  check(
    "H: the linked message is unchanged",
    (await eventOf("640002223333")).transaction_id === eventBAfter.transaction_id,
  );
  check(
    "H: no confirmation claim is left open",
    (await count(`SELECT COUNT(*) FROM sms_event_claims WHERE business_id = ?`, [a.businessId])) === 0,
  );

  /* ------------------------------------------------------------------------ */
  section("Device control and revoked permission");
  await devices.heartbeat({
    businessId: a.businessId,
    deviceId: registered.ok ? registered.deviceId : "",
    permissionState: "denied",
    appVersion: "0.1.1",
  });
  const denied = await one(`SELECT permission_state FROM sms_devices WHERE id = ?`, [registered.ok ? registered.deviceId : ""]);
  check("a revoked Android permission is recorded", denied?.permission_state === "denied");
  await devices.setDeviceStatus({
    businessId: a.businessId,
    actor: a.userId,
    deviceId: registered.ok ? registered.deviceId : "",
    status: "paused",
  });
  check("a device can be paused", (await one(`SELECT status FROM sms_devices WHERE id = ?`, [registered.ok ? registered.deviceId : ""]))?.status === "paused");
  const route = require("../src/app/api/sms/events/route.ts");
  const pausedResponse = await route.POST(
    new Request("http://localhost/api/sms/events", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        batchKey: "paused-batch",
        events: [{ sender: "AD-HDFCBK", receivedAt: "2026-12-04T12:00:00.000Z", body: MESSAGES.hdfcCredit }],
      }),
    }),
  );
  check("a paused device is refused by the API", pausedResponse.status === 409);
  const unauthorisedResponse = await route.POST(
    new Request("http://localhost/api/sms/events", { method: "POST", body: "{}" }),
  );
  check("the API refuses an unauthenticated upload", unauthorisedResponse.status === 401);

  const revoked = await devices.revokeDevice({
    businessId: a.businessId,
    actor: a.userId,
    deviceId: registered.ok ? registered.deviceId : "",
  });
  check("a device can be revoked", revoked === true);
  const afterRevoke = await devices.authenticateDevice(authRequest());
  check("a revoked token stops working", afterRevoke.ok === false && afterRevoke.status === 401);

  /* ------------------------------------------------------------------------ */
  section("Tenant isolation");
  const bPairing = await devices.createPairingCode({ businessId: b.businessId, userId: b.userId, label: "Beta phone" });
  const bRegistered = bPairing.ok ? await devices.registerDevice({ code: bPairing.code }) : { ok: false };
  await sms.ingestSmsBatch({
    businessId: b.businessId,
    deviceId: bRegistered.ok ? bRegistered.deviceId : null,
    source: "android",
    batchKey: "beta-1",
    actor: b.userId,
    events: [{ sender: "AD-HDFCBK", receivedAt: "2026-12-04T10:00:00.000Z", body: MESSAGES.hdfcCredit }],
    businessName: b.name,
  });
  check("each business sees only its own events", (await count(`SELECT COUNT(*) FROM sms_events WHERE business_id = ?`, [b.businessId])) === 1);
  check("the first business still sees all of its events", (await count(`SELECT COUNT(*) FROM sms_events WHERE business_id = ?`, [a.businessId])) > 1);
  const crossTenant = await throws(() =>
    run(
      `INSERT INTO sms_events
         (id, business_id, device_id, sender, received_at, body, body_hash, event_fingerprint,
          classification, parser_version, transaction_id, created_at, updated_at)
       VALUES (?, ?, NULL, 'X', ?, 'x', 'x', ?, 'transaction', 'test', ?, ?, ?)`,
      ["cross-1", b.businessId, "2026-12-04T00:00:00.000Z", "cross-fingerprint", posted.id, "2026-12-04T00:00:00.000Z", "2026-12-04T00:00:00.000Z"],
    ),
  );
  check("the database refuses a cross-tenant SMS link", crossTenant === true);
  check(
    "a device from one business cannot be repointed",
    (await one(`SELECT business_id FROM sms_devices WHERE id = ?`, [registered.ok ? registered.deviceId : ""]))?.business_id === a.businessId,
  );

  /* ------------------------------------------------------------------------ */
  section("Summary, audit and journal integrity");
  const summary = await sms.smsSummary(a.businessId);
  check("the summary counts detected messages", summary.detected >= 3);
  check("the summary counts recorded payments", summary.recorded >= 2);
  check("the summary counts reconciled payments", summary.reconciled >= 1);
  check("the summary counts review items", summary.review >= 1);
  check(
    "every ingestion is audited",
    (await count(`SELECT COUNT(*) FROM audit_events WHERE business_id = ? AND action = 'sms_batch_ingested'`, [a.businessId])) >= 3,
  );
  const totals = await one(
    `SELECT COALESCE(SUM(debit_minor),0) AS debit, COALESCE(SUM(credit_minor),0) AS credit
     FROM journal_lines WHERE business_id = ?`,
    [a.businessId],
  );
  check("journals balance to the paise", Number(totals.debit) === Number(totals.credit), `${totals.debit} vs ${totals.credit}`);
  const unbalanced = await count(
    `SELECT COUNT(*) FROM (
       SELECT transaction_id, SUM(debit_minor) AS d, SUM(credit_minor) AS c
       FROM journal_lines WHERE business_id = ? GROUP BY transaction_id
       HAVING d <> c OR d = 0
     )`,
    [a.businessId],
  );
  check("every transaction has balanced lines", unbalanced === 0);
  check(
    "the stored evidence keeps the sender and time",
    (await one(`SELECT note FROM verification_evidence WHERE evidence_type = 'bank_sms' LIMIT 1`))?.note?.includes("AD-HDFCBK") === true,
  );

  /* ------------------------------------------------------------------------ */
  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log(`\n${passed}/${results.length} checks passed${failed ? `, ${failed} FAILED` : ""}`);
  console.log(`Database left at: ${process.env.KHATA_DB_PATH}`);
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
