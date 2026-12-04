import { SCHEMA_SQL } from "./schema";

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
  private static readonly SCHEMA_VERSION = "8";

  private async readVersion(): Promise<number | null> {
    try {
      const row = await this.db
        .prepare(`SELECT value FROM schema_meta WHERE key = 'version'`)
        .first<{ value: string }>();
      return row?.value === undefined ? null : Number(row.value);
    } catch (error) {
      // Only "the table does not exist yet" means "initialise"; anything else
      // (busy, network) must not be mistaken for a reason to replay the DDL.
      const message = error instanceof Error ? error.message : String(error);
      if (/no such table/i.test(message)) return null;
      throw error;
    }
  }

  private async initialise(): Promise<void> {
    const version = await this.readVersion();
    if (version !== null && version >= Number(D1Driver.SCHEMA_VERSION)) return;

    // D1's `exec()` parses its input line by line, so a multi-line CREATE TABLE
    // or a trigger body cannot be sent as one string. The schema is split into
    // complete statements here and created in a single atomic batch; every
    // object is IF NOT EXISTS, so a replay is harmless if two isolates race.
    const statements = splitSqlStatements(SCHEMA_SQL).map((sql) => this.db.prepare(sql));
    statements.push(
      this.db
        // An upsert, not INSERT OR IGNORE: after a schema bump the stored
        // version must actually move, or every isolate would replay the DDL.
        .prepare(
          `INSERT INTO schema_meta (key, value) VALUES ('version', ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .bind(D1Driver.SCHEMA_VERSION),
    );
    await this.db.batch(statements);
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
}

/**
 * Splits a SQL script into complete statements for engines that execute one
 * statement at a time.
 *
 * Trigger bodies are the only reason this is not a plain `split(";")`: a trigger
 * contains its own `;`-terminated statements between BEGIN and END, and splitting
 * there would produce invalid SQL.
 */
export function splitSqlStatements(script: string): string[] {
  const statements: string[] = [];
  let buffer: string[] = [];
  let inTrigger = false;

  const flush = () => {
    const statement = buffer.join("\n").trim();
    if (statement.replace(/[\s;]/g, "").length > 0) statements.push(statement);
    buffer = [];
  };

  for (const raw of script.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("--")) continue;
    buffer.push(raw);

    const upper = line.toUpperCase();
    if (upper.startsWith("CREATE TRIGGER")) inTrigger = true;

    if (inTrigger) {
      if (upper === "END;") {
        flush();
        inTrigger = false;
      }
    } else if (line.endsWith(";")) {
      flush();
    }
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
