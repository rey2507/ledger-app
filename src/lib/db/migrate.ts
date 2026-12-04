import type { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { SCHEMA_SQL } from "./schema";

/**
 * Schema migrations.
 *
 * The application used to run `CREATE TABLE IF NOT EXISTS` on every boot, which
 * cannot add columns or backfill data. From here on the shape of the database is
 * versioned with `PRAGMA user_version`, and every step is additive: no column is
 * dropped, no row is deleted, no amount is rewritten.
 *
 * Before the first migration that changes structure on a populated database, the
 * file is copied with SQLite's own `VACUUM INTO`, which is consistent even while
 * WAL is in use. The backup path is printed and returned so it can be restored.
 */
export const SCHEMA_VERSION = 8;

export interface MigrationResult {
  from: number;
  to: number;
  backupPath: string | null;
  applied: string[];
}

interface MigrateOptions {
  dbPath: string;
  backupDir: string;
  log?: (message: string) => void;
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function backup(db: DatabaseSync, options: MigrateOptions): string {
  fs.mkdirSync(options.backupDir, { recursive: true });
  const target = path.join(options.backupDir, `ledger-pre-v${SCHEMA_VERSION}-${stamp()}.db`);
  const escaped = target.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
  return target;
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some((row) => row.name === column);
}

/**
 * v1 — identity and tenancy.
 *
 * - `business_members` is the only source of truth for who may open which books.
 * - `sessions` makes sign-in state revocable server-side.
 * - `users.password_hash` holds the scrypt record.
 * - Triggers enforce tenant integrity at the database level, where SQLite has no
 *   row-level security to lean on.
 */
function applyV1(db: DatabaseSync, applied: string[]): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS business_members (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner','admin','accountant','viewer')),
      created_at TEXT NOT NULL,
      UNIQUE (business_id, user_id)
    );
  `);
  applied.push("create table business_members");

  db.exec(`CREATE INDEX IF NOT EXISTS idx_members_user ON business_members(user_id);`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_members_business ON business_members(business_id);`);

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      active_business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      user_agent TEXT,
      ip TEXT,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
  `);
  applied.push("create table sessions");
  db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);`);

  if (!hasColumn(db, "users", "password_hash")) {
    db.exec(`ALTER TABLE users ADD COLUMN password_hash TEXT;`);
    applied.push("alter table users add column password_hash");
  }

  // A journal line can never belong to a different business than its entry.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_journal_lines_tenant_insert
    BEFORE INSERT ON journal_lines
    FOR EACH ROW
    WHEN NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.transaction_id)
    BEGIN
      SELECT RAISE(ABORT, 'journal line business_id does not match its transaction');
    END;
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_attachments_tenant_insert
    BEFORE INSERT ON attachments
    FOR EACH ROW
    WHEN NEW.transaction_id IS NOT NULL
      AND NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.transaction_id)
    BEGIN
      SELECT RAISE(ABORT, 'attachment business_id does not match its transaction');
    END;
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_parties_ledger_tenant_insert
    BEFORE INSERT ON parties
    FOR EACH ROW
    WHEN NEW.business_id <> (SELECT business_id FROM ledger_accounts WHERE id = NEW.ledger_account_id)
    BEGIN
      SELECT RAISE(ABORT, 'party business_id does not match its ledger account');
    END;
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_financial_accounts_ledger_tenant_insert
    BEFORE INSERT ON financial_accounts
    FOR EACH ROW
    WHEN NEW.business_id <> (SELECT business_id FROM ledger_accounts WHERE id = NEW.ledger_account_id)
    BEGIN
      SELECT RAISE(ABORT, 'account business_id does not match its ledger account');
    END;
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_categories_ledger_tenant_insert
    BEFORE INSERT ON categories
    FOR EACH ROW
    WHEN NEW.business_id <> (SELECT business_id FROM ledger_accounts WHERE id = NEW.ledger_account_id)
    BEGIN
      SELECT RAISE(ABORT, 'category business_id does not match its ledger account');
    END;
  `);

  // A record cannot be moved to another business after it is written.
  for (const table of [
    "transactions",
    "journal_lines",
    "parties",
    "financial_accounts",
    "categories",
    "attachments",
    "audit_events",
    "verification_events",
  ]) {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_${table}_tenant_immutable
      BEFORE UPDATE OF business_id ON ${table}
      FOR EACH ROW
      WHEN NEW.business_id <> OLD.business_id
      BEGIN
        SELECT RAISE(ABORT, 'business_id is immutable');
      END;
    `);
  }
  applied.push("create tenant integrity triggers");

  // Backfill: with a single business in the database, every pre-existing account
  // belongs to it unambiguously. With more than one, an account with no
  // membership is left unassociated rather than guessed.
  const businessCount = Number(
    (db.prepare(`SELECT COUNT(*) AS n FROM business`).get() as { n: number }).n,
  );
  if (businessCount === 1) {
    const result = db
      .prepare(
        `INSERT OR IGNORE INTO business_members (id, business_id, user_id, role, created_at)
         SELECT lower(hex(randomblob(16))), b.id, u.id,
                CASE WHEN u.role IN ('owner','admin','accountant','viewer') THEN u.role ELSE 'owner' END,
                ?
         FROM business b CROSS JOIN users u
         WHERE NOT EXISTS (
           SELECT 1 FROM business_members m WHERE m.business_id = b.id AND m.user_id = u.id
         )`,
      )
      .run(new Date().toISOString());
    if (Number(result.changes) > 0) {
      applied.push(`backfill business_members (+${Number(result.changes)})`);
    }
  } else if (businessCount > 1) {
    applied.push(
      "skip automatic membership backfill: more than one business exists and users have no business column",
    );
  }
}

/**
 * v2 — financial correctness foundations.
 *
 * Additive only: two columns and three tables. No amount, posting line or
 * business date is rewritten. The one data change is a reclassification of
 * verification claims that had no evidence behind them, and every row touched
 * leaves a verification event and an audit event behind, so the original
 * claim remains readable.
 */
function applyV2(db: DatabaseSync, applied: string[]): void {
  if (!hasColumn(db, "transactions", "verification_authority")) {
    db.exec(
      `ALTER TABLE transactions ADD COLUMN verification_authority TEXT NOT NULL DEFAULT 'none'`,
    );
    applied.push("alter table transactions add column verification_authority");
  }
  if (!hasColumn(db, "transactions", "due_date")) {
    db.exec(`ALTER TABLE transactions ADD COLUMN due_date TEXT`);
    applied.push("alter table transactions add column due_date");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS party_aliases (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES business(id),
      party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
      alias TEXT NOT NULL,
      normalized_alias TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by TEXT,
      UNIQUE (business_id, normalized_alias)
    );
    CREATE INDEX IF NOT EXISTS idx_party_aliases_party ON party_aliases(party_id);

    CREATE TABLE IF NOT EXISTS verification_evidence (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES business(id),
      transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      evidence_type TEXT NOT NULL,
      authority TEXT NOT NULL CHECK (authority IN ('declared','documentary','authoritative')),
      reference TEXT,
      statement_id TEXT,
      statement_line_ref TEXT,
      amount_minor INTEGER,
      captured_at TEXT NOT NULL,
      captured_by TEXT NOT NULL,
      note TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_evidence_statement_line
      ON verification_evidence(business_id, evidence_type, statement_line_ref)
      WHERE statement_line_ref IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_evidence_transaction ON verification_evidence(transaction_id);

    CREATE TABLE IF NOT EXISTS payment_allocations (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES business(id),
      payment_transaction_id TEXT NOT NULL REFERENCES transactions(id),
      invoice_transaction_id TEXT NOT NULL REFERENCES transactions(id),
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      note TEXT,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      reversed_at TEXT,
      reversed_by TEXT,
      reversal_note TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_allocations_payment ON payment_allocations(payment_transaction_id);
    CREATE INDEX IF NOT EXISTS idx_allocations_invoice ON payment_allocations(invoice_transaction_id);
  `);
  applied.push("create party_aliases, verification_evidence, payment_allocations");

  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_party_aliases_tenant_insert
    BEFORE INSERT ON party_aliases
    FOR EACH ROW
    WHEN NEW.business_id <> (SELECT business_id FROM parties WHERE id = NEW.party_id)
    BEGIN SELECT RAISE(ABORT, 'alias business_id does not match its party'); END;

    CREATE TRIGGER IF NOT EXISTS trg_party_aliases_tenant_immutable
    BEFORE UPDATE OF business_id ON party_aliases
    FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
    BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

    CREATE TRIGGER IF NOT EXISTS trg_evidence_tenant_insert
    BEFORE INSERT ON verification_evidence
    FOR EACH ROW
    WHEN NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.transaction_id)
    BEGIN SELECT RAISE(ABORT, 'evidence business_id does not match its transaction'); END;

    CREATE TRIGGER IF NOT EXISTS trg_evidence_tenant_immutable
    BEFORE UPDATE OF business_id ON verification_evidence
    FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
    BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

    CREATE TRIGGER IF NOT EXISTS trg_allocations_tenant_insert
    BEFORE INSERT ON payment_allocations
    FOR EACH ROW
    WHEN NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.payment_transaction_id)
      OR NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.invoice_transaction_id)
    BEGIN SELECT RAISE(ABORT, 'allocation business_id does not match both transactions'); END;

    CREATE TRIGGER IF NOT EXISTS trg_allocations_tenant_immutable
    BEFORE UPDATE OF business_id ON payment_allocations
    FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
    BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;
  `);
  applied.push("create v2 tenant triggers");

  // Reclassify claims that had a verification status but no evidence. History is
  // kept: the prior status and source stay in the events written below.
  const claims = db
    .prepare(
      `SELECT id, business_id, ref, type, verification_status, verification_source, reference_no
       FROM transactions
       WHERE status <> 'draft' AND verification_status IN ('matched','successful')`,
    )
    .all() as {
    id: string;
    business_id: string;
    ref: string;
    type: string;
    verification_status: string;
    verification_source: string;
    reference_no: string | null;
  }[];

  const at = new Date().toISOString();
  const insertEvent = db.prepare(
    `INSERT INTO verification_events (id, business_id, transaction_id, from_status, to_status, source, note, actor, created_at)
     VALUES (?, ?, ?, ?, ?, 'system_reclassification', ?, 'system:migration-v2', ?)`,
  );
  const insertAudit = db.prepare(
    `INSERT INTO audit_events (id, business_id, entity_type, entity_id, action, actor, summary, detail_json, created_at)
     VALUES (?, ?, 'transaction', ?, 'verification_reclassified', 'system:migration-v2', ?, ?, ?)`,
  );
  const update = db.prepare(
    `UPDATE transactions SET verification_status = ?, verification_authority = ?, updated_at = ? WHERE id = ?`,
  );

  for (const row of claims) {
    const hasDeclaredReference =
      (row.verification_source === "upi_reference" || row.verification_source === "bank_statement") &&
      !!row.reference_no?.trim();
    // A ledger reversal is not a payment at all, so it cannot carry a payment
    // verification status. Everything else becomes a claim awaiting review.
    const nextStatus = row.type === "reversal" ? "unverified" : "needs_review";
    const authority = hasDeclaredReference ? "declared" : "none";
    update.run(nextStatus, authority, at, row.id);
    insertEvent.run(
      crypto.randomUUID(),
      row.business_id,
      row.id,
      row.verification_status,
      nextStatus,
      "No imported bank or UPI record was attached. The prior status was a claim, so it is now flagged for review.",
      at,
    );
    insertAudit.run(
      crypto.randomUUID(),
      row.business_id,
      row.id,
      `Reclassified ${row.ref} from ${row.verification_status} to ${nextStatus}`,
      JSON.stringify({
        ref: row.ref,
        from: row.verification_status,
        to: nextStatus,
        source: row.verification_source,
        authority,
      }),
      at,
    );
  }
  applied.push(`reclassify ${claims.length} unbacked verification claims`);
}

/**
 * v3 — phone-first identity.
 *
 * Purely additive: four new tables and one trigger. No existing row, amount or
 * session is touched. Existing email/password accounts keep working and can
 * attach a phone from Settings; a phone identifies exactly one account, which is
 * what prevents duplicate signups.
 */
function applyV3(db: DatabaseSync, applied: string[]): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS phone_identities (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      phone_e164 TEXT NOT NULL UNIQUE,
      verified_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_phone_identities_user ON phone_identities(user_id);

    CREATE TABLE IF NOT EXISTS otp_challenges (
      id TEXT PRIMARY KEY,
      phone_e164 TEXT NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('signup','signin','phone_change','recovery')),
      code_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      request_ip TEXT,
      provider TEXT,
      delivery_ref TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_otp_phone ON otp_challenges(phone_e164, created_at);
    CREATE INDEX IF NOT EXISTS idx_otp_expiry ON otp_challenges(expires_at);

    CREATE TABLE IF NOT EXISTS auth_throttle (
      key TEXT PRIMARY KEY,
      window_start INTEGER NOT NULL,
      count INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recovery_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_recovery_user ON recovery_codes(user_id);

    CREATE TABLE IF NOT EXISTS recovery_requests (
      id TEXT PRIMARY KEY,
      old_phone_e164 TEXT NOT NULL,
      new_phone_e164 TEXT NOT NULL,
      challenge_id TEXT NOT NULL REFERENCES otp_challenges(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      request_ip TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_recovery_requests_challenge ON recovery_requests(challenge_id);

    CREATE TRIGGER IF NOT EXISTS trg_phone_identity_immutable
    BEFORE UPDATE OF user_id, phone_e164 ON phone_identities
    FOR EACH ROW WHEN NEW.user_id <> OLD.user_id OR NEW.phone_e164 <> OLD.phone_e164
    BEGIN SELECT RAISE(ABORT, 'a verified phone identity cannot be reassigned'); END;
  `);
  applied.push("create phone_identities, otp_challenges, auth_throttle, recovery_codes, recovery_requests");
}

/**
 * v4 — optional business profile captured by onboarding.
 */
function applyV4(db: DatabaseSync, applied: string[]): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS business_profile (
      business_id TEXT PRIMARY KEY REFERENCES business(id) ON DELETE CASCADE,
      business_type TEXT,
      updated_at TEXT NOT NULL
    );
  `);
  applied.push("create business_profile");
}

/**
 * v5 — Truecaller mobile-web one-tap requests.
 *
 * Additive only: one table and one index. Existing accounts, phone identities,
 * sessions, ledger rows and audit history are untouched. A Truecaller sign-in
 * still resolves through `phone_identities`, so the same number can never end up
 * with a second account.
 */
function applyV5(db: DatabaseSync, applied: string[]): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS truecaller_requests (
      nonce TEXT PRIMARY KEY,
      browser_hash TEXT NOT NULL,
      next_path TEXT NOT NULL DEFAULT '/',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
        ('pending','exchanging','verified','rejected','failed','expired','claimed')),
      phone_e164 TEXT,
      access_token_hash TEXT UNIQUE,
      failure_reason TEXT,
      flow_invoked_at TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      completed_at TEXT,
      claimed_at TEXT,
      user_id TEXT,
      request_ip TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_truecaller_expiry ON truecaller_requests(expires_at);
  `);
  applied.push("create truecaller_requests");
}

/**
 * v6 — merchant-owned UPI utilities.
 *
 * Additive only: six new tables and their tenant guards. No existing row,
 * amount, session or verification status is touched. The statements live in the
 * single idempotent schema script (the same one D1 replays on a version bump),
 * so there is one definition of these tables rather than two that can drift.
 */
function applyV6(db: DatabaseSync, applied: string[]): void {
  db.exec(SCHEMA_SQL);
  applied.push("create v6 UPI profiles, requests, statement imports and lines");
}

/**
 * v7 — Android bank-SMS companion.
 *
 * Additive only: three new tables and their tenant guards. No existing row,
 * amount, session or verification status is touched. As with v6, the definitions
 * live in the single idempotent schema script so D1 and SQLite cannot drift.
 */
function applyV7(db: DatabaseSync, applied: string[]): void {
  db.exec(SCHEMA_SQL);
  applied.push("create v7 SMS devices, sync runs and events");
}

/**
 * v8 — daily remote-AI cost guard.
 *
 * Additive: one counter table and its tenant guards. Nothing about a stored
 * message, parse or ledger entry changes.
 */
function applyV8(db: DatabaseSync, applied: string[]): void {
  db.exec(SCHEMA_SQL);
  applied.push("create v8 SMS AI daily usage counters");
}

export function migrateDatabase(db: DatabaseSync, options: MigrateOptions): MigrationResult {
  const current = Number(
    (db.prepare(`PRAGMA user_version`).get() as { user_version: number }).user_version ?? 0,
  );
  if (current >= SCHEMA_VERSION) {
    return { from: current, to: current, backupPath: null, applied: [] };
  }

  const hasData =
    Number((db.prepare(`SELECT COUNT(*) AS n FROM business`).get() as { n: number }).n) > 0;
  const backupPath = hasData ? backup(db, options) : null;
  if (backupPath) options.log?.(`[khata] database backup written to ${backupPath}`);

  const applied: string[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    if (current < 1) applyV1(db, applied);
    if (current < 2) applyV2(db, applied);
    if (current < 3) applyV3(db, applied);
    if (current < 4) applyV4(db, applied);
    if (current < 5) applyV5(db, applied);
    if (current < 6) applyV6(db, applied);
    if (current < 7) applyV7(db, applied);
    if (current < 8) applyV8(db, applied);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // the original error is the useful one
    }
    throw new Error(
      `Migration to schema v${SCHEMA_VERSION} failed and was rolled back. ` +
        (backupPath ? `Backup: ${backupPath}` : "No backup was needed: the database was empty."),
      { cause: error },
    );
  }

  options.log?.(
    `[khata] migrated database schema v${current} → v${SCHEMA_VERSION}: ${applied.join(", ") || "no changes"}`,
  );
  return { from: current, to: SCHEMA_VERSION, backupPath, applied };
}
