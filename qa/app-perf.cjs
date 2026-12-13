#!/usr/bin/env node
/**
 * Read-model performance harness for the everyday screens.
 *
 * It builds a temporary SQLite ledger with the demo workspace, copies its
 * postings until the books hold roughly four thousand entries (about a year of
 * a busy counter), then times the exact functions the home screen and the
 * activity screen call. Query counts come from the opt-in `KHATA_DB_TRACE`
 * counter in `src/lib/db`, so a change that adds work is visible even when the
 * laptop is fast enough to hide it.
 *
 * Nothing is written outside the temp directory, and no network is used.
 *
 * Usage: node qa/app-perf.cjs [--json]
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-perf-"));
process.env.KHATA_DB = "sqlite";
process.env.KHATA_DB_PATH = path.join(workDir, "ledger.db");
process.env.KHATA_DATA_DIR = workDir;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");
process.env.KHATA_BACKUP_DIR = path.join(workDir, "backups");
process.env.KHATA_DB_TRACE = "1";
process.env.NEXT_TELEMETRY_DISABLED = "1";
delete process.env.NODE_ENV;

require("./lib/ts-hook.cjs");
const db = require("../src/lib/db/index.ts");
const { ensureSeeded } = require("../src/lib/seed.ts");
const { getDashboard } = require("../src/lib/queries/dashboard.ts");
const { listTransactions } = require("../src/lib/queries/transactions.ts");
const { listParties } = require("../src/lib/queries/parties.ts");
const { listOpenItems, unappliedPayments } = require("../src/lib/queries/outstanding.ts");
const { listAccounts } = require("../src/lib/queries/accounts.ts");
const { getFinancialSummary } = require("../src/lib/finance/summary.ts");
const { trustBreakdown } = require("../src/lib/verification.ts");

const BUSINESS = "biz-kaveri";
const TIMEZONE = "Asia/Kolkata";
const COPIES = Number(process.env.KHATA_PERF_COPIES ?? 40);
const ITERATIONS = Number(process.env.KHATA_PERF_ITERATIONS ?? 7);

/** Copies every posted entry (and its journal lines) into the same books. */
async function amplify() {
  const base = await db.scalar(
    `SELECT COUNT(*) FROM transactions WHERE business_id = ? AND status = 'posted'`,
    [BUSINESS],
  );
  for (let copy = 1; copy <= COPIES; copy += 1) {
    const suffix = `-c${copy}`;
    // Spread the copies over the last three weeks so the 30-day window the home
    // screen reads is as full as a busy shop's would be.
    const shift = `-${copy % 20} days`;
    await db.run(
      `INSERT INTO transactions (
         id, business_id, ref, type, occurred_at, business_date, amount_minor, currency,
         description, notes, party_id, category_id, method, account_id, counter_account_id,
         reference_no, status, verification_status, verification_source, verification_authority,
         evidence_ref, due_date, verified_at, verified_by, reverses_id, reversed_by_id,
         created_by, created_at, updated_at)
       SELECT t.id || ?, t.business_id, t.ref || ?, t.type, t.occurred_at,
              date(t.business_date, ?), t.amount_minor, t.currency, t.description, t.notes,
              t.party_id, t.category_id, t.method, t.account_id, t.counter_account_id,
              t.reference_no, t.status, t.verification_status, t.verification_source,
              t.verification_authority, t.evidence_ref, t.due_date, t.verified_at, t.verified_by,
              NULL, NULL, t.created_by, t.created_at, t.updated_at
       FROM transactions t
       WHERE t.business_id = ? AND t.status = 'posted' AND t.id NOT LIKE '%-c%'`,
      [suffix, suffix, shift, BUSINESS],
    );
    await db.run(
      `INSERT INTO journal_lines (id, business_id, transaction_id, ledger_account_id, debit_minor, credit_minor, memo, created_at)
       SELECT jl.id || ?, jl.business_id, jl.transaction_id || ?, jl.ledger_account_id,
              jl.debit_minor, jl.credit_minor, jl.memo, jl.created_at
       FROM journal_lines jl
       JOIN transactions t ON t.id = jl.transaction_id
       WHERE t.business_id = ? AND t.status = 'posted' AND t.id NOT LIKE '%-c%'`,
      [suffix, suffix, BUSINESS],
    );
  }
  const total = await db.scalar(`SELECT COUNT(*) FROM transactions WHERE business_id = ?`, [
    BUSINESS,
  ]);
  const lines = await db.scalar(`SELECT COUNT(*) FROM journal_lines WHERE business_id = ?`, [
    BUSINESS,
  ]);
  return { base, total: Number(total), lines: Number(lines) };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Runs one read model repeatedly and records wall time and statements. */
async function measure(name, work) {
  const times = [];
  const counts = [];
  for (let index = 0; index < ITERATIONS; index += 1) {
    db.resetQueryStats();
    const started = process.hrtime.bigint();
    await work();
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
    times.push(elapsed);
    counts.push(db.queryStats().count);
  }
  return {
    name,
    medianMs: Number(median(times).toFixed(2)),
    p90Ms: Number([...times].sort((a, b) => a - b)[Math.floor(times.length * 0.9)].toFixed(2)),
    queries: counts[counts.length - 1],
    endToEnd: times.some((time) => time > median(times) * 3),
  };
}

(async () => {
  await ensureSeeded();
  const volume = await amplify();

  const results = [];
  results.push(
    await measure("home: getDashboard", () => getDashboard(BUSINESS, TIMEZONE)),
  );
  results.push(
    await measure("activity: listTransactions (page 1)", () =>
      listTransactions(BUSINESS, { page: 1, pageSize: 25 }),
    ),
  );
  results.push(
    await measure("people: listParties (customers)", () => listParties(BUSINESS, "customer")),
  );
  results.push(
    await measure("bills: listOpenItems (customers)", () =>
      listOpenItems(BUSINESS, "customer", "2026-12-08"),
    ),
  );
  results.push(
    await measure("home part: getFinancialSummary", () =>
      getFinancialSummary(BUSINESS, "2026-11-09", "2026-12-08"),
    ),
  );
  results.push(
    await measure("home part: listAccounts", () => listAccounts(BUSINESS, "2026-11-09", "2026-12-08")),
  );
  results.push(
    await measure("home part: unappliedPayments", () => unappliedPayments(BUSINESS, "customer")),
  );
  results.push(
    await measure("home part: trustBreakdown", () =>
      trustBreakdown(BUSINESS, "2026-11-09", "2026-12-08"),
    ),
  );

  const report = {
    measuredAt: new Date().toISOString(),
    dataset: { postings: volume.total, journalLines: volume.lines, copies: COPIES },
    runs: results.map(({ name, medianMs, p90Ms, queries }) => ({ name, medianMs, p90Ms, queries })),
  };

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `Dataset: ${volume.total} postings, ${volume.lines} journal lines (median of ${ITERATIONS} runs)`,
    );
    for (const run of results) {
      console.log(
        `  ${run.name.padEnd(34)} ${String(run.medianMs).padStart(8)} ms  p90 ${String(run.p90Ms).padStart(7)} ms  ${String(run.queries).padStart(3)} statements`,
      );
    }
  }
  fs.writeFileSync(path.join(workDir, "perf.json"), `${JSON.stringify(report, null, 2)}\n`);
  // No process.exit(): it can drop buffered stdout when the output is piped.
  process.exitCode = 0;
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
