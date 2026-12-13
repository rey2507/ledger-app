import "server-only";

import fs from "node:fs";
import path from "node:path";
import { backupDir, resolveDbPath as resolveConfiguredDbPath, uploadRoot } from "../config/paths";
import {
  d1Driver,
  openSqliteDriver,
  type D1DatabaseLike,
  type Driver,
  type RunResult,
  type SqlParam,
  type Statement,
} from "./driver";

/**
 * The one port between Khata and its storage engine.
 *
 * Every query in the application goes through `all`, `one`, `run`, `scalar`,
 * `transaction` and `nextRef`. Nothing else knows whether it is talking to
 * `node:sqlite` on a volume or Cloudflare D1.
 *
 * The helpers are asynchronous. That is the price of D1 (a serverless database
 * has no synchronous API), and it is paid once, here, rather than leaking an
 * engine choice into the domain code.
 */

export type { Driver, RunResult, SqlParam, Statement };

declare global {
  /**
   * The opened driver, cached as a value.
   *
   * Never a promise: on Workers a promise belongs to the request that created
   * it, and awaiting one from a later request throws "this promise was created
   * by a request that has since ended". A resolved object has no such owner.
   */
  // eslint-disable-next-line no-var
  var __khataDriver: { key: string; driver: Driver } | undefined;
}

export function resolveDbPath(): string {
  return resolveConfiguredDbPath();
}

export function getDbPath(): string {
  return resolveDbPath();
}

function sqlitePaths() {
  const dbPath = resolveDbPath();
  return {
    dbPath,
    dataDir: path.dirname(dbPath),
    uploadDir: uploadRoot(),
    backupDir: backupDir(),
  };
}

/**
 * The D1 binding is only reachable through the OpenNext context, which exists
 * inside a request on Workers. Under `next start` / `next dev` the call throws,
 * and that is the signal to use the SQLite driver instead.
 */
async function d1Binding(): Promise<D1DatabaseLike | null> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const context = await getCloudflareContext({ async: true });
    const binding = (context?.env as Record<string, unknown> | undefined)?.DB;
    return (binding as D1DatabaseLike | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether this runtime actually has `node:sqlite`.
 *
 * A development `.env` that says KHATA_DB=sqlite must not be able to force the
 * SQLite driver inside a Worker, where the module does not exist: the binding is
 * the stronger signal. This is what keeps local configuration from breaking a
 * published deployment.
 */
function sqliteAvailable(): boolean {
  const loader = process.getBuiltinModule;
  if (typeof loader !== "function") return false;
  try {
    return !!loader("node:sqlite");
  } catch {
    return false;
  }
}

async function createDriver(): Promise<Driver> {
  const preference = process.env.KHATA_DB?.trim().toLowerCase();

  if (preference === "sqlite" && sqliteAvailable()) {
    return openSqliteDriver(sqlitePaths(), (message) => console.log(message));
  }

  const binding = await d1Binding();
  if (binding) return d1Driver(binding);

  if (preference === "sqlite" && !sqliteAvailable()) {
    throw new Error(
      "KHATA_DB=sqlite was requested but node:sqlite is not available in this runtime",
    );
  }

  if (preference === "d1") {
    throw new Error("KHATA_DB=d1 was requested but no DB binding is available in this runtime");
  }

  const paths = sqlitePaths();
  // Both roots come from configuration: on a hosted deployment they resolve to
  // the mounted volume, never to the directory the build was unpacked into.
  fs.mkdirSync(paths.uploadDir, { recursive: true });
  fs.mkdirSync(paths.dataDir, { recursive: true });
  return openSqliteDriver(paths, (message) => console.log(message));
}

export async function getDriver(): Promise<Driver> {
  const key = `${process.env.KHATA_DB ?? "auto"}|${resolveDbPath()}`;
  const cached = globalThis.__khataDriver;
  if (cached && cached.key === key) return cached.driver;
  // Only the finished driver is stored. Concurrent first requests each open
  // their own handle, which is harmless and keeps every promise inside the
  // request that awaits it.
  const driver = await createDriver();
  globalThis.__khataDriver = { key, driver };
  return driver;
}

/** Which engine this process is actually using. Resolves it if necessary. */
export async function driverKind(): Promise<"sqlite" | "d1"> {
  return (await getDriver()).kind;
}

/** Drops the cached handle. Used by the test harness when it repoints storage. */
export function resetDriver(): void {
  globalThis.__khataDriver = undefined;
}

// ---------------------------------------------------------------------------
// Write batches
//
// A posting is several statements that must all land or none of them. SQLite
// offers BEGIN/COMMIT; D1 offers only `batch()`. Both are exposed as one
// primitive: a synchronous callback that queues statements, executed atomically
// afterwards.
//
// Reads are refused inside a batch on purpose. On D1 the queued statements have
// not run yet, so a read would silently see stale data; failing loudly keeps
// that mistake from becoming a financial bug. Every workflow in Khata reads
// first, then writes, so this is not a limitation in practice.
// ---------------------------------------------------------------------------

let recorder: Statement[] | null = null;

// ---------------------------------------------------------------------------
// Query accounting (opt-in)
//
// `KHATA_DB_TRACE=1` makes the process keep a count and a running total of
// statement time. The performance harness uses it to compare a read model before
// and after a change; with the flag off it costs one boolean per call and
// nothing is ever written to a response or a log.
// ---------------------------------------------------------------------------

let tracedQueries = 0;
let tracedMs = 0;

export function resetQueryStats(): void {
  tracedQueries = 0;
  tracedMs = 0;
}

export function queryStats(): { count: number; ms: number } {
  return { count: tracedQueries, ms: Math.round(tracedMs * 100) / 100 };
}

function tracing(): boolean {
  return process.env.KHATA_DB_TRACE === "1";
}

async function accounted<T>(work: () => Promise<T>): Promise<T> {
  if (!tracing()) return work();
  const started = performance.now();
  try {
    return await work();
  } finally {
    tracedQueries += 1;
    tracedMs += performance.now() - started;
  }
}

export function inWriteBatch(): boolean {
  return recorder !== null;
}

/**
 * Queues a statement, and refuses to run outside a write batch.
 *
 * Used by helpers that are only ever called from inside a posting, so a missing
 * `await` can never turn an atomic write into a floating one.
 */
export function queueRun(sql: string, params: SqlParam[] = []): void {
  if (!recorder) throw new Error("queueRun() must be called inside a write batch");
  recorder.push({ sql, params });
}

export async function transaction<T>(fn: () => T): Promise<T> {
  if (recorder) throw new Error("nested transactions are not supported");
  const statements: Statement[] = [];
  recorder = statements;

  let result: T;
  try {
    result = fn();
    if (result && typeof (result as { then?: unknown }).then === "function") {
      throw new Error("a transaction callback must be synchronous");
    }
  } finally {
    // A throw before the batch runs leaves nothing written: the statements were
    // only ever queued.
    recorder = null;
  }

  const driver = await getDriver();
  await accounted(() => driver.batch(statements));
  return result;
}

export function all<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
  if (recorder) {
    throw new Error("all() cannot run inside a write batch: the batch has not executed yet");
  }
  return accounted(() => getDriver().then((driver) => driver.all<T>(sql, params)));
}

export function one<T = Record<string, unknown>>(
  sql: string,
  params: SqlParam[] = [],
): Promise<T | null> {
  if (recorder) {
    throw new Error("one() cannot run inside a write batch: the batch has not executed yet");
  }
  return accounted(() => getDriver().then((driver) => driver.one<T>(sql, params)));
}

/** One read: a statement and its parameters, with no result type yet. */
export interface ReadQuery {
  sql: string;
  params?: SqlParam[];
}

/**
 * Runs a group of independent reads and returns one row set per name.
 *
 * This is the one place the application spends a round trip deliberately. On
 * D1 each separate `all()` is its own request to the database, and a screen
 * that needs ten unrelated facts paid ten times for the distance. A D1
 * `batch()` sends all of them together, in one transaction, in one request.
 *
 * Rules for callers:
 *   - the reads must be independent; none may use another's result;
 *   - every statement is the same SQL and the same parameters as before, so
 *     the rows are identical to the separate calls;
 *   - a read that needs an earlier result stays a separate call. Batching a
 *     dependent statement would run it against a row set that does not exist
 *     yet, which is why `readQueries()` takes a plain, already-built map.
 */
export async function readQueries<T extends Record<string, ReadQuery>>(
  queries: T,
): Promise<{ [K in keyof T]: Record<string, unknown>[] }> {
  if (recorder) {
    throw new Error("readQueries() cannot run inside a write batch: the batch has not executed yet");
  }

  const names = Object.keys(queries) as (keyof T)[];
  const result = {} as { [K in keyof T]: Record<string, unknown>[] };
  if (names.length === 0) return result;

  const statements: Statement[] = names.map((name) => ({
    sql: queries[name].sql,
    params: queries[name].params ?? [],
  }));

  const sets = await accounted(() =>
    getDriver().then((driver) => driver.readBatch(statements)),
  );
  names.forEach((name, index) => {
    result[name] = sets[index] ?? [];
  });
  return result;
}

/**
 * Queues inside a transaction, executes otherwise.
 *
 * Not `async`, so the queue push happens synchronously even when a caller does
 * not await it — which is exactly what the event writers inside a transaction
 * rely on.
 */
export function run(sql: string, params: SqlParam[] = []): Promise<RunResult> {
  if (recorder) {
    recorder.push({ sql, params });
    return Promise.resolve({ changes: 0 });
  }
  return accounted(() => getDriver().then((driver) => driver.run(sql, params)));
}

export async function scalar<T = number>(sql: string, params: SqlParam[] = []): Promise<T> {
  const row = await one<Record<string, unknown>>(sql, params);
  if (!row) return 0 as unknown as T;
  const values = Object.values(row);
  return (values[0] ?? 0) as T;
}

/**
 * Allocates the next human-facing reference for a period.
 *
 * One guarded upsert, so two concurrent postings can never receive the same
 * number. It runs outside the posting batch: if the batch then fails, the
 * counter has advanced and the number is skipped. A gap is preferable to a
 * duplicate — and it is the only correctness-preserving option on D1, where a
 * value cannot be read back from the middle of a batch.
 */
export async function nextRef(businessId: string, period: string): Promise<string> {
  if (recorder) throw new Error("nextRef() must run before the write batch, not inside it");
  const row = await one<{ value: number }>(
    `INSERT INTO counters (business_id, scope, period, value) VALUES (?, 'transaction', ?, 1)
     ON CONFLICT (business_id, scope, period) DO UPDATE SET value = value + 1
     RETURNING value`,
    [businessId, period],
  );
  const next = Number(row?.value ?? 1);
  return `TXN-${period}-${String(next).padStart(4, "0")}`;
}

/** Opens the database (and, on an empty volume, its schema) without reading data. */
export async function ping(): Promise<void> {
  await scalar("SELECT 1 AS ok");
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(): string {
  return crypto.randomUUID();
}
