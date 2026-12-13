#!/usr/bin/env node
/**
 * SQLite connection settings — ordering regression.
 *
 * Stage 1 found the connection sequence failing on `PRAGMA journal_mode = WAL`
 * with SQLITE_BUSY before `busy_timeout` had been configured. That statement is
 * the first one in the sequence that needs a lock: converting a rollback-journal
 * file to WAL, or waiting for another connection to finish. With the timeout set
 * afterwards it could not wait at all.
 *
 * These checks pin the ordering down in both directions, the way the boundary
 * suite does, so the guard is known to fail when the order regresses:
 *
 *   1. the shipped sequence sets busy_timeout before journal_mode
 *   2. the old order really does fail immediately while a reader holds a lock
 *   3. the shipped order waits for that lock and then succeeds
 *   4. the settings are actually in force on a connection that applied them
 *   5. the sequence stays on the SQLite path, so D1 never receives it
 *
 *   node qa/sqlite-pragma-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.resolve(__dirname, "..");
const SCHEMA = path.join(ROOT, "src", "lib", "db", "schema.ts");
const HOLD_MS = 700;

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failures.push(detail ? `${name} — ${detail}` : name);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/* The sequence exactly as it ships ------------------------------------ */
const source = fs.readFileSync(SCHEMA, "utf8");
const literal = source.match(/export const SQLITE_PRAGMAS = `([\s\S]*?)`;/);
if (!literal) {
  console.error("could not read SQLITE_PRAGMAS from src/lib/db/schema.ts");
  process.exit(2);
}
const pragmas = literal[1];
const statements = pragmas
  .split(";")
  .map((entry) => entry.trim().replace(/\s+/g, " "))
  .filter(Boolean);

console.log("\nSQLite pragma ordering\n");

check(
  "the sequence has three statements",
  statements.length === 3,
  statements.join(" | "),
);
check(
  "busy_timeout is set before journal_mode",
  statements.findIndex((s) => s.includes("busy_timeout")) === 0 &&
    statements.findIndex((s) => s.includes("journal_mode")) === 1,
  `position ${statements.findIndex((s) => s.includes("busy_timeout")) + 1} of ${statements.length}`,
);
check(
  "foreign_keys is still enabled",
  statements.some((s) => s === "PRAGMA foreign_keys = ON"),
);

/* A reader that holds a lock, in its own process ---------------------- */
const childSource = `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[2]);
db.exec("CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY, v TEXT)");
db.exec("DELETE FROM probe");
db.exec("INSERT INTO probe (v) VALUES ('x')");
db.exec("BEGIN");
db.prepare("SELECT COUNT(*) AS n FROM probe").get();
process.stdout.write("READY\\n");
setTimeout(() => { try { db.exec("COMMIT"); } catch {} process.exit(0); }, ${HOLD_MS});
`;

const childPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "khata-pragma-")), "reader.cjs");
fs.writeFileSync(childPath, childSource);

/**
 * Opens `dbPath` on a second connection while the reader is mid-transaction and
 * runs `sql` there. Returns how long the attempt took and what it did.
 */
function probeWhileReaderHoldsLock(dbPath, sql) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [childPath, dbPath], { stdio: ["ignore", "pipe", "pipe"] });
    let ready = false;

    child.stdout.on("data", (chunk) => {
      if (ready || !chunk.toString().includes("READY")) return;
      ready = true;
      const started = process.hrtime.bigint();
      let outcome;
      try {
        const db = new DatabaseSync(dbPath);
        db.exec(sql);
        outcome = { ok: true, mode: db.prepare("PRAGMA journal_mode").get().journal_mode };
        db.close();
      } catch (error) {
        outcome = { ok: false, message: error.message, errcode: error.errcode };
      }
      const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
      child.once("close", () => resolve({ ...outcome, elapsedMs }));
    });

    child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  });
}

function freshDatabase(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `khata-pragma-${label}-`));
  return path.join(dir, "ledger.db");
}

(async () => {
  // 2. The order that shipped before the fix must fail, not merely be slow.
  const oldOrder = await probeWhileReaderHoldsLock(
    freshDatabase("old"),
    "PRAGMA journal_mode = WAL;\nPRAGMA foreign_keys = ON;\nPRAGMA busy_timeout = 5000;",
  );
  check(
    "the previous order fails the WAL switch while a lock is held",
    oldOrder.ok === false && /SQLITE_BUSY|database is locked/i.test(oldOrder.message ?? ""),
    oldOrder.ok
      ? `it succeeded in ${oldOrder.elapsedMs.toFixed(0)} ms, so this guard no longer proves anything`
      : `${(oldOrder.message ?? "").split("\n")[0]} after ${oldOrder.elapsedMs.toFixed(0)} ms`,
  );
  check(
    "and it fails without waiting for the timeout",
    oldOrder.ok === false && oldOrder.elapsedMs < HOLD_MS / 2,
    `${oldOrder.elapsedMs.toFixed(0)} ms against a ${HOLD_MS} ms lock`,
  );

  // 3. The shipped order must wait the lock out and then succeed.
  const shipped = await probeWhileReaderHoldsLock(freshDatabase("new"), pragmas);
  check(
    "the shipped order waits for the lock and succeeds",
    shipped.ok === true && shipped.mode === "wal",
    shipped.ok
      ? `journal_mode=${shipped.mode} after ${shipped.elapsedMs.toFixed(0)} ms`
      : `${shipped.message} after ${shipped.elapsedMs.toFixed(0)} ms`,
  );
  check(
    "it actually waited for the other connection",
    shipped.ok === true && shipped.elapsedMs >= HOLD_MS / 2,
    `${shipped.elapsedMs.toFixed(0)} ms against a ${HOLD_MS} ms lock`,
  );

  // 4. The settings are in force, not just present in the string.
  const applied = new DatabaseSync(freshDatabase("applied"));
  applied.exec(pragmas);
  const settings = {
    busy: applied.prepare("PRAGMA busy_timeout").get().timeout,
    mode: applied.prepare("PRAGMA journal_mode").get().journal_mode,
    foreign: applied.prepare("PRAGMA foreign_keys").get().foreign_keys,
  };
  applied.close();
  check("busy_timeout is in force after applying the sequence", settings.busy === 5000, String(settings.busy));
  check("journal_mode is wal after applying the sequence", settings.mode === "wal", String(settings.mode));
  check("foreign_keys is on after applying the sequence", settings.foreign === 1, String(settings.foreign));

  // 5. D1 must never be handed these statements.
  const driver = fs.readFileSync(path.join(ROOT, "src", "lib", "db", "driver.ts"), "utf8");
  const references = driver
    .split("\n")
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter((entry) => entry.line.includes("SQLITE_PRAGMAS"));
  const executed = references.filter((entry) => /db\.exec\(SQLITE_PRAGMAS\)/.test(entry.line));
  check(
    "the SQLite path is the only place the sequence is executed",
    executed.length === 1,
    executed.map((entry) => `driver.ts:${entry.number}`).join(", ") || "no execution found",
  );
  // Bound the search to the D1 class body: the SQLite class that follows it in
  // the same file is allowed to arrange the sequence.
  const d1Start = driver.indexOf("class D1Driver");
  const d1End = driver.indexOf("\nclass ", d1Start + 1);
  const d1Body = d1Start === -1 ? "" : driver.slice(d1Start, d1End === -1 ? undefined : d1End);
  check(
    "the D1 driver is never handed the sequence",
    d1Start !== -1 && d1Body.length > 0 && !d1Body.includes("SQLITE_PRAGMAS"),
    d1Start === -1 ? "D1Driver class not found" : `${d1Body.split("\n").length} lines of D1Driver checked`,
  );

  console.log(`\n${passed} passed, ${failures.length} failed\n`);
  if (failures.length) {
    for (const failure of failures) console.error(`  ${failure}`);
    process.exit(1);
  }
})();
