#!/usr/bin/env node
/**
 * Khata — ledger integrity report.
 *
 * Reads a copy of the ledger and reports the facts that must not change when
 * hosting, storage or configuration changes:
 *
 *   · SQLite integrity_check and foreign_key_check
 *   · row counts per table, per business, per transaction type
 *   · debit and credit totals, and any transaction that does not balance
 *   · orphaned journal lines, posted transactions with no lines
 *   · cross-tenant references that the triggers should have made impossible
 *   · reversal links, open allocations, over-allocated payments
 *   · evidence rows, audit rows, attachment rows and files on disk
 *   · receivable/payable balances by ledger account kind
 *
 * The ledger is copied to a temporary directory first, so this never writes to
 * the live database (not even a WAL checkpoint).
 *
 *   node scripts/ledger-integrity.mjs
 *   node scripts/ledger-integrity.mjs --json
 *   node scripts/ledger-integrity.mjs --db data/ledger.db --uploads data/uploads --out report.json
 *
 * Exit code 0 means every invariant held; 1 means at least one violation.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dbPath as defaultDbPath, uploadDir as defaultUploadDir } from "./lib/paths.mjs";

function parseArgs(argv) {
  const args = { json: false, db: null, uploads: null, out: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--json") args.json = true;
    else if (flag === "--db") args.db = argv[++index];
    else if (flag === "--uploads") args.uploads = argv[++index];
    else if (flag === "--out") args.out = argv[++index];
    else if (flag === "--help" || flag === "-h") {
      console.log("usage: node scripts/ledger-integrity.mjs [--json] [--db PATH] [--uploads DIR] [--out FILE]");
      process.exit(0);
    } else {
      console.error(`unknown argument: ${flag}`);
      process.exit(2);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const sourceDb = path.resolve(args.db ?? defaultDbPath());
const uploads = path.resolve(args.uploads ?? defaultUploadDir());

if (!fs.existsSync(sourceDb)) {
  console.error(`No ledger at ${sourceDb}.`);
  process.exit(2);
}

/** Snapshot to a temp dir: the report must not touch the live file. */
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-integrity-"));
const snapshot = path.join(workDir, "ledger.db");
fs.copyFileSync(sourceDb, snapshot);
for (const suffix of ["-wal", "-shm"]) {
  if (fs.existsSync(sourceDb + suffix)) fs.copyFileSync(sourceDb + suffix, snapshot + suffix);
}

const db = new DatabaseSync(snapshot);
const q = (sql) => db.prepare(sql).all();
const n = (sql) => Number(Object.values(q(sql)[0] ?? {})[0] ?? 0);

const violations = [];
const fail = (check, detail) => violations.push({ check, detail });

/* ---------------------------------------------------------------- */
/* Database-level checks                                             */
/* ---------------------------------------------------------------- */

const integrity = String(
  Object.values(q("PRAGMA integrity_check")[0] ?? { integrity_check: "unknown" })[0],
);
if (integrity !== "ok") fail("integrity_check", integrity);

const foreignKeys = q("PRAGMA foreign_key_check");
if (foreignKeys.length > 0) fail("foreign_key_check", `${foreignKeys.length} unresolved references`);

const schemaVersion = n("PRAGMA user_version");

/* ---------------------------------------------------------------- */
/* Counts                                                            */
/* ---------------------------------------------------------------- */

const tables = q(
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
).map((row) => row.name);

const rowCounts = Object.fromEntries(tables.map((table) => [table, n(`SELECT COUNT(*) FROM "${table}"`)]));

const businesses = q("SELECT id, name FROM business ORDER BY id").map((row) => ({
  id: row.id,
  name: row.name,
  counts: {
    transactions: n(`SELECT COUNT(*) FROM transactions WHERE business_id = '${row.id.replace(/'/g, "''")}'`),
    journalLines: n(`SELECT COUNT(*) FROM journal_lines WHERE business_id = '${row.id.replace(/'/g, "''")}'`),
    parties: n(`SELECT COUNT(*) FROM parties WHERE business_id = '${row.id.replace(/'/g, "''")}'`),
    members: n(`SELECT COUNT(*) FROM business_members WHERE business_id = '${row.id.replace(/'/g, "''")}'`),
    attachments: n(`SELECT COUNT(*) FROM attachments WHERE business_id = '${row.id.replace(/'/g, "''")}'`),
  },
}));

const byType = Object.fromEntries(
  q("SELECT type, COUNT(*) AS n FROM transactions GROUP BY type ORDER BY type").map((row) => [row.type, Number(row.n)]),
);
const byStatus = Object.fromEntries(
  q("SELECT status, COUNT(*) AS n FROM transactions GROUP BY status ORDER BY status").map((row) => [row.status, Number(row.n)]),
);

/* ---------------------------------------------------------------- */
/* Money                                                             */
/* ---------------------------------------------------------------- */

const totals = q(
  `SELECT
     COALESCE(SUM(debit_minor), 0)  AS debitMinor,
     COALESCE(SUM(credit_minor), 0) AS creditMinor,
     COUNT(*)                       AS lines
   FROM journal_lines`,
)[0];

const debitMinor = Number(totals.debitMinor);
const creditMinor = Number(totals.creditMinor);
if (debitMinor !== creditMinor) {
  fail("debits equal credits", `debit ${debitMinor} vs credit ${creditMinor} (difference ${debitMinor - creditMinor})`);
}

const unbalanced = q(
  `SELECT t.id, t.ref, t.business_id,
          SUM(j.debit_minor) - SUM(j.credit_minor) AS difference,
          COUNT(j.id) AS lines
   FROM transactions t
   JOIN journal_lines j ON j.transaction_id = t.id
   GROUP BY t.id
   HAVING SUM(j.debit_minor) <> SUM(j.credit_minor)`,
);
if (unbalanced.length > 0) fail("every transaction balances", `${unbalanced.length} unbalanced transactions`);

const lineless = q(
  `SELECT t.id, t.ref, t.status
   FROM transactions t
   LEFT JOIN journal_lines j ON j.transaction_id = t.id
   WHERE j.id IS NULL`,
);
if (lineless.length > 0) fail("every transaction has journal lines", `${lineless.length} transactions with no lines`);

const orphanLines = n(
  `SELECT COUNT(*) FROM journal_lines j
   LEFT JOIN transactions t ON t.id = j.transaction_id
   WHERE t.id IS NULL`,
);
if (orphanLines > 0) fail("no orphaned journal lines", `${orphanLines} journal lines without a transaction`);

/* ---------------------------------------------------------------- */
/* Tenant isolation                                                  */
/* ---------------------------------------------------------------- */

const tenantChecks = [
  [
    "journal lines match their transaction's business",
    `SELECT COUNT(*) FROM journal_lines j JOIN transactions t ON t.id = j.transaction_id
     WHERE j.business_id <> t.business_id`,
  ],
  [
    "attachments match their transaction's business",
    `SELECT COUNT(*) FROM attachments a JOIN transactions t ON t.id = a.transaction_id
     WHERE a.business_id <> t.business_id`,
  ],
  [
    "parties match their ledger account's business",
    `SELECT COUNT(*) FROM parties p JOIN ledger_accounts l ON l.id = p.ledger_account_id
     WHERE p.business_id <> l.business_id`,
  ],
  [
    "accounts match their ledger account's business",
    `SELECT COUNT(*) FROM financial_accounts f JOIN ledger_accounts l ON l.id = f.ledger_account_id
     WHERE f.business_id <> l.business_id`,
  ],
  [
    "categories match their ledger account's business",
    `SELECT COUNT(*) FROM categories c JOIN ledger_accounts l ON l.id = c.ledger_account_id
     WHERE c.business_id <> l.business_id`,
  ],
  [
    "evidence matches its transaction's business",
    `SELECT COUNT(*) FROM verification_evidence e JOIN transactions t ON t.id = e.transaction_id
     WHERE e.business_id <> t.business_id`,
  ],
  [
    "allocations match both transactions' business",
    `SELECT COUNT(*) FROM payment_allocations a
     JOIN transactions p ON p.id = a.payment_transaction_id
     JOIN transactions i ON i.id = a.invoice_transaction_id
     WHERE a.business_id <> p.business_id OR a.business_id <> i.business_id`,
  ],
  [
    "memberships point at an existing user and business",
    `SELECT COUNT(*) FROM business_members m
     LEFT JOIN users u ON u.id = m.user_id
     LEFT JOIN business b ON b.id = m.business_id
     WHERE u.id IS NULL OR b.id IS NULL`,
  ],
  [
    "sessions point at an existing user and business",
    `SELECT COUNT(*) FROM sessions s
     LEFT JOIN users u ON u.id = s.user_id
     LEFT JOIN business b ON b.id = s.active_business_id
     WHERE u.id IS NULL OR b.id IS NULL`,
  ],
];
for (const [label, sql] of tenantChecks) {
  const count = n(sql);
  if (count > 0) fail(label, `${count} violating rows`);
}

/* ---------------------------------------------------------------- */
/* Accounting semantics that must survive the change                 */
/* ---------------------------------------------------------------- */

const duplicateRefs = q(
  `SELECT business_id, ref, COUNT(*) AS n FROM transactions GROUP BY business_id, ref HAVING COUNT(*) > 1`,
);
if (duplicateRefs.length > 0) fail("transaction refs are unique per business", `${duplicateRefs.length} duplicates`);

const brokenReversals = q(
  `SELECT id, ref, status, reverses_id, reversed_by_id FROM transactions
   WHERE (status = 'reversed' AND reversed_by_id IS NULL)
      OR (reversed_by_id IS NOT NULL AND status <> 'reversed')
      OR (reverses_id IS NOT NULL AND reverses_id = id)`,
);
if (brokenReversals.length > 0) fail("reversal links are consistent", `${brokenReversals.length} inconsistent rows`);

const overAllocated = q(
  `SELECT p.id, p.ref, p.amount_minor, SUM(a.amount_minor) AS allocated
   FROM payment_allocations a
   JOIN transactions p ON p.id = a.payment_transaction_id
   WHERE a.reversed_at IS NULL
   GROUP BY p.id
   HAVING SUM(a.amount_minor) > p.amount_minor`,
);
if (overAllocated.length > 0) fail("no payment is over-allocated", `${overAllocated.length} over-allocated payments`);

const danglingEvidence = n(
  `SELECT COUNT(*) FROM verification_evidence e
   LEFT JOIN transactions t ON t.id = e.transaction_id WHERE t.id IS NULL`,
);
if (danglingEvidence > 0) fail("evidence is linked to a transaction", `${danglingEvidence} dangling rows`);

const allocations = {
  total: n("SELECT COUNT(*) FROM payment_allocations"),
  active: n("SELECT COUNT(*) FROM payment_allocations WHERE reversed_at IS NULL"),
  reversed: n("SELECT COUNT(*) FROM payment_allocations WHERE reversed_at IS NOT NULL"),
  activeMinor: n("SELECT COALESCE(SUM(amount_minor), 0) FROM payment_allocations WHERE reversed_at IS NULL"),
};

const balancesByKind = q(
  `SELECT b.id AS businessId, l.kind AS kind,
          COALESCE(SUM(j.debit_minor), 0)  AS debitMinor,
          COALESCE(SUM(j.credit_minor), 0) AS creditMinor
   FROM journal_lines j
   JOIN ledger_accounts l ON l.id = j.ledger_account_id
   JOIN business b ON b.id = j.business_id
   GROUP BY b.id, l.kind
   ORDER BY b.id, l.kind`,
).map((row) => ({
  businessId: row.businessId,
  kind: row.kind,
  debitMinor: Number(row.debitMinor),
  creditMinor: Number(row.creditMinor),
  netMinor: Number(row.debitMinor) - Number(row.creditMinor),
}));

/* ---------------------------------------------------------------- */
/* Evidence files                                                    */
/* ---------------------------------------------------------------- */

const attachments = q(
  "SELECT id, business_id, stored_name, size_bytes, mime FROM attachments ORDER BY business_id, id",
).map((row) => ({ ...row }));

const files = [];
function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile()) files.push(full);
  }
}
walk(uploads);

const expectedFiles = new Set(
  attachments.map((row) => path.join(uploads, row.business_id, row.stored_name)),
);
const missingFiles = [...expectedFiles].filter((file) => !fs.existsSync(file));
const orphanFiles = files.filter((file) => !expectedFiles.has(file));

const attachmentReport = {
  uploadsDir: uploads,
  uploadsDirExists: fs.existsSync(uploads),
  rows: attachments.length,
  rowsMinor: attachments.reduce((sum, row) => sum + Number(row.size_bytes ?? 0), 0),
  filesOnDisk: files.length,
  missingFiles: missingFiles.length,
  orphanFiles: orphanFiles.length,
  byBusiness: Object.fromEntries(
    businesses.map((business) => [
      business.id,
      attachments.filter((row) => row.business_id === business.id).length,
    ]),
  ),
};
// Missing files are only a violation when rows exist: the seed creates none.
if (missingFiles.length > 0 && attachments.length > 0) {
  fail("every attachment row has its file on disk", `${missingFiles.length} missing`);
}

const report = {
  generatedAt: new Date().toISOString(),
  database: {
    path: sourceDb,
    bytes: fs.statSync(sourceDb).size,
    schemaVersion,
    integrity,
    foreignKeyViolations: foreignKeys.length,
  },
  tables: rowCounts,
  counts: {
    businesses: businesses.length,
    users: rowCounts.users ?? 0,
    memberships: rowCounts.business_members ?? 0,
    transactions: rowCounts.transactions ?? 0,
    journalLines: rowCounts.journal_lines ?? 0,
    parties: rowCounts.parties ?? 0,
    attachments: rowCounts.attachments ?? 0,
    sessions: rowCounts.sessions ?? 0,
    auditEvents: rowCounts.audit_events ?? 0,
    verificationEvents: rowCounts.verification_events ?? 0,
    verificationEvidence: rowCounts.verification_evidence ?? 0,
    allocations: rowCounts.payment_allocations ?? 0,
  },
  transactions: { byType, byStatus },
  money: {
    debitMinor,
    creditMinor,
    differenceMinor: debitMinor - creditMinor,
    balanced: debitMinor === creditMinor,
    unbalancedTransactions: unbalanced,
    transactionsWithoutLines: lineless,
    orphanJournalLines: orphanLines,
  },
  perBusiness: businesses,
  balancesByKind,
  allocations,
  attachments: attachmentReport,
  violations,
  ok: violations.length === 0,
};

db.close();
fs.rmSync(workDir, { recursive: true, force: true });

if (args.out) {
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(path.resolve(args.out), JSON.stringify(report, null, 2));
}

if (args.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const p = (value) => value.toLocaleString("en-IN");
  console.log(`Khata ledger integrity — ${report.database.path}`);
  console.log(`  schema v${schemaVersion} · integrity ${integrity} · foreign keys ${foreignKeys.length ? "BROKEN" : "ok"}`);
  console.log(`  businesses ${report.counts.businesses} · users ${report.counts.users} · parties ${report.counts.parties}`);
  console.log(`  transactions ${p(report.counts.transactions)} · journal lines ${p(report.counts.journalLines)}`);
  console.log(`  debit ${p(debitMinor)} paise · credit ${p(creditMinor)} paise · difference ${p(debitMinor - creditMinor)}`);
  console.log(`  attachments ${report.counts.attachments} rows · ${p(attachmentReport.filesOnDisk)} files on disk`);
  console.log(`  allocations ${allocations.total} (${allocations.active} active)`);
  console.log(`  violations: ${violations.length === 0 ? "none" : violations.length}`);
  for (const violation of violations) {
    console.log(`    FAIL  ${violation.check} — ${violation.detail}`);
  }
  if (args.out) console.log(`  report written to ${path.resolve(args.out)}`);
}

process.exit(report.ok ? 0 : 1);
