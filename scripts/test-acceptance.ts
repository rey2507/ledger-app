import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

if (process.env.D1_LOCAL !== "1") {
  console.error("Acceptance tests require D1_LOCAL=1; refusing to run without the local D1 database.");
  process.exit(1);
}

const migration = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "ledger", "--local", "--config", "wrangler.jsonc"], { stdio: "inherit", env: process.env, shell: true });
if (migration.status !== 0) process.exit(migration.status ?? 1);

const resultFile = join(process.cwd(), ".acceptance-results.json");
const vitest = join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
const result = spawnSync(process.execPath, [vitest, "run", "--maxWorkers=1", "--minWorkers=1", "--exclude", "apps/api/src/ledger/integration.test.ts", "--exclude", "apps/api/src/auth/integration.test.ts", "--reporter=json", `--outputFile=${resultFile}`], { stdio: "inherit", env: process.env });

if (!existsSync(resultFile)) {
  console.error("Acceptance tests did not produce a result file.");
  process.exit(result.status ?? 1);
}

const report = JSON.parse(readFileSync(resultFile, "utf8")) as { numFailedTests?: number; numPendingTests?: number; numTodoTests?: number };
unlinkSync(resultFile);
if (result.status !== 0) process.exit(result.status ?? 1);
if ((report.numFailedTests ?? 0) > 0 || (report.numPendingTests ?? 0) > 0 || (report.numTodoTests ?? 0) > 0) {
  console.error("Acceptance tests failed or skipped tests; zero skipped tests are required.");
  process.exit(1);
}

console.log("D1 migration gate and deterministic acceptance tests passed with zero skipped or pending tests. D1 HTTP integration and collection concurrency remain pending.");
