#!/usr/bin/env node
/**
 * A measured benchmark for the two performance changes in this upgrade.
 *
 * 1. The statement-handle discovery query, with and without the v11 index, on
 *    identical data in the same process. This is the query the UPI setup screen
 *    runs, and the index is the only change that touches it.
 * 2. The client JavaScript shipped by the production build, read from
 *    `.next/static`. Not a synthetic number: it is what the browser downloads.
 *
 * No private data is used: the benchmark builds its own database in a temp
 * directory.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "perf-bench-"));

const tsc = path.join(root, "node_modules", ".bin", "tsc");
execFileSync(
  fs.existsSync(tsc) ? tsc : "npx",
  [
    "src/lib/db/schema.ts",
    "--outDir",
    outDir,
    "--rootDir",
    "src/lib",
    "--module",
    "commonjs",
    "--target",
    "ES2022",
    "--moduleResolution",
    "node",
    "--skipLibCheck",
    "--types",
    "node",
  ],
  { cwd: root, stdio: "pipe" },
);
const require = createRequire(import.meta.url);
const { SCHEMA_SQL } = require(path.join(outDir, "db/schema.js"));

const db = new DatabaseSync(path.join(outDir, "bench.db"));
db.exec("PRAGMA journal_mode = WAL");
db.exec(SCHEMA_SQL);

const at = new Date().toISOString();
const insert = (table, columns, rows) => {
  const placeholders = columns.map(() => "?").join(",");
  const statement = db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${placeholders})`);
  db.exec("BEGIN");
  for (const row of rows) statement.run(...row);
  db.exec("COMMIT");
};

insert("business", ["id", "name", "currency", "locale", "timezone", "created_at", "updated_at"], [
  ["b1", "Bench shop", "INR", "en", "Asia/Kolkata", at, at],
]);
insert(
  "ledger_accounts",
  ["id", "business_id", "code", "name", "kind", "is_system", "created_at"],
  [["la1", "b1", "AST-BANK", "Bank", "asset", 1, at]],
);
insert(
  "financial_accounts",
  [
    "id", "business_id", "ledger_account_id", "name", "kind",
    "opening_balance_minor", "is_archived", "sort_order", "created_at", "updated_at",
  ],
  [["fa1", "b1", "la1", "Bank", "bank", 0, 0, 1, at, at]],
);
insert(
  "statement_imports",
  [
    "id", "business_id", "account_id", "filename", "format", "content_sha256",
    "row_count", "imported_count", "duplicate_count", "skipped_count", "created_at", "created_by",
  ],
  [["imp1", "b1", "fa1", "bench.csv", "csv", "hash", 20000, 20000, 0, 0, at, "u1"]],
);

const LINE_COUNT = 100000;
const VPA_COUNT = 20000;
const lines = [];
for (let index = 0; index < LINE_COUNT; index += 1) {
  const vpa = `party${index % VPA_COUNT}@okhdfcbank`;
  lines.push([
    `line${index}`,
    "b1",
    "imp1",
    index + 1,
    "2026-04-01",
    `paid ${vpa}`,
    1000,
    "credit",
    "upi",
    vpa,
    `hash${index}`,
    "unmatched",
    at,
  ]);
}
insert(
  "statement_lines",
  [
    "id", "business_id", "statement_id", "line_no", "value_date", "narration",
    "amount_minor", "direction", "method", "counterparty_vpa", "line_hash", "status", "created_at",
  ],
  lines,
);

const QUERY = `SELECT counterparty_vpa AS upi_id, COUNT(*) AS seen_in, MAX(value_date) AS last_seen
  FROM statement_lines
  WHERE business_id = ? AND counterparty_vpa IS NOT NULL AND counterparty_vpa <> ''
  GROUP BY counterparty_vpa
  ORDER BY seen_in DESC, last_seen DESC
  LIMIT 40`;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function measure(label, iterations = 25) {
  const statement = db.prepare(QUERY);
  // Warm the page cache so the comparison is about the index, not first reads.
  for (let index = 0; index < 3; index += 1) statement.all("b1");
  const samples = [];
  for (let index = 0; index < iterations; index += 1) {
    const start = process.hrtime.bigint();
    const rows = statement.all("b1");
    const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
    samples.push(elapsed);
    if (index === 0) console.log(`  ${label}: ${rows.length} groups`);
  }
  return median(samples);
}

const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("b1").map((row) => row.detail).join("; ");

console.log(`Benchmark database: ${LINE_COUNT} statement lines, ${VPA_COUNT} distinct UPI handles.`);

db.exec("DROP INDEX IF EXISTS idx_statement_lines_vpa");
const withoutIndex = measure("without index");
const planWithout = plan(QUERY);

db.exec(`CREATE INDEX IF NOT EXISTS idx_statement_lines_vpa
  ON statement_lines(business_id, counterparty_vpa)
  WHERE counterparty_vpa IS NOT NULL`);
const withIndex = measure("with index");
const planWith = plan(QUERY);

const delta = withoutIndex - withIndex;
const improvement = withoutIndex > 0 ? (delta / withoutIndex) * 100 : 0;

const result = {
  measuredAt: new Date().toISOString(),
  dataset: { statementLines: LINE_COUNT, distinctVpas: VPA_COUNT },
  discoveryQuery: {
    withoutIndexMs: Number(withoutIndex.toFixed(2)),
    withIndexMs: Number(withIndex.toFixed(2)),
    improvementPercent: Number(improvement.toFixed(1)),
    planWithout,
    planWith,
  },
};
fs.writeFileSync(path.join(here, "perf-results.json"), `${JSON.stringify(result, null, 2)}\n`);

console.log(`\nDiscovery query (median of 25 runs)`);
console.log(`  before  ${withoutIndex.toFixed(2)} ms  ${planWithout}`);
console.log(`  after   ${withIndex.toFixed(2)} ms  ${planWith}`);
console.log(`  change  ${improvement.toFixed(1)}% ${delta >= 0 ? "faster" : "slower"}`);

/* Production JavaScript actually shipped, when a build exists. */
const staticDir = path.join(root, ".next", "static");
if (fs.existsSync(staticDir)) {
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const target = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(target) : [target];
    });
  const files = walk(staticDir).filter((file) => file.endsWith(".js"));
  const total = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
  result.clientJavaScript = { files: files.length, totalBytes: total, totalKb: Number((total / 1024).toFixed(1)) };
  fs.writeFileSync(path.join(here, "perf-results.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\nClient JavaScript: ${files.length} files, ${(total / 1024).toFixed(1)} KB`);
}

db.close();
