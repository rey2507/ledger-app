#!/usr/bin/env node
/**
 * Acquisition engine tests.
 *
 * Everything here runs against the real modules and a disposable copy of the
 * schema: the same URI parser, the same adapters, the same engine, the same
 * store. No network, no browser, no provider.
 *
 *   node qa/acquisition-engine-tests.cjs
 *
 * Synthetic businesses, names, UPI IDs and conversations only. The real ledger
 * at data/ledger.db is never opened: KHATA_DB_PATH points at a temporary file
 * before the first module is required.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "khata-acq-"));
process.env.KHATA_DB_PATH = path.join(tmp, "ledger.db");
process.env.KHATA_UPLOAD_DIR = path.join(tmp, "uploads");
process.env.KHATA_BACKUP_DIR = path.join(tmp, "backups");
process.env.NEXT_TELEMETRY_DISABLED = "1";

const { ROOT } = require("./lib/ts-hook.cjs");

const db = require(path.join(ROOT, "src/lib/db/index.ts"));
const { parseUpiUri, detectProfileConflict, findUpiUri, upiPayloadSentence } = require(
  path.join(ROOT, "src/lib/acquisition/upi-uri.ts"),
);
const { readUpi, readContact, readChat } = require(path.join(ROOT, "src/lib/acquisition/adapters.ts"));
const { acquire } = require(path.join(ROOT, "src/lib/acquisition/engine.ts"));
const store = require(path.join(ROOT, "src/lib/acquisition/store.ts"));
const { analyseChat, parseChatMessages, needsReview } = require(
  path.join(ROOT, "src/lib/acquisition/whatsapp.ts"),
);
const { normalisePhone, phoneKey } = require(path.join(ROOT, "src/lib/acquisition/phone.ts"));
const { ACQUISITION_SOURCE_TYPES } = require(path.join(ROOT, "src/lib/acquisition/types.ts"));
const { SOURCES, implementedSources, providerSources } = require(
  path.join(ROOT, "src/lib/acquisition/registry.ts"),
);
const { AI_POLICY, suggestWithModel } = require(path.join(ROOT, "src/lib/acquisition/ai.ts"));

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(detail ? `${name} — ${detail}` : name);
}
function section(title) {
  console.log(`\n── ${title}`);
}

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

async function seedBusiness(name) {
  const businessId = db.newId();
  const userId = db.newId();
  const at = db.nowIso();
  await db.run(
    `INSERT INTO business (id, name, legal_name, currency, locale, timezone, created_at, updated_at)
     VALUES (?, ?, NULL, 'INR', 'en', 'Asia/Kolkata', ?, ?)`,
    [businessId, name, at, at],
  );
  await db.run(
    `INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, NULL, 'owner', ?)`,
    [userId, `${name} owner`, at],
  );
  await db.run(
    `INSERT INTO business_members (id, business_id, user_id, role, created_at)
     VALUES (?, ?, ?, 'owner', ?)`,
    [db.newId(), businessId, userId, at],
  );
  return { businessId, userId };
}

async function seedParty({ businessId, name, phone = null, kind = "customer" }) {
  const ledgerId = db.newId();
  const partyId = db.newId();
  const at = db.nowIso();
  await db.run(
    `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    [ledgerId, businessId, `L-${partyId.slice(0, 6)}`, name, kind === "customer" ? "receivable" : "payable", at],
  );
  await db.run(
    `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, phone, is_archived, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [partyId, businessId, ledgerId, kind, name, phone, at, at],
  );
  return partyId;
}

async function linkUpi(partyId, businessId, upiId) {
  await db.run(
    `INSERT INTO party_upi_ids (id, business_id, party_id, upi_id, label, created_at, created_by)
     VALUES (?, ?, ?, ?, NULL, ?, 'test')`,
    [db.newId(), businessId, partyId, upiId, db.nowIso()],
  );
}

async function connect(businessId, actor, sourceType) {
  await store.connectSource({
    businessId,
    actor,
    sourceType,
    permission: "granted",
    scopeLabel: "test",
  });
}

const UPI_FULL =
  "upi://pay?pa=Shop@OkHDFCBank&pn=Sri%20Balaji%20Store&am=450.00&cu=INR&tn=Invoice%20112&tr=UPI998877&mc=5411";

async function main() {
  /* ------------------------------------------------------------------------ */
  section("1. UPI URIs");
  /* ------------------------------------------------------------------------ */
  const parsed = parseUpiUri(UPI_FULL);
  check("a full URI parses", parsed.ok === true, JSON.stringify(parsed).slice(0, 120));
  if (parsed.ok) {
    check("the VPA is lower-cased", parsed.payload.vpa === "shop@okhdfcbank", parsed.payload.vpa);
    check("a percent-encoded payee name decodes", parsed.payload.payeeName === "Sri Balaji Store", parsed.payload.payeeName);
    check("the amount is in paise", parsed.payload.amountMinor === 45000, String(parsed.payload.amountMinor));
    check("the note is kept", parsed.payload.note === "Invoice 112", parsed.payload.note);
    check("the reference is kept", parsed.payload.reference === "UPI998877", parsed.payload.reference);
    check("the merchant code is kept", parsed.payload.merchantCode === "5411", parsed.payload.merchantCode);
    check("the currency is INR", parsed.payload.currency === "INR", parsed.payload.currency);
    check("the raw URI is evidence", parsed.payload.raw.startsWith("upi://pay?"), parsed.payload.raw);
  }

  const noAmount = parseUpiUri("upi://pay?pa=shop@okhdfcbank&pn=Shop");
  check("a URI without an amount parses", noAmount.ok === true);
  check(
    "a missing amount is null, not zero",
    noAmount.ok && noAmount.payload.amountMinor === null,
    noAmount.ok ? String(noAmount.payload.amountMinor) : "",
  );

  check("a missing payee is refused", parseUpiUri("upi://pay?pn=Shop&am=10").ok === false);
  check(
    "a lookalike PSP is refused",
    parseUpiUri("upi://pay?pa=shop@okhdfcbank.com&pn=Shop").reason === "invalid_vpa",
    JSON.stringify(parseUpiUri("upi://pay?pa=shop@okhdfcbank.com&pn=Shop")),
  );
  check(
    "a zero amount is refused",
    parseUpiUri("upi://pay?pa=shop@okhdfcbank&am=0").reason === "invalid_amount",
  );
  check(
    "a non-numeric amount is refused",
    parseUpiUri("upi://pay?pa=shop@okhdfcbank&am=abc").reason === "invalid_amount",
  );
  check(
    "a foreign currency is refused",
    parseUpiUri("upi://pay?pa=shop@okhdfcbank&am=10&cu=USD").reason === "unsupported_currency",
  );
  check(
    "a collect request is not read as a payment URI",
    parseUpiUri("upi://collect?pa=shop@okhdfcbank").reason === "unsupported_action",
  );
  check("plain text is not a UPI URI", parseUpiUri("Suresh paid ₹500").reason === "not_upi");
  check("an empty string is refused", parseUpiUri("   ").reason === "empty");

  const wrapped = parseUpiUri(
    "intent://pay?pa=shop@okhdfcbank&pn=Shop&am=99#Intent;scheme=upi;package=com.example.app;end",
  );
  check("an Android intent wrapper is read", wrapped.ok === true && wrapped.payload.amountMinor === 9900);

  const inMessage = findUpiUri("Please pay here upi://pay?pa=shop@okhdfcbank&am=20 thanks");
  check("a URI inside a message is found", inMessage === "upi://pay?pa=shop@okhdfcbank&am=20", String(inMessage));

  check(
    "the sentence for Add carries the amount and payee",
    upiPayloadSentence({
      vpa: "shop@okhdfcbank",
      payeeName: "Sri Balaji Store",
      amountMinor: 45000,
      currency: "INR",
      note: "Invoice 112",
      reference: "UPI998877",
      merchantCode: null,
      mode: null,
      raw: UPI_FULL,
    }).includes("₹450.00"),
  );

  /* ------------------------------------------------------------------------ */
  section("2. Changed payee information");
  /* ------------------------------------------------------------------------ */
  const saved = [{ vpa: "shop@okhdfcbank", payeeName: "Sri Balaji Store" }];
  check(
    "an unseen payee is new",
    detectProfileConflict({ vpa: "other@okaxis", payeeName: "Other" }, saved) === "new",
  );
  check(
    "the same VPA and name is the same payee",
    detectProfileConflict({ vpa: "SHOP@okhdfcbank", payeeName: "Sri Balaji Store" }, saved) === "same",
  );
  check(
    "a renamed VPA is a conflict",
    detectProfileConflict({ vpa: "shop@okhdfcbank", payeeName: "Someone Else" }, saved) ===
      "payee_name_changed",
  );
  check(
    "a second VPA for the same name is a conflict",
    detectProfileConflict({ vpa: "sribalaji@okicici", payeeName: "Sri Balaji Store" }, saved) ===
      "payee_vpa_changed",
  );

  /* ------------------------------------------------------------------------ */
  section("3. Phone numbers");
  /* ------------------------------------------------------------------------ */
  check("a spaced number normalises", phoneKey("98765 43210") === "919876543210");
  check("a trunk zero is dropped", phoneKey("09876543210") === "919876543210");
  check("an international number is kept", phoneKey("+91 98765 43210") === "919876543210");
  check("a short number is refused", normalisePhone("12345").ok === false);
  check("an empty number is refused", normalisePhone("").reason === "empty");
  check("a non-Indian number with a plus is kept", normalisePhone("+971501234567").e164 === "+971501234567");

  /* ------------------------------------------------------------------------ */
  section("4. Shared conversations");
  /* ------------------------------------------------------------------------ */
  const chat = [
    "12/03/2026, 10:24 - Suresh: I will pay ₹4,500 by Friday",
    "12/03/2026, 10:26 - Meera: Received ₹1,200 in the account, UTR 123456789012",
    "12/03/2026, 10:30 - Suresh: Payment not received yet, please check",
    "12/03/2026, 10:31 - Suresh: ₹2,000 baaki hai",
    "12/03/2026, 10:32 - Suresh: <Media omitted>",
    "12/03/2026, 10:33 - Suresh: Messages and calls are end-to-end encrypted",
  ].join("\n");

  const messages = parseChatMessages(chat);
  check("each export line is one message", messages.length === 4, String(messages.length));
  check("the first message has its timestamp", messages[0].date === "2026-03-12", messages[0].date);
  check("the speaker is kept", messages[0].speaker === "Suresh", messages[0].speaker);
  check("system lines are dropped", messages.every((message) => !/end-to-end/.test(message.text)));

  const analysed = analyseChat(chat);
  const promise = analysed.findings.find((finding) => finding.message.line === 1);
  const received = analysed.findings.find((finding) => finding.message.line === 2);
  const dispute = analysed.findings.find((finding) => finding.message.line === 3);
  const due = analysed.findings.find((finding) => finding.message.line === 4);

  check("a promise is classified as a promise", Boolean(promise?.signals.includes("payment_promise")));
  check(
    "a promise is never classified as completed",
    Boolean(promise) && !promise.signals.includes("payment_completed"),
  );
  check("a promise carries the amount", promise?.amountMinor === 450000, String(promise?.amountMinor));
  check("a promise is rated below a printed document", (promise?.confidence ?? 1) <= 0.55);
  check("a claim of payment is completed", Boolean(received?.signals.includes("payment_completed")));
  check("a UTR is read", received?.reference === "123456789012", String(received?.reference));
  check("a dispute is detected", Boolean(dispute?.signals.includes("dispute")));
  check("a due amount is detected", Boolean(due?.signals.includes("amount_due")));
  check("findings need review", needsReview(promise?.signals ?? []) === true);

  const hindi = analyseChat("13/03/2026, 09:10 - Ramesh: kal ₹500 bhej dunga");
  check("Hinglish future wording is a promise", hindi.findings[0]?.signals.includes("payment_promise"));
  check(
    "Hinglish promise is not a completed payment",
    !hindi.findings[0]?.signals.includes("payment_completed"),
  );

  /* ------------------------------------------------------------------------ */
  section("5. Engine: consent, persistence and duplicates");
  /* ------------------------------------------------------------------------ */
  const alpha = await seedBusiness("Alpha Traders");
  const beta = await seedBusiness("Beta Stores");

  const reading = readUpi(UPI_FULL, "upi_qr");
  check("the UPI adapter reads a valid URI", reading.ok === true);

  const denied = await acquire({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "upi_qr",
    consent: "denied",
    reading: reading.reading,
  });
  check("a denied permission is refused", denied.ok === false && denied.reason === "permission_denied");
  check(
    "a refused reading stores nothing",
    (await db.one(`SELECT COUNT(*) AS n FROM acquisition_items WHERE business_id = ?`, [alpha.businessId])).n === 0,
  );

  await connect(alpha.businessId, alpha.userId, "upi_qr");
  const first = await acquire({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "upi_qr",
    consent: "granted",
    reading: reading.reading,
  });
  check("a permitted reading is stored", first.ok === true);
  check("the first reading is new", first.ok && first.outcome.duplicate.status === "new");
  check(
    "a payment reading is never treated as settled",
    first.ok && first.outcome.review.reasons.includes("payment_unverified"),
  );
  check(
    "a QR is marked as a request, not a payment",
    first.ok && first.outcome.review.reasons.includes("request_only"),
  );
  check(
    "an unknown payee needs review",
    first.ok && first.outcome.review.reasons.includes("payee_unknown"),
  );
  check("the review status is needs_review", first.ok && first.outcome.review.status === "needs_review");
  check(
    "confidence stays below certainty",
    first.ok && first.outcome.confidence > 0 && first.outcome.confidence <= 0.95,
  );

  const row = await db.one(`SELECT * FROM acquisition_items WHERE id = ?`, [first.outcome.itemId]);
  check("the raw URI is kept as evidence", row.evidence_ref === UPI_FULL, String(row.evidence_ref));
  check("the consent is recorded on the item", row.consent === "granted", String(row.consent));
  check("the source type is recorded", row.source_type === "upi_qr", String(row.source_type));
  check("the retrieval timestamp is recorded", typeof row.retrieved_at === "string" && row.retrieved_at.length > 10);

  const state = await store.getSourceState(alpha.businessId, "upi_qr");
  check("connecting records the permission", state?.permission === "granted");
  check("the source counts what it found", Number(state?.items_discovered) === 1, String(state?.items_discovered));
  check("the last success is recorded", Boolean(state?.last_success_at));

  const again = await acquire({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "upi_qr",
    consent: "granted",
    reading: reading.reading,
  });
  check("the same reading again is a repeat", again.ok && again.outcome.duplicate.status === "repeat");
  check("a repeat keeps the same item", again.ok && again.outcome.itemId === first.outcome.itemId);
  check(
    "a repeat does not create a second row",
    (await db.one(`SELECT COUNT(*) AS n FROM acquisition_items WHERE business_id = ?`, [alpha.businessId])).n === 1,
  );

  const changedUri = "upi://pay?pa=shop@okhdfcbank&pn=Someone%20Else&am=450.00";
  const changed = await acquire({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "upi_qr",
    consent: "granted",
    reading: readUpi(changedUri, "upi_qr").reading,
  });
  check("changed payee details are a change", changed.ok && changed.outcome.duplicate.status === "changed");
  check(
    "a change is flagged for review",
    changed.ok && changed.outcome.review.reasons.includes("changed_source"),
  );
  check(
    "the change points at the earlier item",
    changed.ok && changed.outcome.duplicate.ofId === first.outcome.itemId,
  );

  /* ------------------------------------------------------------------------ */
  section("6. Engine: matching");
  /* ------------------------------------------------------------------------ */
  const shop = await seedParty({
    businessId: alpha.businessId,
    name: "Sri Balaji Store",
    phone: "98765 43210",
  });
  await linkUpi(shop, alpha.businessId, "shop@okhdfcbank");
  const matched = await acquire({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "upi_link",
    consent: "granted",
    reading: readUpi("upi://pay?pa=shop@okhdfcbank&pn=Sri%20Balaji%20Store&am=120", "upi_link").reading,
  });
  check("a saved VPA matches its person", matched.ok && matched.outcome.match.status === "matched");
  check("the match records the party", matched.ok && matched.outcome.match.partyId === shop);
  check("the match basis is the UPI ID", matched.ok && matched.outcome.match.basis === "vpa");

  await connect(alpha.businessId, alpha.userId, "contacts");
  const contactReading = readContact({ name: "Sri Balaji Store", phone: "09876543210" });
  const contact = await acquire({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "contacts",
    consent: "granted",
    reading: contactReading.reading,
  });
  check("a contact with a saved number matches", contact.ok && contact.outcome.match.status === "matched");
  check("the match basis is the phone", contact.ok && contact.outcome.match.basis === "phone");
  check(
    "a contact is never treated as a customer automatically",
    contact.ok && contact.outcome.review.reasons.includes("contact_not_customer"),
  );
  check("an invalid contact number is refused", readContact({ name: "X", phone: "123" }).ok === false);

  await seedParty({ businessId: alpha.businessId, name: "Suresh Kumar", phone: "+91 98765 43210" });
  const ambiguous = await acquire({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "contacts",
    consent: "granted",
    reading: readContact({ name: "Suresh", phone: "9876543210" }).reading,
  });
  check("two records with one number are ambiguous", ambiguous.ok && ambiguous.outcome.match.status === "ambiguous");
  check(
    "an ambiguous match is flagged",
    ambiguous.ok && ambiguous.outcome.review.reasons.includes("payee_ambiguous"),
  );

  /* ------------------------------------------------------------------------ */
  section("7. Engine: payee conflicts and saved profiles");
  /* ------------------------------------------------------------------------ */
  await store.upsertPaymentProfile({
    businessId: alpha.businessId,
    actor: alpha.userId,
    vpa: "shop@okhdfcbank",
    payeeName: "Sri Balaji Store",
    label: null,
    partyId: shop,
    conflict: false,
  });
  const conflicting = await acquire({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "upi_qr",
    consent: "granted",
    reading: readUpi("upi://pay?pa=shop@okhdfcbank&pn=Totally%20Different&am=99", "upi_qr").reading,
  });
  check(
    "a renamed saved payee is a conflict",
    conflicting.ok && conflicting.outcome.review.reasons.includes("payee_conflict"),
  );
  const profiles = await store.listPaymentProfiles(alpha.businessId, 20);
  check("the saved payee is marked conflicting", profiles[0]?.status === "conflict", profiles[0]?.status);

  const missingAmount = await acquire({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "upi_qr",
    consent: "granted",
    reading: readUpi("upi://pay?pa=newpayee@okaxis&pn=New%20Payee", "upi_qr").reading,
  });
  check(
    "a QR with no amount asks for one",
    missingAmount.ok && missingAmount.outcome.review.reasons.includes("amount_missing"),
  );

  /* ------------------------------------------------------------------------ */
  section("8. Engine: conversations");
  /* ------------------------------------------------------------------------ */
  await connect(alpha.businessId, alpha.userId, "whatsapp");
  const chatReadings = readChat(chat);
  check("a conversation produces review readings", chatReadings.readings.length >= 4, String(chatReadings.readings.length));
  let chatItems = 0;
  for (const chatReading of chatReadings.readings) {
    const stored = await acquire({
      businessId: alpha.businessId,
      actor: alpha.userId,
      sourceType: "whatsapp",
      consent: "granted",
      reading: chatReading,
    });
    if (stored.ok) chatItems += 1;
  }
  check("each finding is stored", chatItems === chatReadings.readings.length, String(chatItems));
  const promiseItem = await db.one(
    `SELECT * FROM acquisition_items
     WHERE business_id = ? AND source_type = 'whatsapp' AND review_reasons LIKE '%chat_promise%'
     LIMIT 1`,
    [alpha.businessId],
  );
  check("a promise is stored as a promise", Boolean(promiseItem));
  check(
    "a promise is not stored as money received",
    Boolean(promiseItem) && !/payment_completed/.test(promiseItem.review_reasons),
  );
  const txAfterChat = await db.one(
    `SELECT COUNT(*) AS n FROM transactions WHERE business_id = ?`,
    [alpha.businessId],
  );
  check("a promise is never a transaction", Number(txAfterChat.n) === 0, String(txAfterChat.n));

  /* ------------------------------------------------------------------------ */
  section("9. Tenant isolation");
  /* ------------------------------------------------------------------------ */
  await connect(beta.businessId, beta.userId, "upi_qr");
  const betaItem = await acquire({
    businessId: beta.businessId,
    actor: beta.userId,
    sourceType: "upi_qr",
    consent: "granted",
    reading: readUpi(UPI_FULL, "upi_qr").reading,
  });
  check("the same URI in another business is its own item", betaItem.ok && betaItem.outcome.itemId !== first.outcome.itemId);
  const alphaItems = await store.listReviewItems(alpha.businessId, 100);
  const betaItems = await store.listReviewItems(beta.businessId, 100);
  check("one business cannot see another's items", alphaItems.every((item) => item.id !== betaItem.outcome.itemId));
  check("the other business sees only its own", betaItems.every((item) => item.id === betaItem.outcome.itemId));
  check(
    "match results are scoped to the business",
    betaItem.ok && betaItem.outcome.match.status === "none",
    betaItem.ok ? betaItem.outcome.match.status : "",
  );
  check(
    "review counts are per business",
    Object.values(await store.reviewCounts(beta.businessId)).reduce((sum, n) => sum + n, 0) ===
      betaItems.length,
  );

  /* ------------------------------------------------------------------------ */
  section("10. Review actions and revocation");
  /* ------------------------------------------------------------------------ */
  const dismissed = await store.setItemReviewStatus({
    businessId: alpha.businessId,
    itemId: first.outcome.itemId,
    status: "dismissed",
  });
  check("an item can be dismissed", dismissed === true);
  check(
    "a dismissed item leaves the queue",
    (await store.listReviewItems(alpha.businessId, 100)).every((item) => item.id !== first.outcome.itemId),
  );
  const importedItem = await store.setItemReviewStatus({
    businessId: alpha.businessId,
    itemId: missingAmount.outcome.itemId,
    status: "imported",
  });
  check("an imported item is marked", importedItem === true);

  const beforeRevoke = await db.one(
    `SELECT COUNT(*) AS n FROM acquisition_items WHERE business_id = ? AND source_type = 'upi_qr'`,
    [alpha.businessId],
  );
  await store.disconnectSource({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "upi_qr",
    purge: true,
  });
  const revoked = await store.getSourceState(alpha.businessId, "upi_qr");
  check("revocation is recorded", revoked?.status === "disconnected" && revoked.permission === "revoked");
  const afterRevoke = await db.all(
    `SELECT review_status FROM acquisition_items WHERE business_id = ? AND source_type = 'upi_qr'`,
    [alpha.businessId],
  );
  check("revocation deletes unreviewed items", afterRevoke.length < Number(beforeRevoke.n), `${afterRevoke.length}/${beforeRevoke.n}`);
  check("revocation keeps imported evidence", afterRevoke.some((row) => row.review_status === "imported"));

  const afterRevokeAcquire = await acquire({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "upi_qr",
    consent: "revoked",
    reading: readUpi(UPI_FULL, "upi_qr").reading,
  });
  check(
    "a revoked permission cannot fetch again",
    afterRevokeAcquire.ok === false && afterRevokeAcquire.reason === "permission_denied",
  );

  /* ------------------------------------------------------------------------ */
  section("11. Financial safety and audit");
  /* ------------------------------------------------------------------------ */
  const counts = await db.one(
    `SELECT (SELECT COUNT(*) FROM transactions) AS tx,
            (SELECT COUNT(*) FROM journal_lines) AS lines,
            (SELECT COUNT(*) FROM payment_allocations) AS allocations`,
  );
  check("acquisition created no transaction", Number(counts.tx) === 0, String(counts.tx));
  check("acquisition wrote no journal line", Number(counts.lines) === 0, String(counts.lines));
  check("acquisition allocated no payment", Number(counts.allocations) === 0, String(counts.allocations));

  const auditRows = await db.all(
    `SELECT action FROM audit_events WHERE entity_type = 'acquisition_source' AND business_id = ?`,
    [alpha.businessId],
  );
  check("connecting is audited", auditRows.some((row) => row.action === "connected"));
  check("revoking is audited", auditRows.some((row) => row.action === "disconnected"));

  /* ------------------------------------------------------------------------ */
  section("12. Registry and the AI boundary");
  /* ------------------------------------------------------------------------ */
  check(
    "every source type has a descriptor",
    ACQUISITION_SOURCE_TYPES.every((type) => SOURCES.some((source) => source.type === type)),
    ACQUISITION_SOURCE_TYPES.filter((type) => !SOURCES.some((source) => source.type === type)).join(","),
  );
  check(
    "every implemented source states what it reads",
    implementedSources().every((source) => source.reads.length > 10),
  );
  check(
    "an unimplemented source never offers a connection",
    providerSources().every((source) => source.implemented === false && source.limit !== null),
  );
  check(
    "provider sources are not marked available",
    providerSources().every((source) => source.availability === "needs_provider"),
  );
  check("no provider can read the database", AI_POLICY.mayReadDatabase === false);
  check("no provider can confirm an entry", AI_POLICY.mayConfirmEntries === false);
  check("no provider can override evidence", AI_POLICY.mayOverridePaymentEvidence === false);
  check("a model's confidence is capped", AI_POLICY.maxConfidence <= 0.6);

  const model = await suggestWithModel({ text: "invoice", known: {} });
  check("no model is configured, and the engine says so", model.ok === false && model.reason === "no_provider");

  /* ------------------------------------------------------------------------ */
  const total = passed + failures.length;
  console.log(`\n${passed}/${total} checks passed`);
  if (failures.length > 0) {
    console.log("\nFailures:");
    for (const failure of failures) console.log(`  ✗ ${failure}`);
    process.exitCode = 1;
  }

  fs.rmSync(tmp, { recursive: true, force: true });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
