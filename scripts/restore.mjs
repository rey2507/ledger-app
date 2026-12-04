#!/usr/bin/env node
/**
 * Khata — restore a backup directory produced by scripts/backup.mjs.
 *
 * Refuses to overwrite an existing ledger unless --force is given, and even then
 * keeps the previous database and uploads beside the new ones as
 * `*.pre-restore-<timestamp>`. After copying it verifies the restored database
 * and exits non-zero if the copy is not usable, so a bad backup fails loudly
 * instead of being served.
 *
 *   node scripts/restore.mjs --from data/backups/<stamp> --to data
 *   node scripts/restore.mjs --from ... --to ... --force
 *
 * Stop the application first: SQLite must not have the target file open.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

function parseArgs(argv) {
  const args = { from: null, to: "data", force: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--from") args.from = argv[++index];
    else if (flag === "--to") args.to = argv[++index];
    else if (flag === "--force") args.force = true;
    else if (flag === "--help" || flag === "-h") {
      console.log("usage: node scripts/restore.mjs --from BACKUP_DIR [--to DATA_DIR] [--force]");
      process.exit(0);
    } else {
      console.error(`unknown argument: ${flag}`);
      process.exit(2);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (!args.from) {
  console.error("usage: node scripts/restore.mjs --from BACKUP_DIR [--to DATA_DIR] [--force]");
  process.exit(2);
}

const source = path.resolve(args.from);
const targetData = path.resolve(args.to);
const sourceDb = path.join(source, "ledger.db");
const sourceUploads = path.join(source, "uploads");
const targetDb = path.join(targetData, "ledger.db");
const targetUploads = path.join(targetData, "uploads");

if (!fs.existsSync(sourceDb)) {
  console.error(`No ledger.db in ${source}.`);
  process.exit(2);
}

// Verify the backup against its own manifest before anything is replaced.
const manifestPath = path.join(source, "manifest.json");
if (fs.existsSync(manifestPath)) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const digest = crypto.createHash("sha256").update(fs.readFileSync(sourceDb)).digest("hex");
  if (manifest.database?.sha256 && manifest.database.sha256 !== digest) {
    console.error("Backup checksum does not match its manifest; refusing to restore.");
    process.exit(1);
  }
  console.log(
    `Backup ${manifest.createdAt ?? "(no timestamp)"}: ${manifest.database?.transactions ?? "?"} transactions, ` +
      `${manifest.database?.journalLines ?? "?"} journal lines, debit ${manifest.database?.debitMinor ?? "?"}`,
  );
}

if (fs.existsSync(targetDb) && !args.force) {
  console.error(
    `${targetDb} already exists. Restoring would replace the live ledger.\n` +
      "Stop the application, take a fresh backup, then re-run with --force.",
  );
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
fs.mkdirSync(targetData, { recursive: true });

if (fs.existsSync(targetDb)) {
  const keep = `${targetDb}.pre-restore-${stamp}`;
  fs.renameSync(targetDb, keep);
  for (const suffix of ["-wal", "-shm"]) {
    if (fs.existsSync(targetDb + suffix)) fs.renameSync(targetDb + suffix, keep + suffix);
  }
  console.log(`Previous ledger kept at ${keep}`);
}

if (fs.existsSync(targetUploads)) {
  const keep = path.join(targetData, `uploads.pre-restore-${stamp}`);
  fs.renameSync(targetUploads, keep);
  console.log(`Previous uploads kept at ${keep}`);
}

fs.copyFileSync(sourceDb, targetDb);
if (fs.existsSync(sourceUploads)) {
  fs.cpSync(sourceUploads, targetUploads, { recursive: true, preserveTimestamps: true });
} else {
  fs.mkdirSync(targetUploads, { recursive: true });
}
fs.chmodSync(targetDb, 0o600);

// Prove the restored file is usable before declaring success.
let ok = false;
const db = new DatabaseSync(targetDb, { readOnly: true });
try {
  const integrity = String(Object.values(db.prepare("PRAGMA integrity_check").get() ?? {})[0] ?? "");
  const fk = db.prepare("PRAGMA foreign_key_check").all();
  const totals = db
    .prepare(
      "SELECT COALESCE(SUM(debit_minor),0) AS d, COALESCE(SUM(credit_minor),0) AS c FROM journal_lines",
    )
    .get();
  const transactions = Number(db.prepare("SELECT COUNT(*) AS n FROM transactions").get()?.n ?? 0);
  const version = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);

  ok = integrity === "ok" && fk.length === 0 && Number(totals.d) === Number(totals.c);
  console.log(
    `Restored: schema v${version} · integrity ${integrity} · foreign keys ${fk.length ? `${fk.length} violations` : "ok"} · ` +
      `${transactions} transactions · debit ${totals.d} = credit ${totals.c}`,
  );
} finally {
  db.close();
}

if (!ok) {
  console.error("The restored ledger failed verification. Investigate before serving it.");
  process.exit(1);
}

console.log(`Restore complete. Start the application, then run: node scripts/ledger-integrity.mjs`);
