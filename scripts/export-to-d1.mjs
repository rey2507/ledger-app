/**
 * Copies the SQLite ledger into the published D1 database.
 *
 * A Worker has no shell and no filesystem, so the only write path into D1 is the
 * Worker's own `/api/admin/import` endpoint. This script builds the INSERT
 * statements from the real database and posts them in atomic batches, so the
 * published copy is the actual ledger — same ids, timestamps, totals and audit
 * trail — rather than a re-seeded approximation.
 *
 *   KHATA_IMPORT_TOKEN=… node scripts/export-to-d1.mjs \
 *     --url https://<preview-host> --db data/ledger.db
 *
 * Options
 *   --db <path>            source database (default data/ledger.db), opened read-only
 *   --url <origin>         published site origin
 *   --session              mint a short-lived verification session and write it to
 *                          .logs/qa-session.json (0600) instead of printing it
 *   --revoke <sessionId>   delete a verification session
 *   --dry-run              build and report, post nothing
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";

const TABLES = [
  "business",
  "users",
  "business_members",
  "ledger_accounts",
  "financial_accounts",
  "parties",
  "party_roles",
  "party_accounts",
  "categories",
  "transactions",
  "journal_lines",
  "attachments",
  "verification_events",
  "party_aliases",
  "verification_evidence",
  "payment_allocations",
  "audit_events",
  "counters",
];

const CHUNK = Number(process.env.KHATA_IMPORT_CHUNK ?? 50);

function parseArgs(argv) {
  const out = { db: "data/ledger.db", url: "", session: false, revoke: "", dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--db") out.db = argv[++i];
    else if (arg === "--url") out.url = argv[++i];
    else if (arg === "--session") out.session = true;
    else if (arg === "--revoke") out.revoke = argv[++i];
    else if (arg === "--dry-run") out.dryRun = true;
  }
  return out;
}

const options = parseArgs(process.argv.slice(2));
const token = process.env.KHATA_IMPORT_TOKEN?.trim();
if (!options.dryRun && !token) {
  console.error("KHATA_IMPORT_TOKEN is required");
  process.exit(2);
}
if (!options.dryRun && !options.url) {
  console.error("--url is required");
  process.exit(2);
}
if (!fs.existsSync(options.db)) {
  console.error(`no database at ${options.db}`);
  process.exit(2);
}

const db = new DatabaseSync(options.db, { readOnly: true });

function columnsOf(table) {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((row) => row.name);
}

function valueOf(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  return value;
}

/**
 * `transactions` has two self-references: an original row points at the reversal
 * that corrected it, and that reversal is inserted later. With foreign keys
 * enforced (always, on D1) the row cannot be inserted with the link already set,
 * so the links are copied in a second pass.
 */
const DEFERRED_LINKS = {
  transactions: ["reverses_id", "reversed_by_id"],
};

function statementsFor(table) {
  const omit = DEFERRED_LINKS[table] ?? [];
  const columns = columnsOf(table).filter((column) => !omit.includes(column));
  const quoted = columns.map((column) => `"${column}"`).join(", ");
  const placeholders = columns.map(() => "?").join(", ");
  const rows = db.prepare(`SELECT ${quoted} FROM ${table}`).all();
  return rows.map((row) => ({
    sql: `INSERT OR IGNORE INTO ${table} (${quoted}) VALUES (${placeholders})`,
    params: columns.map((column) => valueOf(row[column])),
  }));
}

async function post(body) {
  const response = await fetch(`${options.url.replace(/\/$/, "")}/api/admin/import`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-khata-import-token": token },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`import failed ${response.status}: ${text.slice(0, 400)}`);
  }
  return text ? JSON.parse(text) : {};
}

async function main() {
  if (options.revoke) {
    await post({ statements: [{ sql: `DELETE FROM sessions WHERE id = ?`, params: [options.revoke] }] });
    console.log(`revoked session ${options.revoke}`);
    return;
  }

  if (options.session) {
    const owner = db
      .prepare(
        `SELECT m.user_id, m.business_id FROM business_members m
         ORDER BY m.created_at LIMIT 1`,
      )
      .get();
    if (!owner) throw new Error("no business member to verify with");
    const sessionId = crypto.randomUUID();
    const sessionToken = randomBytes(32).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
    await post({
      statements: [
        {
          sql: `INSERT OR REPLACE INTO sessions
                  (id, user_id, active_business_id, token_hash, user_agent, ip, created_at, last_seen_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            sessionId,
            owner.user_id,
            owner.business_id,
            createHash("sha256").update(sessionToken).digest("hex"),
            "khata-verification",
            "operator",
            now.toISOString(),
            now.toISOString(),
            expiresAt,
          ],
        },
      ],
    });
    fs.mkdirSync(".logs", { recursive: true });
    fs.writeFileSync(
      path.join(".logs", "qa-session.json"),
      JSON.stringify({ sessionId, token: sessionToken, expiresAt }, null, 2),
      { mode: 0o600 },
    );
    console.log(`verification session ${sessionId} created; cookie written to .logs/qa-session.json`);
    return;
  }

  const before = {};
  for (const table of TABLES) {
    before[table] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  }

  const total = Object.values(before).reduce((sum, n) => sum + n, 0);
  console.log(`source ${options.db}: ${total} rows across ${TABLES.length} tables`);
  if (options.dryRun) {
    for (const table of TABLES) console.log(`  ${table} ${before[table]}`);
    return;
  }

  let sent = 0;
  for (const table of TABLES) {
    const statements = statementsFor(table);
    for (let index = 0; index < statements.length; index += CHUNK) {
      const chunk = statements.slice(index, index + CHUNK);
      await post({ statements: chunk });
      sent += chunk.length;
      process.stdout.write(`\r  copied ${sent}/${total} rows`);
    }
  }
  process.stdout.write("\n");

  // Second pass: the self-referencing reversal links, now that every id exists.
  const links = db
    .prepare(
      `SELECT id, reverses_id, reversed_by_id FROM transactions
       WHERE reverses_id IS NOT NULL OR reversed_by_id IS NOT NULL`,
    )
    .all();
  for (let index = 0; index < links.length; index += CHUNK) {
    await post({
      statements: links.slice(index, index + CHUNK).map((row) => ({
        sql: `UPDATE transactions SET reverses_id = ?, reversed_by_id = ? WHERE id = ?`,
        params: [row.reverses_id, row.reversed_by_id, row.id],
      })),
    });
  }
  console.log(`  linked ${links.length} reversal reference(s)`);

  const remote = await post({ action: "counts" });
  console.log(`remote driver: ${remote.driver}`);
  let mismatch = 0;
  for (const table of TABLES) {
    const local = before[table];
    const copied = Number(remote.counts?.[table] ?? -1);
    const ok = local === copied;
    if (!ok) mismatch += 1;
    console.log(`  ${ok ? "OK  " : "DIFF"} ${table}: local ${local} · d1 ${copied}`);
  }
  const localTotals = db
    .prepare(
      `SELECT COALESCE(SUM(debit_minor), 0) AS debit, COALESCE(SUM(credit_minor), 0) AS credit FROM journal_lines`,
    )
    .get();
  console.log(
    `  ${Number(localTotals.debit) === Number(remote.debit) && Number(localTotals.credit) === Number(remote.credit) ? "OK  " : "DIFF"} totals: Σdebit ${localTotals.debit} · Σcredit ${localTotals.credit} (d1 ${remote.debit} / ${remote.credit})`,
  );
  const localReversals = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM transactions WHERE reversed_by_id IS NOT NULL`).get().n,
  );
  const reversalsOk = localReversals === Number(remote.reversals);
  if (!reversalsOk) mismatch += 1;
  console.log(`  ${reversalsOk ? "OK  " : "DIFF"} reversal links: local ${localReversals} · d1 ${remote.reversals}`);
  if (mismatch) {
    console.error(`${mismatch} table(s) differ`);
    process.exit(1);
  }
  console.log("ledger copied and verified");
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exit(1);
});
