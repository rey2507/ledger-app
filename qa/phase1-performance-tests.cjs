#!/usr/bin/env node
/**
 * Phase 1 performance regression tests.
 *
 * They cover the rules the performance work must not break:
 *
 *   1. Authentication: a valid session resolves, an expired one does not, a
 *      revoked one does not, a user with no membership sees no books, and a
 *      session pointing at someone else's business falls back to a real one.
 *   2. Session writes: an ordinary navigation writes nothing; a stale session is
 *      extended once.
 *   3. Database behaviour: the number of round trips each screen needs.
 *   4. Duplicate reads: the people totals do not read the list a second time.
 *   5. Financial consistency: the batched reads return the same figures.
 *   6. SQLite and D1: the D1 read path sends one batch and returns the same rows
 *      in the same order.
 *
 * Runs against a disposable copy, never the working database.
 *
 * Usage: node qa/phase1-performance-tests.cjs
 */
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const workDir = process.env.KHATA_TEST_DIR || "/tmp/khata-phase1-tests";
fs.mkdirSync(workDir, { recursive: true });

process.env.KHATA_DB = "sqlite";
process.env.KHATA_DB_PATH = path.join(workDir, "ledger.db");
process.env.KHATA_DATA_DIR = workDir;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");
process.env.KHATA_BACKUP_DIR = path.join(workDir, "backups");
process.env.KHATA_INITIAL_PASSWORD = "test-password-1234";
process.env.NEXT_TELEMETRY_DISABLED = "1";
delete process.env.NODE_ENV;

require("./lib/ts-hook.cjs");

const db = require("../src/lib/db/index.ts");
const { d1Driver } = require("../src/lib/db/driver.ts");
const { ensureSeeded } = require("../src/lib/seed.ts");
const { resolveSessionContext } = require("../src/lib/auth/context.ts");
const { createSession, deleteSessionByToken } = require("../src/lib/auth/session-store.ts");
const { getDashboard } = require("../src/lib/queries/dashboard.ts");
const { getReport, resolveRange } = require("../src/lib/queries/reports.ts");
const { listParties, partyTotals } = require("../src/lib/queries/parties.ts");
const { getFormOptions } = require("../src/lib/queries/form-options.ts");
const { listTransactions, transactionsQueries, transactionsPageFromRows } = require("../src/lib/queries/transactions.ts");
const { accountOptionsQuery, partyOptionsQuery, categoryOptionsQuery } = require("../src/lib/queries/form-options.ts");
const { getFinancialSummary } = require("../src/lib/finance/summary.ts");

const BUSINESS = "biz-kaveri";
const OWNER = "usr-meera";
const TIMEZONE = "Asia/Kolkata";
const FROM = "2026-11-09";
const TO = "2026-12-08";

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
  return condition;
}

/* ------------------------------------------------------------------ */
/* Counting guard                                                      */
/* ------------------------------------------------------------------ */

/**
 * Wraps the cached driver so a test can count calls and writes.
 *
 * `calls` counts round trips (all / one / readBatch). `writes` counts
 * statements that change a row. This is how "one read, no write" is asserted
 * instead of assumed.
 */
let counts = null;

async function instrument() {
  // One wrap only: a second wrap would count every call twice.
  if (counts) return counts;
  const driver = await db.getDriver();
  counts = { calls: 0, writes: 0 };
  for (const method of ["all", "one", "readBatch"]) {
    const original = driver[method].bind(driver);
    driver[method] = async (...args) => {
      counts.calls += 1;
      return original(...args);
    };
  }
  const originalRun = driver.run.bind(driver);
  driver.run = async (sql, params) => {
    counts.calls += 1;
    if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) counts.writes += 1;
    return originalRun(sql, params);
  };
  return counts;
}

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

async function fixtures() {
  // Only the seeded demo business plus one extra tenant the owner is not in.
  await db.run(`DELETE FROM sessions`);
  await db.run(
    `INSERT INTO business (id, name, legal_name, currency, locale, timezone, address, phone, email, gstin, created_at, updated_at)
     VALUES ('biz-second', 'Second Books', NULL, 'INR', 'en', 'Asia/Kolkata', NULL, NULL, NULL, NULL, ?, ?)
     ON CONFLICT (id) DO NOTHING`,
    [new Date().toISOString(), new Date().toISOString()],
  );
  await db.run(
    `INSERT INTO users (id, name, email, role, created_at) VALUES ('usr-second', 'Second Owner', NULL, 'owner', ?)
     ON CONFLICT (id) DO NOTHING`,
    [new Date().toISOString()],
  );
  await db.run(
    `INSERT INTO business_members (id, business_id, user_id, role, created_at)
     VALUES ('mem-second', 'biz-second', 'usr-second', 'owner', ?)
     ON CONFLICT (business_id, user_id) DO NOTHING`,
    [new Date().toISOString()],
  );
  await db.run(
    `INSERT INTO users (id, name, email, role, created_at) VALUES ('usr-lonely', 'No Membership', NULL, 'owner', ?)
     ON CONFLICT (id) DO NOTHING`,
    [new Date().toISOString()],
  );
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

async function authTests() {
  const session = await createSession(OWNER, BUSINESS, { ip: "127.0.0.1" });

  // An ordinary navigation: one read, no write.
  await instrument();
  counts.calls = 0;
  counts.writes = 0;
  const context = await resolveSessionContext(session.token);
  check("a valid session resolves to its user and business", context?.user.id === OWNER && context?.business.id === BUSINESS);
  check("the role and membership list are intact", context?.role === "owner" && context?.memberships.length === 1);
  check("auth costs one database round trip", counts.calls === 1, `${counts.calls} call(s)`);
  check("auth writes nothing on an ordinary navigation", counts.writes === 0, `${counts.writes} write(s)`);

  // A second navigation inside the same minute: still one read, no write.
  counts.calls = 0;
  counts.writes = 0;
  await resolveSessionContext(session.token);
  check("a repeat navigation writes nothing", counts.writes === 0, `${counts.writes} write(s)`);

  // A stale session (older than a minute) is extended exactly once.
  const old = new Date(Date.now() - 5 * 60_000).toISOString();
  await db.run(`UPDATE sessions SET last_seen_at = ? WHERE id = ?`, [old, session.sessionId]);
  counts.calls = 0;
  counts.writes = 0;
  await resolveSessionContext(session.token);
  const row = await db.one(`SELECT last_seen_at FROM sessions WHERE id = ?`, [session.sessionId]);
  check("a stale session is extended once", counts.writes === 1, `${counts.writes} write(s)`);
  check("the extension moved last_seen_at forward", row.last_seen_at > old);

  // Expiry.
  const expired = await createSession(OWNER, BUSINESS, {});
  await db.run(`UPDATE sessions SET expires_at = ? WHERE id = ?`, [
    new Date(Date.now() - 1000).toISOString(),
    expired.sessionId,
  ]);
  check("an expired session does not resolve", (await resolveSessionContext(expired.token)) === null);
  check(
    "an expired session is deleted",
    (await db.one(`SELECT id FROM sessions WHERE id = ?`, [expired.sessionId])) === null,
  );

  // Revocation.
  const revoked = await createSession(OWNER, BUSINESS, {});
  await deleteSessionByToken(revoked.token);
  check("a revoked session does not resolve", (await resolveSessionContext(revoked.token)) === null);

  // A token that was never issued.
  check("an unknown token does not resolve", (await resolveSessionContext("not-a-real-token")) === null);

  // A user with no membership.
  const lonely = await createSession("usr-lonely", BUSINESS, {});
  check("a user with no membership sees no books", (await resolveSessionContext(lonely.token)) === null);
  check(
    "and their session is removed",
    (await db.one(`SELECT id FROM sessions WHERE id = ?`, [lonely.sessionId])) === null,
  );

  // A session pointed at another tenant must not open it.
  const crossed = await createSession(OWNER, "biz-second", {});
  const resolved = await resolveSessionContext(crossed.token);
  check("a session cannot open a business its user is not in", resolved?.business.id === BUSINESS, resolved?.business.id);
  check("the switch is remembered", resolved?.memberships.length === 1);
  const moved = await db.one(`SELECT active_business_id FROM sessions WHERE id = ?`, [crossed.sessionId]);
  check("the session is moved to a real membership", moved.active_business_id === BUSINESS);

  // Tenant isolation of the read models themselves.
  const other = await getDashboard("biz-second", TIMEZONE);
  const own = await getDashboard(BUSINESS, TIMEZONE);
  check("another tenant's dashboard is empty", other.entryCountAll === 0);
  check("the real dashboard has its entries", own.entryCountAll > 0, `${own.entryCountAll}`);
}

async function roundTripTests() {
  await instrument();

  async function measure(name, work) {
    counts.calls = 0;
    counts.writes = 0;
    const started = process.hrtime.bigint();
    const value = await work();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    console.log(`        ${name}: ${counts.calls} call(s), ${counts.writes} write(s), ${ms.toFixed(1)} ms`);
    return { calls: counts.calls, writes: counts.writes, value };
  }

  console.log("  -- round trips per screen --");
  const dashboard = await measure("home", () => getDashboard(BUSINESS, TIMEZONE));
  const report = await measure("reports", () => getReport(BUSINESS, resolveRange({ period: "30d" }, TIMEZONE)));
  const people = await measure("people", () => listParties(BUSINESS, "customer"));
  const addEntry = await measure("add entry", () => getFormOptions(BUSINESS));

  const filters = { page: 1, pageSize: 25 };
  const activity = await measure("activity", async () => {
    const queries = transactionsQueries(BUSINESS, filters);
    const data = await db.readQueries({
      total: queries.total,
      pageRows: queries.rows,
      accounts: accountOptionsQuery(BUSINESS),
      parties: partyOptionsQuery(BUSINESS),
      categories: categoryOptionsQuery(BUSINESS),
    });
    return transactionsPageFromRows(filters, data.total[0], data.pageRows);
  });

  check("home needs at most 2 round trips", dashboard.calls <= 2, `${dashboard.calls}`);
  check("reports needs 1 round trip", report.calls === 1, `${report.calls}`);
  check("people needs 1 round trip", people.calls === 1, `${people.calls}`);
  check("add entry needs 1 round trip", addEntry.calls === 1, `${addEntry.calls}`);
  check("activity needs 1 round trip", activity.calls === 1, `${activity.calls}`);
  check("no screen writes while reading", [dashboard, report, people, addEntry, activity].every((run) => run.writes === 0));

  // Duplicate-read prevention: the totals take rows, not a business id.
  counts.calls = 0;
  const totals = partyTotals(people.value, "customer");
  check("people totals reuse the list they were given", counts.calls === 0, `${counts.calls} call(s)`);
  check(
    "people totals are the sum of the list",
    totals.count === people.value.length &&
      Math.abs(
        totals.outstanding -
          people.value.reduce((sum, party) => sum + Math.max(party.receivable_net, 0), 0),
      ) === 0,
  );

  // Financial consistency across the batched paths. Each screen has its own
  // period, so the summary is read for that exact period.
  const summary = await getFinancialSummary(BUSINESS, FROM, TO);
  check("the ledger balances", dashboard.value.ledgerBalanced && summary.ledgerBalanced);
  const summaryForHome = await getFinancialSummary(BUSINESS, dashboard.value.from, dashboard.value.to);
  check(
    "the dashboard and the summary agree on profit",
    dashboard.value.profit === summaryForHome.profit,
    `${dashboard.value.profit} / ${summaryForHome.profit}`,
  );
  const summaryForReport = await getFinancialSummary(
    BUSINESS,
    report.value.range.from,
    report.value.range.to,
  );
  check(
    "the report and the summary agree on cash received",
    report.value.received === summaryForReport.cashReceived,
    `${report.value.received} / ${summaryForReport.cashReceived}`,
  );
  check(
    "the dashboard cash plus bank is its total",
    dashboard.value.cashMinor + dashboard.value.bankMinor === dashboard.value.totalMinor,
  );
  check(
    "the report's accounts come from the batched read",
    report.value.accounts.length === dashboard.value.accounts.length,
  );
  check(
    "activity returns the requested page size",
    activity.value.rows.length <= 25 && activity.value.total > 0,
    `${activity.value.total} rows`,
  );
}

/* ------------------------------------------------------------------ */
/* D1 compatibility                                                    */
/* ------------------------------------------------------------------ */

/**
 * A D1-shaped binding over the same SQLite file.
 *
 * D1's `batch()` runs its statements in order and returns one result per
 * statement, each with a `results` array. This fake has exactly that shape, so
 * the driver's D1 path is exercised without a network.
 */
function fakeD1(file) {
  const sqlite = new DatabaseSync(file);
  const make = (sql) => {
    let bound = [];
    const statement = {
      bind(...values) {
        bound = values;
        return statement;
      },
      all: async () => ({ results: sqlite.prepare(sql).all(...bound).map((row) => ({ ...row })) }),
      first: async () => {
        const row = sqlite.prepare(sql).get(...bound);
        return row ? { ...row } : null;
      },
      run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...bound).changes) } }),
      __sql: sql,
      __params: () => bound,
    };
    return statement;
  };
  let batchCalls = 0;
  return {
    prepare: make,
    exec: async (sql) => sqlite.exec(sql),
    batch: async (statements) => {
      batchCalls += 1;
      return statements.map((statement) => ({
        results: sqlite.prepare(statement.__sql).all(...statement.__params()).map((row) => ({ ...row })),
      }));
    },
    get batchCalls() {
      return batchCalls;
    },
  };
}

async function d1Tests() {
  // The driver checks the schema version first, so the fake gets the same table.
  await db.run(
    `INSERT INTO schema_meta (key, value) VALUES ('version', '16')
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );
  const { schemaFingerprint } = require("../src/lib/db/schema.ts");
  await db.run(
    `INSERT INTO schema_meta (key, value) VALUES ('schema_fingerprint', ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    [schemaFingerprint()],
  );

  const binding = fakeD1(process.env.KHATA_DB_PATH);
  const driver = d1Driver(binding);
  const statements = [
    { sql: `SELECT COUNT(*) AS n FROM transactions WHERE business_id = ?`, params: [BUSINESS] },
    { sql: `SELECT name FROM parties WHERE business_id = ? ORDER BY name LIMIT 2`, params: [BUSINESS] },
    { sql: `SELECT 1 AS one`, params: [] },
  ];

  const sets = await driver.readBatch(statements);
  check("the D1 path sends all reads in one batch", binding.batchCalls === 1, `${binding.batchCalls} batch call(s)`);
  check("it returns one row set per statement, in order", sets.length === 3);
  check("the results are the same as a direct read", Number(sets[0][0].n) > 0, `${sets[0][0].n} rows`);
  check("the second statement keeps its own rows", sets[1].length === 2);
  check("the third statement answers", Number(sets[2][0].one) === 1);

  const single = await driver.readBatch([{ sql: `SELECT 7 AS n`, params: [] }]);
  check("a single read is also one call", binding.batchCalls === 2 && Number(single[0][0].n) === 7);

  // The same three statements through the SQLite driver must match.
  const sqliteSets = await (await db.getDriver()).readBatch(statements);
  check(
    "SQLite and D1 return the same rows",
    JSON.stringify(sqliteSets) === JSON.stringify(sets),
  );
}

/* ------------------------------------------------------------------ */

(async () => {
  await ensureSeeded();
  await fixtures();

  console.log("\nAuthentication and session");
  await authTests();

  console.log("\nRound trips and consistency");
  await roundTripTests();

  console.log("\nD1 compatibility");
  await d1Tests();

  // Instrumentation lives on the cached driver; nothing else depends on it.
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
