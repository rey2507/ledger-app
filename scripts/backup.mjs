#!/usr/bin/env node
/**
 * Khata — online backup.
 *
 * Writes one timestamped directory containing the database and every evidence
 * file, so a restore cannot mix a database from one day with uploads from
 * another.
 *
 *   data/backups/2026-12-03T14-05-00-000Z/
 *     ledger.db        VACUUM INTO snapshot (consistent while WAL is in use)
 *     uploads/         copy of the evidence store
 *     manifest.json    sizes, sha256, table counts, schema version
 *
 * The database copy uses SQLite's own `VACUUM INTO`, which produces a compact,
 * transactionally consistent file without stopping the server. Uploads are
 * copied afterwards; a file written during the copy is simply absent from the
 * backup, never half-written over an existing one.
 *
 *   node scripts/backup.mjs
 *   node scripts/backup.mjs --out /backups --label pre-upgrade
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { backupDir as defaultBackupDir, dbPath, describePaths, uploadDir } from "./lib/paths.mjs";

function parseArgs(argv) {
  const args = { out: null, label: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--out") args.out = argv[++index];
    else if (flag === "--label") args.label = argv[++index];
    else if (flag === "--help" || flag === "-h") {
      console.log("usage: node scripts/backup.mjs [--out DIR] [--label NAME]");
      process.exit(0);
    } else {
      console.error(`unknown argument: ${flag}`);
      process.exit(2);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const paths = describePaths();
const sourceDb = dbPath();
const sourceUploads = uploadDir();
const targetRoot = path.resolve(args.out ?? defaultBackupDir());

if (!fs.existsSync(sourceDb)) {
  console.error(`No ledger at ${sourceDb}; nothing to back up.`);
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const name = args.label ? `${stamp}-${args.label}` : stamp;
const target = path.join(targetRoot, name);
fs.mkdirSync(target, { recursive: true, mode: 0o700 });

const dbTarget = path.join(target, "ledger.db");

// A read-write connection is required by VACUUM INTO. busy_timeout keeps a
// concurrent write from turning the backup into a failure.
const db = new DatabaseSync(sourceDb);
try {
  db.exec("PRAGMA busy_timeout = 15000;");
  db.exec(`VACUUM INTO '${dbTarget.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

const uploadTarget = path.join(target, "uploads");
if (fs.existsSync(sourceUploads)) {
  fs.cpSync(sourceUploads, uploadTarget, { recursive: true, preserveTimestamps: true });
} else {
  fs.mkdirSync(uploadTarget, { recursive: true });
}

function sha256(file) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

function count(file, sql) {
  const connection = new DatabaseSync(file, { readOnly: true });
  try {
    return Number(Object.values(connection.prepare(sql).get() ?? {})[0] ?? 0);
  } finally {
    connection.close();
  }
}

const files = [];
function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile()) files.push(full);
  }
}
walk(uploadTarget);

const manifest = {
  createdAt: new Date().toISOString(),
  label: args.label ?? null,
  source: paths,
  database: {
    file: "ledger.db",
    bytes: fs.statSync(dbTarget).size,
    sha256: sha256(dbTarget),
    schemaVersion: count(dbTarget, "PRAGMA user_version"),
    businesses: count(dbTarget, "SELECT COUNT(*) FROM business"),
    transactions: count(dbTarget, "SELECT COUNT(*) FROM transactions"),
    journalLines: count(dbTarget, "SELECT COUNT(*) FROM journal_lines"),
    debitMinor: count(dbTarget, "SELECT COALESCE(SUM(debit_minor), 0) FROM journal_lines"),
    creditMinor: count(dbTarget, "SELECT COALESCE(SUM(credit_minor), 0) FROM journal_lines"),
    attachments: count(dbTarget, "SELECT COUNT(*) FROM attachments"),
  },
  uploads: {
    files: files.length,
    bytes: files.reduce((sum, file) => sum + fs.statSync(file).size, 0),
  },
};

fs.writeFileSync(path.join(target, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
fs.chmodSync(dbTarget, 0o600);

console.log(`Backup written to ${target}`);
console.log(
  `  ledger.db ${manifest.database.bytes.toLocaleString("en-IN")} bytes · schemav${manifest.database.schemaVersion} · ` +
    `${manifest.database.transactions} transactions · ${manifest.database.journalLines} journal lines`,
);
console.log(`  debit ${manifest.database.debitMinor} · credit ${manifest.database.creditMinor}`);
console.log(`  uploads ${manifest.uploads.files} files (${manifest.uploads.bytes.toLocaleString("en-IN")} bytes)`);
console.log(`  sha256 ${manifest.database.sha256}`);
console.log("Restore with: node scripts/restore.mjs --from " + target);
