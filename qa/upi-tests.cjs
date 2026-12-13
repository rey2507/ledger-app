#!/usr/bin/env node
/**
 * UPI utility — regression harness.
 *
 * Covers the parts that can be proven without a payment provider, a bank login
 * or a real UPI ID:
 *
 *   - VPA validation and the standard UPI URI / Android intent
 *   - CSV, TSV and XLSX statement reading and normalisation
 *   - UPI handle / UTR extraction and duplicate fingerprints
 *   - payment request lifecycle, expiry and the public token page data
 *   - import → suggestion → posted payment → authoritative evidence
 *   - partial allocation through the existing allocation engine
 *   - recording a payment by hand, then reconciling it to an imported line
 *   - tenant isolation at the query and trigger level
 *
 * Every UPI ID and statement below is synthetic (`@oktest`, `@okaxis`) and no
 * network call is made. Nothing here is a claim about a real payment.
 *
 * Usage: node qa/upi-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const { ROOT } = require("./lib/ts-hook.cjs");

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-upi-"));
process.env.KHATA_DB = "sqlite";
process.env.KHATA_DB_PATH = path.join(workDir, "ledger.db");
process.env.KHATA_DATA_DIR = workDir;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");
process.env.KHATA_BACKUP_DIR = path.join(workDir, "backups");
process.env.NEXT_TELEMETRY_DISABLED = "1";

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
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

const { all, newId, nowIso, one, run, scalar } = require("../src/lib/db/index.ts");
const { createTransaction } = require("../src/lib/ledger.ts");
const { getInvoiceSettlement, listOpenItems } = require("../src/lib/queries/outstanding.ts");
const upi = require("../src/lib/upi/upi.ts");
const statements = require("../src/lib/upi/statements.ts");
const { readXlsxRows } = require("../src/lib/upi/xlsx.ts");
const service = require("../src/lib/upi/service.ts");

/* -------------------------------------------------------------------------- */
/* Synthetic fixtures                                                         */
/* -------------------------------------------------------------------------- */

async function ledgerAccount(businessId, code, name, kind) {
  const id = newId();
  await run(
    `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    [id, businessId, code, name, kind, nowIso()],
  );
  return id;
}

async function seedBusiness(name, suffix) {
  const businessId = newId();
  const userId = newId();
  const at = nowIso();
  await run(
    `INSERT INTO business (id, name, legal_name, currency, locale, timezone, created_at, updated_at)
     VALUES (?, ?, NULL, 'INR', 'en', 'Asia/Kolkata', ?, ?)`,
    [businessId, name, at, at],
  );
  await run(`INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, NULL, 'owner', ?)`, [
    userId,
    `${name} owner`,
    at,
  ]);
  await run(
    `INSERT INTO business_members (id, business_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)`,
    [newId(), businessId, userId, at],
  );

  const ar = await ledgerAccount(businessId, "AR-1", "Receivables", "receivable");
  const ap = await ledgerAccount(businessId, "AP-1", "Payables", "payable");
  const bank = await ledgerAccount(businessId, "AST-1", "Bank", "asset");
  const income = await ledgerAccount(businessId, "INC-1", "Sales", "income");

  const accountId = newId();
  await run(
    `INSERT INTO financial_accounts
       (id, business_id, ledger_account_id, name, kind, opening_balance_minor, is_archived,
        sort_order, created_at, updated_at)
     VALUES (?, ?, ?, 'Current account', 'bank', 0, 0, 0, ?, ?)`,
    [accountId, businessId, bank, at, at],
  );

  const customerId = newId();
  await run(
    `INSERT INTO parties
       (id, business_id, ledger_account_id, kind, name, phone, is_archived, created_at, updated_at)
     VALUES (?, ?, ?, 'customer', 'Ravi Kumar', '9876543210', 0, ?, ?)`,
    [customerId, businessId, ar, at, at],
  );
  const supplierId = newId();
  await run(
    `INSERT INTO parties
       (id, business_id, ledger_account_id, kind, name, phone, is_archived, created_at, updated_at)
     VALUES (?, ?, ?, 'supplier', 'Supplier Co', NULL, 0, ?, ?)`,
    [supplierId, businessId, ap, at, at],
  );

  const categoryId = newId();
  await run(
    `INSERT INTO categories (id, business_id, ledger_account_id, kind, name, is_archived, created_at)
     VALUES (?, ?, ?, 'income', 'Sales', 0, ?)`,
    [categoryId, businessId, income, at],
  );

  return { businessId, userId, accountId, customerId, supplierId, categoryId, suffix };
}

async function seedInvoice(fixture, amount = "5000.00") {
  const created = await createTransaction(
    {
      type: "credit_sale",
      amount,
      date: "2026-04-01",
      time: "12:00",
      description: "Invoice 42",
      notes: "",
      partyId: fixture.customerId,
      categoryId: fixture.categoryId,
      accountId: "",
      counterAccountId: "",
      method: "",
      referenceNo: "INV-42",
      dueDate: "2026-04-15",
      verificationStatus: "unverified",
      verificationSource: "manual_entry",
      evidenceRef: "",
    },
    { businessId: fixture.businessId, actor: fixture.userId, timeZone: "Asia/Kolkata" },
  );
  if (!created.ok) throw new Error(`invoice fixture failed: ${JSON.stringify(created.errors)}`);
  return created;
}

/* -------------------------------------------------------------------------- */
/* XLSX writer (test-only)                                                    */
/* -------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = Buffer.from(file.content, "utf8");
    const compressed = zlib.deflateRawSync(data);
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);

    parts.push(local, name, compressed);
    central.push(Buffer.concat([entry, name]));
    offset += local.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, directory, eocd]));
}

/* -------------------------------------------------------------------------- */
/* Run                                                                        */
/* -------------------------------------------------------------------------- */

(async () => {
  console.log(`Workspace: ${workDir}`);

  section("VPA validation");
  check("accepts a normal VPA", upi.normaliseVpa("shop@okhdfcbank").ok);
  check("lower-cases and trims", upi.normaliseVpa("  Shop@OKHDFCBANK ").vpa === "shop@okhdfcbank");
  check("allows dots and dashes in the handle", upi.normaliseVpa("ravi.kumar-1@ybl").ok);
  check("rejects an empty value", upi.normaliseVpa("").ok === false);
  check("rejects a missing @", upi.normaliseVpa("shopokhdfcbank").ok === false);
  check("rejects two @ signs", upi.normaliseVpa("a@b@c").ok === false);
  check("rejects a dotted PSP handle", upi.normaliseVpa("shop@ok.hdfc").ok === false);
  check("rejects a leading dot in the handle", upi.normaliseVpa(".shop@okhdfcbank").ok === false);
  check("rejects whitespace inside", upi.normaliseVpa("sh op@okhdfcbank").ok === false);

  section("UPI URI and intent");
  const target = {
    vpa: "shop@okhdfcbank",
    payeeName: "Ledger App Store",
    amountMinor: 250050,
    reference: "PR-2026-0001",
    note: "Invoice 42 — 12 shirts",
  };
  const uri = upi.buildUpiUri(target);
  check("uses the upi://pay scheme", uri.startsWith("upi://pay?"));
  check("includes the payee VPA", uri.includes("pa=shop%40okhdfcbank"));
  check("formats the amount as decimal rupees", uri.includes("am=2500.50"));
  check("includes the currency", uri.includes("cu=INR"));
  check("includes the transaction reference", uri.includes("tr=PR-2026-0001"));
  check("is deterministic", uri === upi.buildUpiUri(target));
  check("omits am when no amount is given", !upi.buildUpiUri({ ...target, amountMinor: 0 }).includes("am="));
  check(
    "truncates the note to 50 characters",
    !upi.buildUpiUri({ ...target, note: "x".repeat(120) }).includes("x".repeat(51)),
  );
  check(
    "strips unsafe characters from the reference",
    upi.buildUpiUri({ ...target, reference: "PR 2026/0001#<x>" }).includes("tr=PR20260001x"),
  );
  const gpay = upi.buildUpiIntent(target, "com.google.android.apps.nbu.paisa.user");
  check("builds an Android intent for a known app", typeof gpay === "string" && gpay.startsWith("intent://pay?"));
  check("intent names the package and scheme", gpay.includes("package=com.google.android.apps.nbu.paisa.user") && gpay.includes("scheme=upi"));
  check("intent includes a Play Store fallback", gpay.includes("S.browser_fallback_url="));
  check("refuses an unknown package", upi.buildUpiIntent(target, "com.example.evil") === null);
  check("merchant code is included only when set", upi.buildUpiUri({ ...target, merchantCode: "5411" }).includes("mc=5411"));
  check("amount helper pads paise", upi.upiAmount(5) === "0.05" && upi.upiAmount(120000) === "1200.00");
  check("expiry is clamped to 90 days", upi.clampRequestDays(5000) === 90);
  check("share tokens are long and url-safe", /^[A-Za-z0-9_-]{32}$/.test(upi.shareToken()));

  section("Statement parsing — CSV");
  const csv = [
    "HDFC Bank statement",
    "Account 001234",
    "Value Date,Narration,Debit,Credit,Ref No",
    '01/04/2026,"UPI/RAVI KUMAR/customer@oktest/UTR 123456789012",,5000.00,123456789012',
    "01/04/2026,UPI/SUPPLIER CO/supplier@oktest,300.00,,998877665544",
    "02/04/2026,Opening balance,,,",
    "not-a-date,Broken row,,100.00,",
  ].join("\r\n");
  const rows = statements.parseDelimited(csv, ",");
  check("keeps a quoted comma inside one field", rows[3][1].includes("UPI/RAVI KUMAR"));
  const headerIndex = statements.findHeaderRow(rows);
  check("finds the header after preamble rows", headerIndex === 2, `index ${headerIndex}`);
  const map = statements.mapColumns(rows[headerIndex]);
  check("maps date, debit, credit and reference", !!map && map.date >= 0 && map.debit !== null && map.credit !== null && map.reference !== null);
  const creditLine = statements.normaliseStatementRow(rows[3], map);
  check("reads a credit row", creditLine.ok && creditLine.line.direction === "credit");
  check("converts rupees to paise", creditLine.ok && creditLine.line.amountMinor === 500000);
  check("extracts the payer VPA", creditLine.ok && creditLine.line.counterpartyVpa === "customer@oktest");
  check("extracts the 12-digit UPI reference", creditLine.ok && creditLine.line.upiReference === "123456789012");
  check("detects UPI as the method", creditLine.ok && creditLine.line.method === "upi");
  const debitLine = statements.normaliseStatementRow(rows[4], map);
  check("reads a debit row", debitLine.ok && debitLine.line.direction === "debit" && debitLine.line.amountMinor === 30000);
  check("skips a row with no amount", statements.normaliseStatementRow(rows[5], map).ok === false);
  check("skips a row with an invalid date", statements.normaliseStatementRow(rows[6], map).ok === false);

  section("Statement parsing — values and formats");
  check("parses ₹ with commas", statements.parseStatementAmount("₹1,23,456.78") === 12345678);
  check("parses a Dr suffix as negative", statements.parseStatementAmount("1,000.00 Dr") === -100000);
  check("parses a Cr suffix as positive", statements.parseStatementAmount("1,000.00 Cr") === 100000);
  check("parses parentheses as negative", statements.parseStatementAmount("(250.50)") === -25050);
  check("parses DD/MM/YYYY", statements.parseStatementDate("03/04/2026") === "2026-04-03");
  check("prefers day-first when ambiguous", statements.parseStatementDate("05/06/2026") === "2026-06-05");
  check("reads month-first when the day cannot be the month", statements.parseStatementDate("05/25/2026") === "2026-05-25");
  check("parses ISO dates", statements.parseStatementDate("2026-04-03") === "2026-04-03");
  check("parses 01-Apr-2026", statements.parseStatementDate("01-Apr-2026") === "2026-04-01");
  check("parses an 8-digit date", statements.parseStatementDate("20260403") === "2026-04-03");
  check("rejects a nonsense date", statements.parseStatementDate("31/02/2026") === null);
  const serial = 46100;
  const serialDate = new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);
  check("converts an Excel serial date", statements.parseStatementDate(String(serial)) === serialDate);
  check("detects a UPI method from NEFT text", statements.detectMethod("NEFT CR HDFC0001") === "bank_transfer");

  section("Duplicate fingerprints");
  const baseLine = creditLine.line;
  check(
    "same line and occurrence gives the same fingerprint",
    statements.lineFingerprint(baseLine, 0) === statements.lineFingerprint({ ...baseLine }, 0),
  );
  check(
    "a repeated occurrence is a different row",
    statements.lineFingerprint(baseLine, 0) !== statements.lineFingerprint(baseLine, 1),
  );
  const hashA = await statements.sha256Hex("v1|acc|" + statements.lineFingerprint(baseLine, 0));
  const hashB = await statements.sha256Hex("v1|acc|" + statements.lineFingerprint(baseLine, 0));
  check("hashes are stable", hashA === hashB && hashA.length === 64);

  section("Statement parsing — XLSX");
  const sheet = `<?xml version="1.0"?><worksheet><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Date</t></is></c><c r="B1" t="inlineStr"><is><t>Narration</t></is></c><c r="C1" t="inlineStr"><is><t>Credit</t></is></c><c r="D1" t="inlineStr"><is><t>Ref No</t></is></c></row>
    <row r="2"><c r="A2"><v>${serial}</v></c><c r="B2" t="s"><v>0</v></c><c r="C2"><v>1250.5</v></c><c r="D2" t="s"><v>1</v></c></row>
  </sheetData></worksheet>`;
  const shared = `<sst><si><t>UPI/RAVI KUMAR/customer@oktest</t></si><si><t>123456789012</t></si></sst>`;
  const workbook = buildZip([
    { name: "xl/worksheets/sheet1.xml", content: sheet },
    { name: "xl/sharedStrings.xml", content: shared },
  ]);
  const xlsxRows = await readXlsxRows(workbook);
  check("reads the row count from the worksheet", xlsxRows.length === 2, `${xlsxRows.length} rows`);
  check("resolves a shared string", xlsxRows[1][1] === "UPI/RAVI KUMAR/customer@oktest");
  check("reads a numeric cell as text", xlsxRows[1][2] === "1250.5");
  const xlsxMap = statements.mapColumns(xlsxRows[0]);
  const xlsxLine = xlsxMap ? statements.normaliseStatementRow(xlsxRows[1], xlsxMap) : { ok: false };
  check("normalises the XLSX row", xlsxLine.ok && xlsxLine.line.amountMinor === 125050);
  check("uses the reference cell as the UPI reference", xlsxLine.ok && xlsxLine.line.upiReference === "123456789012");
  check("detects the XLSX format by its zip signature", statements.detectFormat("statement.csv", workbook) === "xlsx");

  /* ------------------------------------------------------------------------ */
  /* Service, against a disposable database                                    */
  /* ------------------------------------------------------------------------ */

  await run(`SELECT 1`);
  const version = await one(`SELECT value FROM schema_meta WHERE key = 'version'`);
  // v19 added the SMS confirmation claim table. The pin moves with the schema
  // so a half-applied migration is still caught here.
  check("schema is at v19", version && String(version.value) === "19", `got ${version && version.value}`);

  const a = await seedBusiness("Alpha Traders", "a");
  const b = await seedBusiness("Beta Studio", "b");
  const invoice = await seedInvoice(a, "5000.00");

  section("Merchant UPI profile");
  const badProfile = await service.createUpiProfile({
    businessId: a.businessId,
    actor: a.userId,
    label: "Counter",
    upiId: "not-a-vpa",
    payeeName: "Alpha Traders",
  });
  check("refuses an invalid UPI ID", badProfile.ok === false && badProfile.reason === "upiIdInvalid");

  const profile = await service.createUpiProfile({
    businessId: a.businessId,
    actor: a.userId,
    label: "Counter",
    upiId: "ALPHA@oktest",
    payeeName: "Alpha Traders",
    accountId: a.accountId,
  });
  check("creates a merchant UPI profile", profile.ok === true && profile.upiId === "alpha@oktest");
  check("the first profile becomes default", (await service.getDefaultUpiProfile(a.businessId))?.id === profile.id);

  const duplicateProfile = await service.createUpiProfile({
    businessId: a.businessId,
    actor: a.userId,
    label: "Second",
    upiId: "alpha@oktest",
    payeeName: "Alpha Traders",
  });
  check("refuses a duplicate UPI ID in one business", duplicateProfile.ok === false && duplicateProfile.reason === "duplicateUpiId");

  check(
    "the same UPI ID may exist in another business",
    (await service.createUpiProfile({
      businessId: b.businessId,
      actor: b.userId,
      label: "Beta",
      upiId: "alpha@oktest",
      payeeName: "Beta Studio",
    })).ok === true,
  );

  check(
    "a profile cannot point at another business's account (trigger)",
    await throws(async () => {
      await run(
        `INSERT INTO upi_profiles (id, business_id, label, upi_id, payee_name, account_id,
           is_default, is_active, created_at, updated_at)
         VALUES (?, ?, 'Leak', 'leak@oktest', 'Leak', ?, 0, 1, ?, ?)`,
        [newId(), b.businessId, a.accountId, nowIso(), nowIso()],
      );
    }),
  );

  section("Payment requests");
  const badRequest = await service.createPaymentRequest({
    businessId: b.businessId,
    actor: b.userId,
    upiProfileId: profile.id,
    amountMinor: 500000,
    description: "Cross tenant",
    days: 7,
  });
  check("cannot request against another business's profile", badRequest.ok === false);

  const request = await service.createPaymentRequest({
    businessId: a.businessId,
    actor: a.userId,
    upiProfileId: profile.id,
    partyId: a.customerId,
    invoiceId: invoice.id,
    amountMinor: 500000,
    description: "Invoice 42 — 12 shirts",
    note: "Please pay today",
    days: 7,
    timeZone: "Asia/Kolkata",
  });
  check("creates a payment request", request.ok === true && /^PR-2026-\d{4}$/.test(request.ref), request.ok ? request.ref : request.reason);
  check("issues a long random share token", request.ok && request.token.length >= 32);
  check(
    "the request appears in the business list",
    (await service.listPaymentRequests(a.businessId, { limit: 10 })).some((row) => row.id === request.id),
  );
  check(
    "another business does not see it",
    (await service.listPaymentRequests(b.businessId, { limit: 10 })).length === 0,
  );
  check("cannot load it as another business", (await service.getPaymentRequest(b.businessId, request.id)) === null);

  const publicView = await service.publicPaymentRequest(request.ok ? request.token : "");
  check("the public token returns the request", !!publicView && publicView.ref === request.ref);
  check("the public view shows the payee UPI ID", publicView?.upi_id === "alpha@oktest");
  check("the public view does not expose the customer name", publicView && !("party_name" in publicView));
  check("an unknown token returns nothing", (await service.publicPaymentRequest("x".repeat(40))) === null);
  check("a malformed token returns nothing", (await service.publicPaymentRequest("../etc/passwd")) === null);

  const badAmount = await service.createPaymentRequest({
    businessId: a.businessId,
    actor: a.userId,
    upiProfileId: profile.id,
    amountMinor: 0,
    description: "Zero",
    days: 7,
  });
  check("refuses a zero amount", badAmount.ok === false);

  section("Recording a payment by hand (unverified)");
  const manualOver = await service.recordManualRequestPayment({
    businessId: a.businessId,
    actor: a.userId,
    requestId: request.id,
    amountMinor: 600000,
    timeZone: "Asia/Kolkata",
  });
  check("refuses more than the request outstanding", manualOver.ok === false && manualOver.reason === "amountExceedsRequest");


  section("Statement import");
  const csvText = [
    "Value Date,Narration,Debit,Credit,Ref No",
    '02/04/2026,"UPI/RAVI KUMAR/customer@oktest/UTR 555666777888",,2000.00,555666777888',
    '05/04/2026,"UPI/SUPPLIER CO/supplier@oktest/UTR 998877665544",300.00,,998877665544',
    "06/04/2026,Opening balance,,,",
    "not-a-date,Broken row,,100.00,",
  ].join("\n");
  const bytes = new TextEncoder().encode(csvText);
  const imported = await service.importStatement({
    businessId: a.businessId,
    actor: a.userId,
    accountId: a.accountId,
    filename: "hdfc-april.csv",
    bytes,
  });
  check("imports the readable rows", imported.ok === true && imported.imported === 2, JSON.stringify(imported));
  check("reports the skipped rows", imported.ok && imported.skipped === 2);
  check("records the file format", imported.ok && imported.format === "csv");

  const again = await service.importStatement({
    businessId: a.businessId,
    actor: a.userId,
    accountId: a.accountId,
    filename: "hdfc-april.csv",
    bytes,
  });
  check("refuses the same file twice", again.ok === false && again.reason === "fileAlreadyImported");

  const crossImport = await service.importStatement({
    businessId: b.businessId,
    actor: b.userId,
    accountId: a.accountId,
    filename: "hdfc-april.csv",
    bytes,
  });
  check("cannot import into another business's account", crossImport.ok === false);

  const lines = await all(
    `SELECT * FROM statement_lines WHERE statement_id = ? ORDER BY line_no`,
    [imported.importId],
  );
  check("stores two statement lines", lines.length === 2);
  check("normalises the credit direction", lines[0].direction === "credit" && lines[0].amount_minor === 200000);
  check("keeps the payer VPA", lines[0].counterparty_vpa === "customer@oktest");
  check("keeps the UPI reference", lines[0].upi_reference === "555666777888");

  const listed = await service.listStatementLines(a.businessId, {
    status: "unmatched",
    limit: 10,
    today: "2026-12-04",
    withSuggestions: true,
  });
  check("lists the unmatched lines", listed.length === 2);
  const creditRow = listed.find((line) => line.direction === "credit");
  check("suggests the customer from the narration", creditRow?.suggestions[0]?.party_id === a.customerId, JSON.stringify(creditRow?.suggestions[0] ?? null));
  check("suggests the open request for a partial payment", creditRow?.suggestions[0]?.request_id === request.id);
  check("suggests the bill with an allocation amount", creditRow?.suggestions[0]?.invoice_id === invoice.id && creditRow?.suggestions[0]?.allocate_minor === 200000);
  const debitRow = listed.find((line) => line.direction === "debit");
  check("suggests a supplier for the debit", debitRow?.suggestions[0]?.party_id === a.supplierId);

  section("Recording a statement line");
  const wrongKind = await service.recordStatementLine({
    businessId: a.businessId,
    actor: a.userId,
    lineId: creditRow.id,
    partyId: a.supplierId,
  });
  check("refuses a supplier on a credit line", wrongKind.ok === false && wrongKind.reason === "partyKindMismatch");

  const crossRecord = await service.recordStatementLine({
    businessId: b.businessId,
    actor: b.userId,
    lineId: creditRow.id,
    partyId: a.customerId,
  });
  check("cannot record another business's line", crossRecord.ok === false && crossRecord.reason === "notFound");

  const posted = await service.recordStatementLine({
    businessId: a.businessId,
    actor: a.userId,
    lineId: creditRow.id,
    partyId: a.customerId,
    requestId: request.id,
    invoiceId: invoice.id,
    allocateMinor: 200000,
    learnUpiId: true,
    timeZone: "Asia/Kolkata",
  });
  check("posts a payment from the line", posted.ok === true, posted.ok ? posted.transactionRef : posted.reason);

  const postedTx = posted.ok
    ? await one(`SELECT * FROM transactions WHERE id = ?`, [posted.transactionId])
    : null;
  check("the posted entry is matched", postedTx?.verification_status === "matched");
  check("the evidence authority is authoritative", postedTx?.verification_authority === "authoritative");
  check("the entry uses the statement's value date", postedTx?.business_date === "2026-04-02");
  check("the entry carries the UPI reference", postedTx?.reference_no === "555666777888");
  check("the entry is a money-in against the customer", postedTx?.type === "money_in" && postedTx?.party_id === a.customerId);

  const evidence = await one(
    `SELECT * FROM verification_evidence WHERE transaction_id = ? AND authority = 'authoritative'`,
    [posted.transactionId],
  );
  check("authoritative evidence names the imported line", evidence?.statement_line_ref === creditRow.id);

  const partialRequest = await service.getPaymentRequest(a.businessId, request.id);
  check("the request becomes partly paid", partialRequest?.status === "partially_paid");
  check("the partial amount is recorded", Number(partialRequest?.settled_minor) === 200000);
  check("the partial amount is verified", Number(partialRequest?.verified_minor) === 200000);

  const settlement = await getInvoiceSettlement(a.businessId, invoice.id);
  check("the invoice keeps its outstanding balance", settlement?.remainingMinor === 300000);
  check("allocation used the existing engine", settlement?.allocations.length === 1, `${settlement?.allocations.length} allocations`);
  check("the allocation equals the line", settlement?.allocatedMinor === 200000);

  const debitPosted = await service.recordStatementLine({
    businessId: a.businessId,
    actor: a.userId,
    lineId: debitRow.id,
    partyId: a.supplierId,
    timeZone: "Asia/Kolkata",
  });
  check("posts a supplier payment from a debit line", debitPosted.ok === true, debitPosted.ok ? debitPosted.transactionRef : debitPosted.reason);
  const debitTx = debitPosted.ok
    ? await one(`SELECT * FROM transactions WHERE id = ?`, [debitPosted.transactionId])
    : null;
  check("the supplier entry is a matched money-out", debitTx?.type === "money_out" && debitTx?.verification_status === "matched");

  const matchedLine = await one(`SELECT * FROM statement_lines WHERE id = ?`, [creditRow.id]);
  check("the line is marked matched", matchedLine?.status === "matched");
  check("the line links to the posted entry", matchedLine?.matched_transaction_id === posted.transactionId);
  check("the line links to the request", matchedLine?.matched_request_id === request.id);

  const learned = await one(
    `SELECT * FROM party_upi_ids WHERE business_id = ? AND party_id = ? AND upi_id = ?`,
    [a.businessId, a.customerId, "customer@oktest"],
  );
  check("the payer UPI ID is remembered for the customer", !!learned);

  const auditRows = await all(
    `SELECT entity_type, action FROM audit_events WHERE business_id = ? ORDER BY created_at`,
    [a.businessId],
  );
  check("the import is audited", auditRows.some((row) => row.entity_type === "statement_import" && row.action === "imported"));
  check("the posting is audited", auditRows.some((row) => row.entity_type === "statement_line" && row.action === "recorded"));
  check("the request payment is audited", auditRows.some((row) => row.entity_type === "payment_request" && row.action === "payment_linked"));

  section("Duplicates and reconciliation");
  const csvWithDuplicate = [
    "Value Date,Narration,Debit,Credit,Ref No",
    '02/04/2026,"UPI/RAVI KUMAR/customer@oktest/UTR 555666777888",,2000.00,555666777888',
    '09/04/2026,"UPI/RAVI KUMAR/customer@oktest/UTR 777888999000",,1500.00,777888999000',
  ].join("\n");
  const duplicateImport = await service.importStatement({
    businessId: a.businessId,
    actor: a.userId,
    accountId: a.accountId,
    filename: "hdfc-april-extra.csv",
    bytes: new TextEncoder().encode(csvWithDuplicate),
  });
  check(
    "a line already in the books is counted as duplicate",
    duplicateImport.ok === true && duplicateImport.duplicates === 1 && duplicateImport.imported === 1,
    JSON.stringify(duplicateImport),
  );

  const secondRequest = await service.createPaymentRequest({
    businessId: a.businessId,
    actor: a.userId,
    upiProfileId: profile.id,
    partyId: a.customerId,
    amountMinor: 150000,
    description: "Balance for April",
    days: 7,
  });
  const secondManual = await service.recordManualRequestPayment({
    businessId: a.businessId,
    actor: a.userId,
    requestId: secondRequest.id,
    amountMinor: 150000,
    date: "2026-04-09",
    reference: "777888999000",
    timeZone: "Asia/Kolkata",
  });
  check("a second request can be recorded by hand", secondManual.ok === true);
  const secondRecorded = await service.getPaymentRequest(a.businessId, secondRequest.id);
  check("it is fully recorded", Number(secondRecorded?.settled_minor) === 150000);
  check(
    "it is recorded but not verified",
    Number(secondRecorded?.verified_minor) === 0,
  );

  const secondLine = await one(
    `SELECT * FROM statement_lines WHERE upi_reference = ?`,
    ["777888999000"],
  );
  check("the new line is unmatched", secondLine?.status === "unmatched");

  const lineSuggestions = await service.listStatementLines(a.businessId, {
    status: "unmatched",
    limit: 10,
    today: "2026-12-04",
    withSuggestions: true,
  });
  const suggestedLine = lineSuggestions.find((line) => line.id === secondLine.id);
  check(
    "suggests the hand-recorded payment by its UPI reference",
    suggestedLine?.suggestions.some((entry) => entry.transaction_id === secondManual.transactionId) === true,
  );

  const mismatch = await service.reconcileStatementLine({
    businessId: a.businessId,
    actor: a.userId,
    lineId: secondLine.id,
    transactionId: posted.transactionId,
  });
  check("refuses to reconcile a different amount", mismatch.ok === false && mismatch.reason === "amountMismatch");

  const reconciled = await service.reconcileStatementLine({
    businessId: a.businessId,
    actor: a.userId,
    lineId: secondLine.id,
    transactionId: secondManual.transactionId,
    requestId: secondRequest.id,
  });
  check("reconciles an existing payment", reconciled.ok === true, reconciled.ok ? reconciled.transactionRef : reconciled.reason);

  const reconciledTx = await one(`SELECT * FROM transactions WHERE id = ?`, [secondManual.transactionId]);
  check("the existing entry becomes matched", reconciledTx?.verification_status === "matched");
  check("the existing entry gains authoritative evidence", reconciledTx?.verification_authority === "authoritative");
  check(
    "the request is now fully verified",
    Number((await service.getPaymentRequest(a.businessId, secondRequest.id))?.verified_minor) === 150000,
  );
  check(
    "the same payment cannot be reconciled twice",
    (await service.reconcileStatementLine({
      businessId: a.businessId,
      actor: a.userId,
      lineId: secondLine.id,
      transactionId: secondManual.transactionId,
    })).ok === false,
  );

  const reRecord = await service.recordStatementLine({
    businessId: a.businessId,
    actor: a.userId,
    lineId: secondLine.id,
    partyId: a.customerId,
  });
  check("a handled line cannot be posted again", reRecord.ok === false && reRecord.reason === "lineAlreadyMatched");

  section("Expiry and cancellation");
  const expiring = await service.createPaymentRequest({
    businessId: a.businessId,
    actor: a.userId,
    upiProfileId: profile.id,
    partyId: a.customerId,
    amountMinor: 10000,
    description: "Short link",
    days: 1,
  });
  await run(
    `UPDATE payment_requests SET expires_at = ? WHERE id = ?`,
    [new Date(Date.now() - 60_000).toISOString(), expiring.id],
  );
  const expiredCount = await service.expirePaymentRequests(a.businessId);
  check("sweeps an expired request", expiredCount >= 1);
  check(
    "the request is marked expired",
    (await service.getPaymentRequest(a.businessId, expiring.id))?.status === "expired",
  );
  check(
    "the public page reports it as expired",
    (await service.publicPaymentRequest(expiring.token))?.status === "expired",
  );

  const cancellable = await service.createPaymentRequest({
    businessId: a.businessId,
    actor: a.userId,
    upiProfileId: profile.id,
    partyId: a.customerId,
    amountMinor: 25000,
    description: "Cancel me",
    days: 7,
  });
  const cancelled = await service.cancelPaymentRequest({
    businessId: a.businessId,
    actor: a.userId,
    id: cancellable.id,
  });
  check("cancels a request", cancelled.ok === true);
  check(
    "a cancelled request cannot take a payment",
    (await service.recordManualRequestPayment({
      businessId: a.businessId,
      actor: a.userId,
      requestId: cancellable.id,
      amountMinor: 100,
      timeZone: "Asia/Kolkata",
    })).ok === false,
  );
  check(
    "the public page reports cancellation",
    (await service.publicPaymentRequest(cancellable.token))?.status === "cancelled",
  );

  section("Tenant isolation");
  check(
    "a statement line cannot be filed under another business (trigger)",
    await throws(async () => {
      await run(
        `INSERT INTO statement_lines
           (id, business_id, statement_id, line_no, value_date, narration, amount_minor, direction,
            method, line_hash, status, created_at)
         VALUES (?, ?, ?, 99, '2026-04-01', 'leak', 100, 'credit', 'upi', ?, 'unmatched', ?)`,
        [newId(), b.businessId, imported.importId, `leak-${newId()}`, nowIso()],
      );
    }),
  );
  check(
    "a request payment cannot reference another business's request (trigger)",
    await throws(async () => {
      await run(
        `INSERT INTO payment_request_payments
           (id, business_id, request_id, transaction_id, amount_minor, created_at, created_by)
         VALUES (?, ?, ?, ?, 100, ?, ?)`,
        [newId(), b.businessId, request.id, posted.transactionId, nowIso(), b.userId],
      );
    }),
  );
  check(
    "the other business's ledger is untouched",
    Number((await scalar(`SELECT COUNT(*) FROM transactions WHERE business_id = ?`, [b.businessId]))) === 0,
  );

  section("Summary aggregates");
  const summary = await service.upiSummary(a.businessId);
  check("counts all requests", summary.requestCount === 4, `${summary.requestCount}`);
  check("counts open requests", summary.awaitingCount === 1, `${summary.awaitingCount}`);
  check("counts settled money", summary.settledMinor === 350000, `${summary.settledMinor}`);
  check("counts verified money", summary.verifiedMinor === 350000, `${summary.verifiedMinor}`);
  check("counts unmatched lines", summary.unmatchedLines === 0, `${summary.unmatchedLines}`);
  check(
    "another business has an empty summary",
    (await service.upiSummary(b.businessId)).requestCount === 0,
  );

  section("Ledger integrity after the workflow");
  const integrity = await one(
    `SELECT
       COALESCE(SUM(jl.debit_minor), 0) AS debit,
       COALESCE(SUM(jl.credit_minor), 0) AS credit
     FROM journal_lines jl WHERE jl.business_id = ?`,
    [a.businessId],
  );
  check("debits equal credits", Number(integrity.debit) === Number(integrity.credit), `${integrity.debit}/${integrity.credit}`);
  check(
    "no line exists without a business",
    Number((await scalar(`SELECT COUNT(*) FROM statement_lines WHERE business_id IS NULL`))) === 0,
  );
  const open = await listOpenItems(a.businessId, "customer", "2026-12-04");
  check(
    "the part-paid invoice shows only its remaining balance",
    open.find((item) => item.id === invoice.id)?.remaining_minor === 300000,
  );

  /* ------------------------------------------------------------------------ */

  const failed = results.filter((result) => !result.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) {
    console.log("\nFailures:");
    for (const failure of failed) console.log(`  FAIL  ${failure.name}${failure.detail ? ` — ${failure.detail}` : ""}`);
    process.exitCode = 1;
  }
  console.log(`Database kept at ${process.env.KHATA_DB_PATH}`);
})().catch((error) => {
  console.error("\nHarness crashed:");
  console.error(error);
  process.exitCode = 1;
});
