import "server-only";

import { SCHEMA_SQL, schemaColumns, schemaFingerprint } from "./schema";

/**
 * Storage drivers.
 *
 * Khata speaks one dialect (SQLite) through one small interface. Two engines
 * implement it:
 *
 *   sqlite  node:sqlite on a persistent filesystem — local development, the
 *           regression suites, and a Node.js host with a mounted volume.
 *   d1      Cloudflare D1 — the published runtime (Sites / Workers), where
 *           there is no filesystem and no synchronous database.
 *
 * The interface is asynchronous because D1 is. Business code never imports a
 * driver; it imports the helpers in `./index`.
 *
 * Both engines are SQLite, so the schema, triggers, partial indexes and SQL
 * text are identical. Only transaction control and schema bootstrapping differ,
 * and both are handled here.
 */

export type SqlParam = string | number | null | Uint8Array;

export interface Statement {
  sql: string;
  params: SqlParam[];
}

export interface RunResult {
  changes: number;
}

export interface Driver {
  readonly kind: "sqlite" | "d1";
  all<T>(sql: string, params: SqlParam[]): Promise<T[]>;
  one<T>(sql: string, params: SqlParam[]): Promise<T | null>;
  run(sql: string, params: SqlParam[]): Promise<RunResult>;
  exec(sql: string): Promise<void>;
  /** Executes every statement in one atomic unit, in order. */
  batch(statements: Statement[]): Promise<void>;
  /**
   * Runs several independent reads and returns their row sets, in order.
   *
   * This exists to save round trips, not to change any result: every statement
   * is the same SQL with the same parameters. On D1 one `batch()` call sends
   * them all in a single request and evaluates them in one transaction, so the
   * screen waits once instead of once per read. The statements must be
   * independent — nothing here may depend on a value another statement returns.
   */
  readBatch(statements: Statement[]): Promise<Record<string, unknown>[][]>;
}

/** Minimal structural D1 types: no extra dependency, no `any` at the call site. */
interface D1Result<T> {
  results?: T[];
  meta?: { changes?: number };
}

interface D1PreparedStatement {
  bind(...values: SqlParam[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
  exec(sql: string): Promise<unknown>;
}

/**
 * D1 has no `BEGIN`/`COMMIT`: every statement auto-commits and `batch()` is the
 * only way to make several statements one atomic unit. Cloudflare rejects the
 * session-control statements outright, so the driver must not emit them.
 *
 * `journal_mode` is rejected too (SQLITE_AUTH); WAL is managed for us, and
 * foreign keys are always enforced. The schema therefore carries no PRAGMAs.
 */
class D1Driver implements Driver {
  readonly kind = "d1" as const;
  /**
   * Set once the schema is known to exist. Deliberately a plain flag and not a
   * promise: a Worker promise can only be settled in the request that created
   * it, so a long-lived driver must never await an initialisation promise
   * handed down from an earlier request.
   */
  private schemaReady = false;

  constructor(private readonly db: D1DatabaseLike) {}

  private async ensureSchema(): Promise<void> {
    if (this.schemaReady) return;
    await this.initialise();
    this.schemaReady = true;
  }

  /**
   * The version the schema in this build expects.
   *
   * `readVersion()` is the fast path: a Worker isolate is created and destroyed
   * constantly, and re-sending 44 DDL statements on every new isolate is both
   * wasteful and a source of write contention (D1 answers SQLITE_BUSY under
   * concurrent writes, which used to surface as intermittent 503s on the health
   * endpoint). A single indexed read is enough to know the schema is already
   * there.
   */
  // Kept in step with migrate.ts by hand: importing that module here would pull
  // node:fs into the Worker bundle, which is exactly what this driver exists to
  // avoid. A bump in migrate.ts must be mirrored in this string.
  private static readonly SCHEMA_VERSION = "19";

  /**
   * Fingerprint of the schema text this build ships.
   *
   * The version string alone is not enough to know a deployed database is
   * current: v16 gained a table and four columns inside the version that had
   * already shipped, so the stored "16" said "up to date" while the database
   * was missing `parties.city`. Comparing this fingerprint makes such a change
   * impossible to miss, without a second list to keep in step.
   */
  private static readonly SCHEMA_FINGERPRINT = schemaFingerprint();

  private async readStoredSchema(): Promise<{ version: number | null; fingerprint: string | null }> {
    try {
      const result = await this.db
        .prepare(`SELECT key, value FROM schema_meta WHERE key IN ('version', 'schema_fingerprint')`)
        .all<{ key: string; value: string }>();
      const stored = new Map((result.results ?? []).map((row) => [row.key, row.value]));
      const version = stored.get("version");
      return {
        version: version === undefined ? null : Number(version),
        fingerprint: stored.get("schema_fingerprint") ?? null,
      };
    } catch (error) {
      // Only "the table does not exist yet" means "initialise"; anything else
      // (busy, network) must not be mistaken for a reason to replay the DDL.
      const message = error instanceof Error ? error.message : String(error);
      if (/no such table/i.test(message)) return { version: null, fingerprint: null };
      throw error;
    }
  }

  private async initialise(): Promise<void> {
    const stored = await this.readStoredSchema();
    const versionReady =
      stored.version !== null && stored.version >= Number(D1Driver.SCHEMA_VERSION);
    if (versionReady && stored.fingerprint === D1Driver.SCHEMA_FINGERPRINT) return;

    // A table that already existed gets nothing from `CREATE TABLE IF NOT
    // EXISTS`. Add columns first: v18 creates an index on `submission_id`, and
    // that index would fail if the column were still missing when the schema
    // batch ran. A missing table is skipped here and created by the batch below.
    await this.addMissingColumns();

    // D1's `exec()` parses its input line by line, so a multi-line CREATE TABLE
    // or a trigger body cannot be sent as one string. The schema is split into
    // complete statements here and created in a single atomic batch; every
    // object is IF NOT EXISTS, so a replay is harmless if two isolates race.
    await this.db.batch(splitSqlStatements(SCHEMA_SQL).map((sql) => this.db.prepare(sql)));

    await this.db.batch([
      this.db
        // An upsert, not INSERT OR IGNORE: after a schema bump the stored
        // version must actually move, or every isolate would replay the DDL.
        .prepare(
          `INSERT INTO schema_meta (key, value) VALUES ('version', ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .bind(D1Driver.SCHEMA_VERSION),
      this.db
        .prepare(
          `INSERT INTO schema_meta (key, value) VALUES ('schema_fingerprint', ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .bind(D1Driver.SCHEMA_FINGERPRINT),
    ]);
  }

  /**
   * Adds the columns `SCHEMA_SQL` declares that this database does not have.
   *
   * `CREATE TABLE IF NOT EXISTS` never changes an existing table, so without
   * this step a deployed database keeps the shape it was born with. Only the
   * column's own definition is reused, and only for columns that PRAGMA reports
   * as missing, so a replay cannot duplicate or rewrite anything.
   */
  private async addMissingColumns(): Promise<void> {
    const expected = new Map<string, { column: string; definition: string }[]>();
    for (const entry of schemaColumns()) {
      const list = expected.get(entry.table) ?? [];
      list.push({ column: entry.column, definition: entry.definition });
      expected.set(entry.table, list);
    }

    const additions: D1PreparedStatement[] = [];
    for (const [table, columns] of expected) {
      let present: Set<string>;
      try {
        const info = await this.db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
        present = new Set((info.results ?? []).map((row) => row.name));
      } catch {
        // No such table: the CREATE batch above either made it or failed loudly.
        continue;
      }
      // PRAGMA table_info on a missing table returns no rows instead of throwing.
      // Treat that exactly like a missing table; otherwise the first boot would
      // try to ALTER tables that the CREATE batch has not run yet.
      if (present.size === 0) continue;
      for (const column of columns) {
        if (present.has(column.column)) continue;
        additions.push(
          this.db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column.column} ${column.definition}`),
        );
      }
    }

    if (additions.length > 0) await this.db.batch(additions);
  }

  private statement(sql: string, params: SqlParam[]): D1PreparedStatement {
    const prepared = this.db.prepare(sql);
    return params.length ? prepared.bind(...params) : prepared;
  }

  async all<T>(sql: string, params: SqlParam[]): Promise<T[]> {
    await this.ensureSchema();
    const result = await this.statement(sql, params).all<T>();
    return result.results ?? [];
  }

  async one<T>(sql: string, params: SqlParam[]): Promise<T | null> {
    await this.ensureSchema();
    return (await this.statement(sql, params).first<T>()) ?? null;
  }

  async run(sql: string, params: SqlParam[]): Promise<RunResult> {
    await this.ensureSchema();
    const result = await this.statement(sql, params).run();
    return { changes: Number(result.meta?.changes ?? 0) };
  }

  async exec(sql: string): Promise<void> {
    await this.ensureSchema();
    await this.db.exec(sql);
  }

  async batch(statements: Statement[]): Promise<void> {
    await this.ensureSchema();
    if (statements.length === 0) return;
    // One batch() call is one atomic SQLite transaction and counts as a single
    // query against the per-invocation limit.
    await this.db.batch(statements.map((entry) => this.statement(entry.sql, entry.params)));
  }

  async readBatch(statements: Statement[]): Promise<Record<string, unknown>[][]> {
    await this.ensureSchema();
    if (statements.length === 0) return [];
    // D1 evaluates a batch in order inside one transaction, so reads batched
    // here all see the same snapshot. That is stricter than several separate
    // requests, never weaker.
    const results = await this.db.batch(statements.map((entry) => this.statement(entry.sql, entry.params)));
    return results.map((result) => (result as D1Result<Record<string, unknown>>)?.results ?? []);
  }
}

/**
 * Splits a SQL script into complete statements for engines that execute one
 * statement at a time.
 *
 * Trigger bodies are the only reason this is not a plain `split(";")`: a trigger
 * holds its own `;`-terminated statements between BEGIN and END. The earlier
 * version of this function decided a trigger had ended by looking for a line
 * that was exactly `END;`. A trigger written on one line — `BEGIN SELECT ...;
 * END;` — never matched, so everything after it was glued into one statement.
 * On the local SQLite shim `prepare()` runs only the first statement of such a
 * string, which silently skipped whole tables. This version tracks quotes,
 * comments and the trigger keyword itself, so every statement is returned
 * exactly once.
 */
export function splitSqlStatements(script: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: string | null = null;
  let comment = false;
  let trigger = false;
  let word = "";
  let words: string[] = [];
  let lastWord = "";

  const flush = () => {
    const statement = current.trim();
    if (statement.replace(/[\s;]/g, "").length > 0) statements.push(statement);
    current = "";
    trigger = false;
    word = "";
    words = [];
    lastWord = "";
  };

  for (let index = 0; index < script.length; index += 1) {
    const char = script[index];

    if (comment) {
      current += char;
      if (char === "\n") comment = false;
      continue;
    }
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "-" && script[index + 1] === "-") {
      comment = true;
      current += char;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      current += char;
      word = "";
      continue;
    }

    if (/[A-Za-z_]/.test(char)) {
      word += char;
    } else if (word) {
      lastWord = word.toUpperCase();
      words = [...words, lastWord].slice(0, 3);
      // Only a CREATE TRIGGER statement has a body that must not be split.
      if (words[0] === "CREATE" && words[1] === "TRIGGER") trigger = true;
      word = "";
    }

    current += char;

    // A `;` ends the statement — except inside a trigger body, where only the
    // END that closes it does.
    if (char === ";" && (!trigger || lastWord === "END")) flush();
  }

  flush();
  return statements;
}

type SqliteModule = typeof import("node:sqlite");

/**
 * `node:sqlite` is loaded through `process.getBuiltinModule` rather than an
 * import statement. A static (or even dynamic) `import "node:sqlite"` is
 * resolved when the Worker bundle is evaluated, where the module does not
 * exist; asking the Node process for it at runtime keeps the Worker clean and
 * still gives the Node runtime the real module.
 */
function loadSqlite(): SqliteModule {
  const loader = process.getBuiltinModule;
  if (typeof loader !== "function") {
    throw new Error("node:sqlite is unavailable: this runtime has no builtin module loader");
  }
  const sqlite = loader("node:sqlite") as SqliteModule | undefined;
  if (!sqlite?.DatabaseSync) {
    throw new Error("node:sqlite is unavailable in this runtime");
  }
  return sqlite;
}

export interface SqlitePaths {
  dbPath: string;
  dataDir: string;
  uploadDir: string;
  backupDir: string;
}

class SqliteDriver implements Driver {
  readonly kind = "sqlite" as const;

  constructor(private readonly db: import("node:sqlite").DatabaseSync) {}

  async all<T>(sql: string, params: SqlParam[]): Promise<T[]> {
    // node:sqlite returns null-prototype rows; copy them so they can cross the
    // server/client boundary as plain data.
    return (this.db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[]).map(
      (row) => ({ ...row }) as T,
    );
  }

  async one<T>(sql: string, params: SqlParam[]): Promise<T | null> {
    const row = this.db.prepare(sql).get(...(params as never[])) as Record<string, unknown> | undefined;
    return row ? ({ ...row } as T) : null;
  }

  async run(sql: string, params: SqlParam[]): Promise<RunResult> {
    const result = this.db.prepare(sql).run(...(params as never[]));
    return { changes: Number(result.changes) };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async readBatch(statements: Statement[]): Promise<Record<string, unknown>[][]> {
    const rows: Record<string, unknown>[][] = [];
    for (const entry of statements) {
      // Copy the null-prototype rows, exactly as `all()` does, so the caller
      // gets the same shape either way.
      rows.push(
        this.db
          .prepare(entry.sql)
          .all(...(entry.params as never[]))
          .map((row) => ({ ...(row as Record<string, unknown>) })),
      );
    }
    return rows;
  }

  async batch(statements: Statement[]): Promise<void> {
    if (statements.length === 0) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const entry of statements) {
        this.db.prepare(entry.sql).run(...(entry.params as never[]));
      }
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // rollback is best effort; the original error matters more
      }
      throw error;
    }
  }
}

function addMissingSqliteColumns(db: import("node:sqlite").DatabaseSync): void {
  const expected = new Map<string, { column: string; definition: string }[]>();
  for (const entry of schemaColumns()) {
    const list = expected.get(entry.table) ?? [];
    list.push({ column: entry.column, definition: entry.definition });
    expected.set(entry.table, list);
  }

  for (const [table, columns] of expected) {
    const info = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    // A missing table is created by SCHEMA_SQL below; do not ALTER it first.
    if (info.length === 0) continue;
    const present = new Set(info.map((row) => row.name));
    for (const column of columns) {
      if (present.has(column.column)) continue;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column.column} ${column.definition}`);
    }
  }
}

export async function openSqliteDriver(
  paths: SqlitePaths,
  log: (message: string) => void = () => {},
): Promise<Driver> {
  const sqlite = loadSqlite();
  const [{ migrateDatabase }, { SQLITE_PRAGMAS }] = await Promise.all([
    import("./migrate"),
    import("./schema"),
  ]);

  const db = new sqlite.DatabaseSync(paths.dbPath);
  db.exec(SQLITE_PRAGMAS);
  // Existing tables may be a version behind. Add their missing columns before
  // SCHEMA_SQL runs: v18 creates an index on problem_reports.submission_id, and
  // that index must not be evaluated against an un-migrated table.
  addMissingSqliteColumns(db);
  // Tables first (idempotent), then versioned migrations for existing files.
  db.exec(SCHEMA_SQL);
  const migration = migrateDatabase(db, { dbPath: paths.dbPath, backupDir: paths.backupDir, log });
  // The same schema_meta row D1 writes, so /api/health reports one shape.
  db.prepare(`INSERT INTO schema_meta (key, value) VALUES ('version', ?)
              ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run(
    String(migration.to),
  );
  return new SqliteDriver(db);
}

export function d1Driver(binding: D1DatabaseLike): Driver {
  return new D1Driver(binding);
}
