#!/usr/bin/env node
/**
 * Acquisition phase 2 tests: synchronisation, folder indexing, suggestions.
 *
 * Everything runs against the real modules and a disposable database, like the
 * engine suite. No browser, no network, no provider, no Android device.
 *
 *   node qa/acquisition-sync-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "khata-acq2-"));
process.env.KHATA_DB_PATH = path.join(tmp, "ledger.db");
process.env.KHATA_UPLOAD_DIR = path.join(tmp, "uploads");
process.env.KHATA_BACKUP_DIR = path.join(tmp, "backups");
process.env.NEXT_TELEMETRY_DISABLED = "1";

const { ROOT } = require("./lib/ts-hook.cjs");
const req = (relative) => require(path.join(ROOT, relative));

const db = req("src/lib/db/index.ts");
const sync = req("src/lib/acquisition/sync.ts");
const folder = req("src/lib/acquisition/folder.ts");
const folderStore = req("src/lib/acquisition/folder-store.ts");
const syncStore = req("src/lib/acquisition/sync-store.ts");
const suggest = req("src/lib/acquisition/suggest.ts");
const store = req("src/lib/acquisition/store.ts");
const { AI_CAPABILITIES } = req("src/lib/acquisition/ai.ts");
const manifest = req("src/app/manifest.ts");

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(detail ? `${name} — ${detail}` : name);
}
function section(title) {
  console.log(`\n── ${title}`);
}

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

async function seedTx({ businessId, partyId, amount, date, type = "money_in", reference = null }) {
  await db.run(
    `INSERT INTO transactions
       (id, business_id, ref, type, occurred_at, business_date, amount_minor, currency,
        description, party_id, reference_no, status, verification_status, verification_source,
        verification_authority, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'INR', 'test', ?, ?, 'posted', 'unverified', 'manual_entry',
             'none', ?, ?)`,
    [
      db.newId(),
      businessId,
      `TX-${db.newId().slice(0, 8)}`,
      type,
      `${date}T10:00:00.000Z`,
      date,
      amount,
      partyId,
      reference,
      db.nowIso(),
      db.nowIso(),
    ],
  );
}

const iso = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();

async function main() {
  /* ------------------------------------------------------------------------ */
  section("1. Schema v15");
  /* ------------------------------------------------------------------------ */
  const version = await db.scalar("PRAGMA user_version");
  // The pin follows the schema, so a half-applied migration is still caught.
  check("the schema is at v19", Number(version) === 19, `got ${version}`);
  for (const table of ["acquisition_sync_state", "acquisition_sync_runs", "acquisition_folder_entries"]) {
    const exists = await db.scalar(
      `SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`,
      [table],
    );
    check(`${table} exists`, Number(exists) === 1);
  }
  const triggers = await db.all(
    `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_acquisition_folder%'`,
  );
  check("the folder index has tenant guards", triggers.length >= 3, String(triggers.length));

  /* ------------------------------------------------------------------------ */
  section("2. Error classification and backoff");
  /* ------------------------------------------------------------------------ */
  check("permission codes are permission", sync.classifySyncError("notConnected") === "permission");
  check("revoked is permission", sync.classifySyncError("revoked") === "permission");
  check("network codes are network", sync.classifySyncError("offline") === "network");
  check("a missing picker is unsupported", sync.classifySyncError("unsupported_browser") === "unsupported");
  check("an unreadable image is invalid", sync.classifySyncError("image_needs_reading") === "invalid");
  check("too large is its own class", sync.classifySyncError("too_large") === "too_large");
  check("an unknown code is unknown", sync.classifySyncError("something_new") === "unknown");
  check("no code is unknown", sync.classifySyncError(null) === "unknown");
  check("network failures are transient", sync.isTransient("network") === true);
  check("permission failures are not transient", sync.isTransient("permission") === false);
  check("the first retry is 30 seconds", sync.retryDelayMs(1) === 30_000, String(sync.retryDelayMs(1)));
  check("backoff grows", sync.retryDelayMs(2) > sync.retryDelayMs(1));
  check("backoff is capped", sync.retryDelayMs(99) === sync.retryDelayMs(5));
  check(
    "nextRetryAt adds the delay",
    Date.parse(sync.nextRetryAt(1, new Date(0))) === 30_000,
    sync.nextRetryAt(1, new Date(0)),
  );

  /* ------------------------------------------------------------------------ */
  section("3. Health");
  /* ------------------------------------------------------------------------ */
  const now = new Date("2026-12-06T12:00:00.000Z");
  const base = {
    status: "connected",
    permission: "granted",
    lastAttemptAt: null,
    lastSuccessAt: null,
    retryCount: 0,
    nextRetryAt: null,
    lastErrorClass: null,
  };
  check("never run is never", sync.syncHealth(base, now) === "never");
  check(
    "a past success is healthy",
    sync.syncHealth({ ...base, lastSuccessAt: iso(-60) }, now) === "healthy",
  );
  check(
    "a backoff in the future is retrying",
    sync.syncHealth({ ...base, retryCount: 1, nextRetryAt: "2026-12-06T12:10:00.000Z", lastErrorClass: "network" }, now) ===
      "retrying",
  );
  check(
    "an elapsed backoff is failed",
    sync.syncHealth({ ...base, retryCount: 1, nextRetryAt: "2026-12-06T11:50:00.000Z", lastErrorClass: "network" }, now) ===
      "failed",
  );
  check(
    "revoked wins over a past success",
    sync.syncHealth({ ...base, permission: "revoked", lastSuccessAt: iso(-5) }, now) === "revoked",
  );
  check(
    "a disconnected source is not connected",
    sync.syncHealth({ ...base, status: "disconnected", permission: "not_requested" }, now) === "not_connected",
  );
  check("no backoff means a retry is allowed", sync.canAttemptNow(base, now) === true);
  check(
    "a future backoff blocks a retry",
    sync.canAttemptNow({ ...base, nextRetryAt: "2026-12-06T12:10:00.000Z" }, now) === false,
  );
  check(
    "a revoked source never retries",
    sync.canAttemptNow({ ...base, permission: "revoked" }, now) === false,
  );

  check("nothing found is ok", sync.runOutcome({ found: 0, added: 0, changed: 0, duplicates: 0, failed: 0 }) === "ok");
  check(
    "some failures with some work is partial",
    sync.runOutcome({ found: 3, added: 2, changed: 0, duplicates: 0, failed: 1 }) === "partial",
  );
  check(
    "all failures is failed",
    sync.runOutcome({ found: 2, added: 0, changed: 0, duplicates: 0, failed: 2 }) === "failed",
  );
  check("describeRun counts what it saw", sync.describeRun({ found: 4, added: 2, changed: 1, duplicates: 1, failed: 0 }).includes("4 found"));

  /* ------------------------------------------------------------------------ */
  section("4. Folder planning");
  /* ------------------------------------------------------------------------ */
  const file = (p, size, modifiedAt, hash) => ({ path: p, size, modifiedAt, hash });
  const first = folder.planFolderSync(
    [file("a.pdf", 100, 1, "aa"), file("b.png", 200, 1, "bb"), file("c.txt", 50, 1, "cc")],
    [],
    { folder: "Invoices", complete: true },
  );
  check("a first pass queues every file", first.added.length === 3, String(first.added.length));
  check("nothing is a duplicate on the first pass", first.duplicates.length === 0);

  const index = first.added.map((entry) => ({
    path: entry.path,
    size: entry.size,
    modifiedAt: entry.modifiedAt,
    hash: entry.hash,
    status: "ready",
  }));

  const repeat = folder.planFolderSync(
    [file("a.pdf", 100, 1, "aa"), file("b.png", 200, 1, "bb"), file("c.txt", 50, 1, "cc")],
    index,
    { folder: "Invoices", complete: true },
  );
  check("a repeat pass reads nothing", repeat.added.length + repeat.changed.length === 0);
  check("a repeat pass reports three unchanged", repeat.unchanged === 3, String(repeat.unchanged));

  const touched = folder.planFolderSync(
    [file("a.pdf", 100, 999, "aa"), file("b.png", 200, 1, "bb"), file("c.txt", 50, 1, "cc")],
    index,
    { folder: "Invoices", complete: true },
  );
  check("a touched-but-unchanged file is not re-read", touched.changed.length === 0);
  check("a touch still counts as unchanged", touched.unchanged === 3);

  const edited = folder.planFolderSync(
    [file("a.pdf", 130, 999, "zz"), file("b.png", 200, 1, "bb"), file("c.txt", 50, 1, "cc")],
    index,
    { folder: "Invoices", complete: true },
  );
  check("an edited file is changed", edited.changed.length === 1 && edited.changed[0].path === "a.pdf");
  check("an edited file is not added", edited.added.length === 0);

  const addedAndRemoved = folder.planFolderSync(
    [file("a.pdf", 100, 1, "aa"), file("b.png", 200, 1, "bb"), file("d.pdf", 90, 1, "dd")],
    index,
    { folder: "Invoices", complete: true },
  );
  check("a new file is added", addedAndRemoved.added.length === 1 && addedAndRemoved.added[0].path === "d.pdf");
  check("a missing file is reported removed", addedAndRemoved.removed.includes("c.txt"));
  check(
    "a partial listing reports no removals",
    folder.planFolderSync([file("a.pdf", 100, 1, "aa")], index, { folder: "Invoices", complete: false }).removed
      .length === 0,
  );

  const duplicated = folder.planFolderSync(
    [file("a.pdf", 100, 1, "aa"), file("copy-of-a.pdf", 100, 1, "aa")],
    [],
    { folder: "Invoices", complete: true },
  );
  check("the same bytes twice is one document", duplicated.added.length === 1);
  check("the second copy is reported as a duplicate", duplicated.duplicates.length === 1 && duplicated.duplicates[0].ofPath === "a.pdf");

  const copyFirst = folder.planFolderSync(
    [file("INV-1001-copy.pdf", 100, 1, "same"), file("INV-1001.pdf", 100, 1, "same")],
    [],
    { folder: "Invoices", complete: true },
  );
  check(
    "the original, not the copy, is queued when both are new",
    copyFirst.added.length === 1 && copyFirst.added[0].path === "INV-1001.pdf",
    JSON.stringify(copyFirst.added),
  );

  const editedWins = folder.planFolderSync(
    [file("a-copy.pdf", 100, 1, "new"), file("a.pdf", 100, 1, "new")],
    [{ path: "a.pdf", size: 100, modifiedAt: 1, hash: "old", status: "ready" }],
    { folder: "Invoices", complete: true },
  );
  check(
    "an edited indexed file is read before a new copy",
    editedWins.changed.length === 1 && editedWins.added.length === 0 && editedWins.duplicates.length === 1,
    JSON.stringify({ changed: editedWins.changed, added: editedWins.added, dupes: editedWins.duplicates }),
  );

  const crossFolder = folder.planFolderSync(
    [file("a.pdf", 100, 1, "aa")],
    [],
    { folder: "Invoices 2026", complete: true, knownElsewhere: [{ path: "a.pdf", folder: "Invoices", hash: "aa" }] },
  );
  check("a copy already indexed elsewhere is a duplicate", crossFolder.added.length === 0 && crossFolder.duplicates.length === 1);

  const filtered = folder.planFolderSync(
    [file("notes.docx", 10, 1, "xx"), file("big.pdf", folder.MAX_FOLDER_FILE_BYTES + 1, 1, "yy"), file("ok.pdf", 10, 1, "ok")],
    [],
    { folder: "Invoices", complete: true },
  );
  check("unsupported extensions are ignored", filtered.ignored === 1);
  check("an oversized file is skipped, not read", filtered.skippedLarge.length === 1);
  check("the readable file is still queued", filtered.added.length === 1);
  check("retry hints mention the attempt count", folder.retryHint("failed", 3).includes("3"));
  check("a ready file has no retry hint", folder.retryHint("ready", 1) === null);

  /* ------------------------------------------------------------------------ */
  section("5. Folder index store");
  /* ------------------------------------------------------------------------ */
  const alpha = await seedBusiness("Alpha Traders");
  const beta = await seedBusiness("Beta Supplies");
  await store.connectSource({
    businessId: alpha.businessId,
    actor: alpha.userId,
    sourceType: "folder",
    permission: "granted",
    scopeLabel: "test",
  });

  await folderStore.upsertFolderEntry({
    businessId: alpha.businessId,
    folderLabel: "Invoices",
    file: file("a.pdf", 100, 1, "aa"),
    status: "new",
  });
  await folderStore.upsertFolderEntry({
    businessId: alpha.businessId,
    folderLabel: "Invoices",
    file: file("b.pdf", 100, 1, "bb"),
    status: "new",
  });
  let rows = await folderStore.listFolderEntries(alpha.businessId, "Invoices");
  check("two files index to two rows", rows.length === 2);
  check("a new entry starts at attempts 0", rows[0].attempts === 0);

  await folderStore.setFolderEntryResult({
    businessId: alpha.businessId,
    folderLabel: "Invoices",
    path: "a.pdf",
    status: "ready",
    itemCount: 1,
  });
  rows = await folderStore.listFolderEntries(alpha.businessId, "Invoices");
  const readyRow = rows.find((row) => row.path === "a.pdf");
  check("a read file becomes ready", readyRow.status === "ready");
  check("reading increments attempts", readyRow.attempts === 1, String(readyRow.attempts));

  await folderStore.setFolderEntryResult({
    businessId: alpha.businessId,
    folderLabel: "Invoices",
    path: "b.pdf",
    status: "failed",
    errorClass: "invalid",
  });
  const failedRow = (await folderStore.listFolderEntries(alpha.businessId, "Invoices")).find(
    (row) => row.path === "b.pdf",
  );
  check("a failure is recorded with its class", failedRow.status === "failed" && failedRow.error_class === "invalid");

  // Re-indexing must not push a ready file back into the queue.
  await folderStore.upsertFolderEntry({
    businessId: alpha.businessId,
    folderLabel: "Invoices",
    file: file("a.pdf", 100, 5, "aa"),
    status: "new",
  });
  const afterRescan = (await folderStore.listFolderEntries(alpha.businessId, "Invoices")).find(
    (row) => row.path === "a.pdf",
  );
  check("a rescanned ready file stays ready", afterRescan.status === "ready");

  await folderStore.upsertFolderEntry({
    businessId: beta.businessId,
    folderLabel: "Invoices",
    file: file("a.pdf", 100, 1, "aa"),
    status: "new",
  });
  check(
    "the same folder and path in another business is its own row",
    (await folderStore.listFolderEntries(beta.businessId, "Invoices")).length === 1 &&
      (await folderStore.listFolderEntries(alpha.businessId, "Invoices")).length === 2,
  );

  const summary = await folderStore.folderSummary(alpha.businessId);
  check("the summary counts ready and failed", summary.ready === 1 && summary.failed === 1, JSON.stringify(summary));
  check("the summary names the folder", summary.folders.includes("Invoices"));

  const cleared = await folderStore.clearFolderIndex(alpha.businessId, alpha.userId);
  check("clearing the index removes the rows", cleared === 2, String(cleared));
  check(
    "clearing one business leaves the other alone",
    (await folderStore.listFolderEntries(beta.businessId, "Invoices")).length === 1,
  );

  /* ------------------------------------------------------------------------ */
  section("6. Sync state and runs");
  /* ------------------------------------------------------------------------ */
  const failure = await syncStore.noteSyncFailure({
    businessId: alpha.businessId,
    sourceType: "folder",
    code: "network",
    failedItems: 1,
  });
  check("a failure is classified", failure.errorClass === "network");
  check("a failure counts one retry", failure.retryCount === 1);
  check("a failure schedules a retry", Date.parse(failure.nextRetryAt) > Date.now());
  let state = await syncStore.getSyncState(alpha.businessId, "folder");
  check("the retry count is stored", state.retry_count === 1);
  check("the failed item count is stored", state.items_failed === 1);

  const second = await syncStore.noteSyncFailure({
    businessId: alpha.businessId,
    sourceType: "folder",
    code: "network",
  });
  check("a second failure backs off further", second.retryCount === 2 && sync.retryDelayMs(2) > sync.retryDelayMs(1));

  await syncStore.noteSyncSuccess({ businessId: alpha.businessId, sourceType: "folder", cursor: "Invoices" });
  state = await syncStore.getSyncState(alpha.businessId, "folder");
  check("success clears the retry count", state.retry_count === 0);
  check("success clears the backoff", state.next_retry_at === null);
  check("success keeps the cursor", state.cursor === "Invoices");

  const runId = await syncStore.beginRun({ businessId: alpha.businessId, sourceType: "folder" });
  await syncStore.finishRun({
    businessId: alpha.businessId,
    runId,
    outcome: "partial",
    found: 4,
    added: 2,
    changed: 1,
    duplicates: 1,
    failed: 1,
    errorClass: "invalid",
  });
  const last = await syncStore.lastRunFor(alpha.businessId, "folder");
  check("the run is stored", last !== null && last.added === 2 && last.failed === 1);
  check("the run has an outcome", last.outcome === "partial");
  check(
    "the run is tenant-scoped",
    (await syncStore.lastRunFor(beta.businessId, "folder")) === null,
  );
  check("no sync row holds a file path", !JSON.stringify(state).includes("a.pdf"));

  /* ------------------------------------------------------------------------ */
  section("7. Suggestions from records");
  /* ------------------------------------------------------------------------ */
  const sita = await seedParty({ businessId: alpha.businessId, name: "Sita Traders", phone: "+919876543210" });
  await seedParty({ businessId: beta.businessId, name: "Sita Traders", phone: "+919876543210" });
  await db.run(
    `INSERT INTO party_upi_ids (id, business_id, party_id, upi_id, label, created_at, created_by)
     VALUES (?, ?, ?, ?, NULL, ?, 'test')`,
    [db.newId(), alpha.businessId, sita, "sita@okaxis", db.nowIso()],
  );
  await db.run(
    `INSERT INTO party_aliases (id, business_id, party_id, alias, normalized_alias, created_at, created_by)
     VALUES (?, ?, ?, 'Sita Devi', 'sita devi', ?, 'test')`,
    [db.newId(), alpha.businessId, sita, db.nowIso()],
  );
  await seedTx({ businessId: alpha.businessId, partyId: sita, amount: 10_000, date: "2026-11-01", reference: "UPI-A" });
  await seedTx({ businessId: alpha.businessId, partyId: sita, amount: 20_000, date: "2026-11-05", reference: "UPI-B" });
  await seedTx({ businessId: alpha.businessId, partyId: sita, amount: 60_000, date: "2026-11-09", reference: "UPI-C" });

  const byVpa = await suggest.suggestForItem(alpha.businessId, { vpa: "sita@okaxis" });
  check("a saved UPI ID finds its person", byVpa.parties[0]?.id === sita, JSON.stringify(byVpa.parties));
  check("a VPA match is the strongest basis", byVpa.parties[0]?.basis === "vpa" && byVpa.parties[0]?.confidence >= 0.9);

  const byPhone = await suggest.suggestForItem(alpha.businessId, { phone: "09876543210" });
  check("a phone number normalises to a match", byPhone.parties.some((party) => party.id === sita));
  check("a phone match names its basis", byPhone.parties[0]?.basis === "phone");

  const byAlias = await suggest.suggestForItem(alpha.businessId, { name: "Sita Devi" });
  check("an alias finds the person", byAlias.parties.some((party) => party.id === sita && party.basis === "alias"));

  const typical = await suggest.typicalAmount(alpha.businessId, sita, "in");
  check("the typical amount is the median", typical.amountMinor === 20_000, String(typical.amountMinor));
  check("the typical amount reports its sample", typical.count === 3);

  check("a suggestion fills the amount", byVpa.amount !== null && byVpa.amount.amountMinor === 20_000);
  check("a known reference is surfaced", byVpa.references.length > 0);
  check("nothing is missing when the records answer", !byVpa.missing.includes("party"), JSON.stringify(byVpa.missing));

  const unknown = await suggest.suggestForItem(alpha.businessId, { name: "Nobody At All", vpa: "nobody@okaxis" });
  check("an unknown name yields no person", unknown.parties.length === 0);
  check("an unknown person is reported missing", unknown.missing.includes("party"));
  check("an unknown person is not invented", unknown.amount === null);

  const otherTenant = await suggest.suggestForItem(beta.businessId, { vpa: "sita@okaxis" });
  check("a suggestion does not cross tenants", otherTenant.parties.length === 0);

  const documentId = db.newId();
  await db.run(
    `INSERT INTO intake_documents (id, business_id, content_hash, filename, kind, chars, created_at, created_by)
     VALUES (?, ?, ?, 'sita-invoice-77.pdf', 'pdf', 120, ?, 'test')`,
    [documentId, alpha.businessId, `hash-${documentId}`, db.nowIso()],
  );
  await db.run(
    `INSERT INTO intake_document_signatures
       (document_id, business_id, text_hash, invoice_no, pages, ocr, language, created_at)
     VALUES (?, ?, NULL, 'INV-77', 1, 0, 'en', ?)`,
    [documentId, alpha.businessId, db.nowIso()],
  );
  const withDocument = await suggest.suggestForItem(alpha.businessId, { reference: "INV-77" });
  check("an already-imported invoice is found", withDocument.documents[0]?.id === documentId, JSON.stringify(withDocument.documents));

  /* ------------------------------------------------------------------------ */
  section("8. AI seam");
  /* ------------------------------------------------------------------------ */
  check("six future capabilities are stated", AI_CAPABILITIES.length === 6, String(AI_CAPABILITIES.length));
  check(
    "no capability may confirm an entry",
    AI_CAPABILITIES.every((capability) => capability.mayConfirm === false),
  );
  check(
    "every capability needs review",
    AI_CAPABILITIES.every((capability) => capability.requiresReview === true),
  );
  check(
    "capabilities cover the six asked-for jobs",
    ["multilingual_invoice", "complex_document", "party_relationship", "invoice_payment_match", "ambiguous_message", "source_inconsistency"]
      .every((id) => AI_CAPABILITIES.some((capability) => capability.id === id)),
  );

  /* ------------------------------------------------------------------------ */
  section("9. Share target manifest");
  /* ------------------------------------------------------------------------ */
  const declared = manifest.default();
  const shareTarget = declared.share_target;
  check("the manifest declares a share target", Boolean(shareTarget));
  check("it posts to the receive route", shareTarget?.action === "/share/receive", String(shareTarget?.action));
  check("it accepts files", Array.isArray(shareTarget?.params?.files) && shareTarget.params.files.length > 0);
  check(
    "it accepts images and PDFs",
    shareTarget?.params?.files?.[0]?.accept?.includes("application/pdf") &&
      shareTarget?.params?.files?.[0]?.accept?.includes("image/*"),
  );

  /* ------------------------------------------------------------------------ */
  section("10. No ledger writes");
  /* ------------------------------------------------------------------------ */
  const transactions = await db.scalar("SELECT COUNT(*) FROM transactions");
  check("the sync tests wrote no transactions", Number(transactions) === 3, String(transactions));
  const syncRows = await db.all(`SELECT * FROM acquisition_sync_state`);
  check(
    "no sync table stores file contents",
    !syncRows.some((row) => JSON.stringify(row).includes("pdf")),
  );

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
