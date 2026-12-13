#!/usr/bin/env node
/**
 * Read-model snapshot for the Phase 1 performance work.
 *
 * Dumps the exact output of every read model the main screens call into one
 * JSON file, so a change to how those reads are executed can be proved not to
 * change a single figure.
 *
 * It uses a fixed, reusable database directory (`KHATA_SNAPSHOT_DIR`), so the
 * "before" and "after" runs read the same rows and the same dates.
 *
 * Usage:
 *   KHATA_SNAPSHOT_DIR=/tmp/khata-snap node qa/phase1-snapshot.cjs out-before.json
 *   KHATA_SNAPSHOT_DIR=/tmp/khata-snap node qa/phase1-snapshot.cjs out-after.json
 *   node qa/phase1-snapshot-compare.cjs out-before.json out-after.json
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const workDir = process.env.KHATA_SNAPSHOT_DIR || "/tmp/khata-phase1-snapshot";
fs.mkdirSync(workDir, { recursive: true });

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
const { getReport, resolveRange } = require("../src/lib/queries/reports.ts");
const { listTransactions } = require("../src/lib/queries/transactions.ts");
const { listParties, partyTotals } = require("../src/lib/queries/parties.ts");
const { getFormOptions } = require("../src/lib/queries/form-options.ts");
const { listAccounts } = require("../src/lib/queries/accounts.ts");
const { getFinancialSummary } = require("../src/lib/finance/summary.ts");
const { listOpenItems, unappliedPayments } = require("../src/lib/queries/outstanding.ts");

const BUSINESS = "biz-kaveri";
const TIMEZONE = "Asia/Kolkata";
const FROM = "2026-11-09";
const TO = "2026-12-08";

/** One read model, with how many statements it needed and how many waits. */
async function capture(name, work) {
  db.resetQueryStats();
  const value = await work();
  return { name, value, queries: db.queryStats().count };
}

function stable(value) {
  return JSON.stringify(value, (key, item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      return Object.fromEntries(Object.keys(item).sort().map((k) => [k, item[k]]));
    }
    return item;
  });
}

(async () => {
  await ensureSeeded();
  const report = {};

  const runs = [
    await capture("dashboard", () => getDashboard(BUSINESS, TIMEZONE)),
    await capture("report30d", () =>
      getReport(BUSINESS, resolveRange({ period: "30d" }, TIMEZONE)),
    ),
    await capture("reportMonth", () =>
      getReport(BUSINESS, resolveRange({ period: "month", anchor: TO }, TIMEZONE)),
    ),
    await capture("transactionsPage1", () => listTransactions(BUSINESS, { page: 1, pageSize: 25 })),
    await capture("transactionsSearch", () =>
      listTransactions(BUSINESS, { q: "UPI", page: 2, pageSize: 25, type: "money_in" }),
    ),
    await capture("customers", () => listParties(BUSINESS, "customer")),
    await capture("suppliers", () => listParties(BUSINESS, "supplier")),
    await capture("accounts", () => listAccounts(BUSINESS, FROM, TO)),
    await capture("summary", () => getFinancialSummary(BUSINESS, FROM, TO)),
    await capture("formOptions", () => getFormOptions(BUSINESS)),
    await capture("openItemsCustomer", () => listOpenItems(BUSINESS, "customer", TO)),
    await capture("openItemsSupplier", () => listOpenItems(BUSINESS, "supplier", TO)),
    await capture("unappliedCustomer", () => unappliedPayments(BUSINESS, "customer")),
  ];

  for (const run of runs) {
    report[run.name] = { queries: run.queries, rows: run.value };
  }

  // partyTotals is a pure function of a list; captured both ways so the
  // duplicate-read change can be proved to return the same numbers.
  const customers = await listParties(BUSINESS, "customer");
  try {
    // After Phase 1 the totals are computed from the list the caller already has.
    report.partyTotalsCustomer = await partyTotals(customers, "customer");
  } catch {
    // Before Phase 1 the function took a business id and read the list again.
    report.partyTotalsCustomer = await partyTotals(BUSINESS, "customer");
  }

  const text = `${JSON.stringify(report, null, 2)}\n`;
  const digest = crypto.createHash("sha256").update(stable(report)).digest("hex");
  const target = path.resolve(process.argv[2] || "snapshot.json");
  fs.writeFileSync(target, text);
  console.log(
    `Wrote ${target} (${Object.keys(report).length} models, sha256 ${digest.slice(0, 16)})`,
  );
  for (const run of runs) {
    console.log(`  ${run.name.padEnd(22)} ${String(run.queries).padStart(3)} statements`);
  }
  process.exitCode = 0;
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
