#!/usr/bin/env node
/**
 * D1 schema repair — regression for the deployed preview failure.
 *
 * The home screen showed "This page could not load" on the phone while the
 * shell rendered and other pages worked. The cause was not the page: the
 * deployed D1 database was created before `parties.city`, `state`, `pincode`
 * and `city_status` existed, and the Worker's schema step can only replay
 * `CREATE TABLE IF NOT EXISTS`, which never changes an existing table. The
 * first query that selected `p.city` failed with `no such column`.
 *
 * These checks reproduce that database, boot the real D1 driver against it, and
 * pin both directions down:
 *
 *   1. a database without the v16 columns really fails the party query
 *   2. the first D1 request adds them, so the query works
 *   3. the repair is recorded, and the version is not rewritten
 *   4. a repaired database is not repaired again (one cheap read, no DDL)
 *   5. a brand-new database is created and stamped as before
 *   6. the parsed column list matches what SCHEMA_SQL actually creates
 *
 *   node qa/d1-schema-repair-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { ROOT } = require("./lib/ts-hook.cjs");

const { SCHEMA_SQL, schemaColumns, schemaFingerprint } = require(
  path.join(ROOT, "src/lib/db/schema.ts"),
);
const { d1Driver, splitSqlStatements } = require(path.join(ROOT, "src/lib/db/driver.ts"));

const V16_COLUMNS = ["city", "state", "pincode", "city_status"];
const PARTY_QUERY =
  "SELECT p.city, p.state, p.pincode, p.city_status FROM parties p LIMIT 1";
const DDL = /^\s*(ALTER|CREATE|DROP|INSERT INTO schema_meta)/i;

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

/**
 * A D1-shaped view of a node:sqlite database.
 *
 * The driver only uses prepare/bind/all/first/run/batch/exec, so this is enough
 * to run its real bootstrap code against a real SQLite file.
 */
function fakeD1(db, log = []) {
  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).get(...params) ?? null,
    run: async () => {
      log.push(sql);
      const result = db.prepare(sql).run(...params);
      return { meta: { changes: Number(result.changes ?? 0) } };
    },
    __sql: sql,
    __params: params,
  });
  return {
    prepare: (sql) => statement(sql),
    batch: async (list) =>
      list.map((entry) => {
        log.push(entry.__sql);
        const result = db.prepare(entry.__sql).run(...entry.__params);
        return { meta: { changes: Number(result.changes ?? 0) } };
      }),
    exec: async (sql) => db.exec(sql),
  };
}

/** The deployed shape: a database created before v16, stamped as v16. */
function deployedShape(file) {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA_SQL);
  db.prepare(`INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '16')`).run();
  for (const column of V16_COLUMNS) db.exec(`ALTER TABLE parties DROP COLUMN ${column}`);
  return db;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-d1-schema-"));
  try {
    const db = deployedShape(path.join(dir, "deployed.db"));

    let before = null;
    try {
      db.prepare(PARTY_QUERY).all();
    } catch (error) {
      before = error.message;
    }
    check(
      "the deployed shape fails the party query",
      /no such column/i.test(before ?? ""),
      before ?? "the query unexpectedly succeeded",
    );

    const bootLog = [];
    const driver = d1Driver(fakeD1(db, bootLog));
    const rows = await driver.all(PARTY_QUERY, []);
    check("the first D1 request repairs the database", Array.isArray(rows), `${rows.length} row(s)`);

    const columns = db.prepare("PRAGMA table_info(parties)").all().map((row) => row.name);
    const missing = V16_COLUMNS.filter((column) => !columns.includes(column));
    check("every v16 column is restored", missing.length === 0, missing.join(", ") || "all present");

    const stamped = db
      .prepare(`SELECT value FROM schema_meta WHERE key = 'schema_fingerprint'`)
      .get();
    check(
      "the repair is recorded",
      stamped?.value === schemaFingerprint(),
      stamped?.value ?? "no fingerprint row",
    );
    check(
      "the schema version is raised to the current build",
      db.prepare(`SELECT value FROM schema_meta WHERE key = 'version'`).get()?.value === "19",
    );
    check(
      "the repair ran the ALTERs it needed",
      bootLog.some((sql) => /ALTER TABLE parties ADD COLUMN city\b/.test(sql)),
    );

    const secondLog = [];
    const second = d1Driver(fakeD1(db, secondLog));
    await second.all("SELECT 1 AS ok", []);
    const repeated = secondLog.filter((sql) => DDL.test(sql));
    check(
      "a repaired database is not repaired again",
      repeated.length === 0,
      repeated.join(" | ").slice(0, 140) || "no DDL on the second boot",
    );

    const fresh = new DatabaseSync(path.join(dir, "fresh.db"));
    const freshLog = [];
    const freshDriver = d1Driver(fakeD1(fresh, freshLog));
    await freshDriver.all("SELECT 1 AS ok", []);
    check(
      "a new database is created and stamped",
      fresh.prepare(`SELECT value FROM schema_meta WHERE key = 'version'`).get()?.value === "19" &&
        fresh.prepare(`SELECT value FROM schema_meta WHERE key = 'schema_fingerprint'`).get()
          ?.value === schemaFingerprint(),
    );
    check(
      "a new database has no missing columns",
      !freshLog.some((sql) => /^ALTER TABLE/i.test(sql)),
      `${freshLog.filter((sql) => /^CREATE TABLE/i.test(sql)).length} table(s) created`,
    );
    fresh.close();

    const expected = new Map();
    for (const entry of schemaColumns()) {
      const list = expected.get(entry.table) ?? [];
      list.push(entry.column);
      expected.set(entry.table, list);
    }
    const drift = [];
    for (const [table, declared] of expected) {
      const actual = db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
      for (const column of declared) if (!actual.includes(column)) drift.push(`${table}.${column}`);
    }
    check(
      "the parsed column list matches what SCHEMA_SQL creates",
      drift.length === 0 && expected.size > 40,
      drift.length ? drift.slice(0, 6).join(", ") : `${expected.size} tables parsed`,
    );

    // The splitter is what the D1 bootstrap sends. A statement that carries two
    // commands is one command on an engine that reads only the first, which is
    // how tables went missing locally.
    const statements = splitSqlStatements(SCHEMA_SQL);
    const headers = statements.map(
      (statement) => (statement.match(/\bCREATE\s+(?:UNIQUE\s+)?(?:TABLE|TRIGGER|INDEX)\b/gi) ?? []).length,
    );
    check(
      "every schema object is one statement",
      statements.length > 140 && headers.every((count) => count === 1),
      `${statements.length} statements, ${headers.filter((count) => count !== 1).length} merged`,
    );
    const triggers = statements.filter((statement) => /CREATE\s+TRIGGER/i.test(statement));
    check(
      "trigger bodies stay whole",
      triggers.length > 0 && triggers.every((statement) => /END;\s*$/.test(statement.trim())),
      `${triggers.length} trigger(s)`,
    );

    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failures.length} failed\n`);
  if (failures.length) {
    for (const failure of failures) console.error(`  ${failure}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
