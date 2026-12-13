/**
 * The ledger schema.
 *
 * Design notes
 * ------------
 * - Every financial movement is a `transaction` plus two or more `journal_lines`
 *   that must balance to the paise. Party balances, account balances and every
 *   report are derived from those lines, so no figure exists without a record
 *   that produced it.
 * - Amounts are integers in minor units (paise). No floats touch money.
 * - Transactions are never silently destroyed: posted entries are reversed by a
 *   mirror entry, which keeps history intact and auditable.
 * - `verification_status` is deliberately separate from `status`. Recording a
 *   payment is not evidence that money moved.
 */
import "server-only";

/**
 * Engine-level settings for the SQLite driver only.
 *
 * These are deliberately outside SCHEMA_SQL: D1 rejects `journal_mode` with
 * SQLITE_AUTH (it manages WAL itself) and always enforces foreign keys. Keeping
 * the PRAGMAs separate is what lets the identical schema run on both engines.
 *
 * Order matters. `journal_mode = WAL` is the first statement that can need a
 * lock (converting a rollback-journal file, or waiting on another connection),
 * so the timeout has to be in force before it runs. With the timeout set last,
 * a busy database failed that statement immediately with SQLITE_BUSY instead of
 * waiting for the lock to clear.
 */
export const SQLITE_PRAGMAS = `
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
`;

export const SCHEMA_SQL = `
-- Which schema version this database is at. SQLite keeps PRAGMA user_version;
-- D1 does not expose it, so the version lives in a table both engines can read.
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS business (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  legal_name TEXT,
  currency TEXT NOT NULL DEFAULT 'INR',
  locale TEXT NOT NULL DEFAULT 'en',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  address TEXT,
  phone TEXT,
  email TEXT,
  gstin TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT,
  role TEXT NOT NULL DEFAULT 'owner',
  password_hash TEXT,
  created_at TEXT NOT NULL
);

-- The only source of truth for who may open which books. A user with no row
-- here can authenticate but cannot see any business.
CREATE TABLE IF NOT EXISTS business_members (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','accountant','viewer')),
  created_at TEXT NOT NULL,
  UNIQUE (business_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_members_user ON business_members(user_id);
CREATE INDEX IF NOT EXISTS idx_members_business ON business_members(business_id);

-- Server-side sessions: the browser holds an opaque token, this table holds its
-- SHA-256, so revoking a session is a delete.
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

CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('asset','receivable','payable','income','expense','equity')),
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (business_id, code)
);

CREATE TABLE IF NOT EXISTS financial_accounts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('cash','bank','upi','other')),
  institution TEXT,
  masked_number TEXT,
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  opening_date TEXT,
  notes TEXT,
  is_archived INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS parties (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('customer','supplier')),
  name TEXT NOT NULL,
  contact_person TEXT,
  phone TEXT,
  email TEXT,
  gstin TEXT,
  address TEXT,
  notes TEXT,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Structured place fields, added in v16. city_status separates "nobody has
  -- looked yet" from "the owner said it is not known". A city is never parsed
  -- from address, so a neighbourhood is never mistaken for a city.
  city TEXT,
  state TEXT,
  pincode TEXT,
  city_status TEXT NOT NULL DEFAULT 'unreviewed'
);

-- ---------------------------------------------------------------------------
-- v16 — roles and sides for one contact
--
-- A person can be a buyer, a supplier, or both. parties.kind stays as the
-- primary financial side because old code and old links read it, but it is no
-- longer the definition of the relationship.
--
-- customer and supplier are financial roles: they decide which balance a
-- contact can have. distributor, stockist and other are labels. A label never
-- creates money.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS party_roles (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('customer','supplier','distributor','stockist','other')),
  created_at TEXT NOT NULL,
  UNIQUE (party_id, role)
);

CREATE INDEX IF NOT EXISTS idx_party_roles_business ON party_roles(business_id, role);
CREATE INDEX IF NOT EXISTS idx_party_roles_party ON party_roles(party_id);

-- One ledger account per side. The buyer side posts to a receivable account and
-- the supplier side posts to a payable account, so one contact can show both
-- "Owes you" and "You owe" without ever netting the two.
CREATE TABLE IF NOT EXISTS party_accounts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  side TEXT NOT NULL CHECK (side IN ('customer','supplier')),
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  created_at TEXT NOT NULL,
  UNIQUE (party_id, side)
);

CREATE INDEX IF NOT EXISTS idx_party_accounts_party ON party_accounts(party_id);
CREATE INDEX IF NOT EXISTS idx_party_accounts_ledger ON party_accounts(ledger_account_id);

CREATE TRIGGER IF NOT EXISTS trg_party_roles_tenant_insert
BEFORE INSERT ON party_roles
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM parties WHERE id = NEW.party_id)
BEGIN
  SELECT RAISE(ABORT, 'role business_id does not match its party');
END;

CREATE TRIGGER IF NOT EXISTS trg_party_roles_tenant_immutable
BEFORE UPDATE OF business_id ON party_roles
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

-- The account must belong to the same business as the party, and its ledger
-- kind must match the side: a supplier side can never point at a receivable.
CREATE TRIGGER IF NOT EXISTS trg_party_accounts_tenant_insert
BEFORE INSERT ON party_accounts
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM parties WHERE id = NEW.party_id)
  OR NEW.business_id <> (SELECT business_id FROM ledger_accounts WHERE id = NEW.ledger_account_id)
  OR (SELECT kind FROM ledger_accounts WHERE id = NEW.ledger_account_id)
       <> (CASE NEW.side WHEN 'customer' THEN 'receivable' ELSE 'payable' END)
BEGIN
  SELECT RAISE(ABORT, 'party account does not match its party and side');
END;

CREATE TRIGGER IF NOT EXISTS trg_party_accounts_tenant_immutable
BEFORE UPDATE OF business_id ON party_accounts
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('income','expense')),
  name TEXT NOT NULL,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  ref TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('money_in','money_out','income','expense','credit_sale','credit_purchase','transfer','reversal')),
  occurred_at TEXT NOT NULL,
  business_date TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  description TEXT NOT NULL,
  notes TEXT,
  party_id TEXT REFERENCES parties(id),
  category_id TEXT REFERENCES categories(id),
  method TEXT,
  account_id TEXT REFERENCES financial_accounts(id),
  counter_account_id TEXT REFERENCES financial_accounts(id),
  reference_no TEXT,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft','posted','reversed')),
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN
    ('unverified','pending','successful','failed','reversed','refunded','matched','unmatched','needs_review')),
  verification_source TEXT NOT NULL DEFAULT 'manual_entry',
  -- Strength of the evidence behind verification_status. A status a person
  -- picked is a claim; only an imported bank/UPI record is authoritative.
  verification_authority TEXT NOT NULL DEFAULT 'none',
  evidence_ref TEXT,
  -- The date a credit sale or supplier bill falls due. NULL means no date was
  -- agreed, never "due today".
  due_date TEXT,
  verified_at TEXT,
  verified_by TEXT,
  reverses_id TEXT REFERENCES transactions(id),
  reversed_by_id TEXT REFERENCES transactions(id),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_ref ON transactions(business_id, ref);
CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(business_id, business_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_party ON transactions(party_id, business_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_account ON transactions(account_id, business_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(business_id, type, business_date DESC);

CREATE TABLE IF NOT EXISTS journal_lines (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  debit_minor INTEGER NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  memo TEXT,
  created_at TEXT NOT NULL,
  CHECK ((debit_minor > 0 AND credit_minor = 0) OR (credit_minor > 0 AND debit_minor = 0))
);

CREATE INDEX IF NOT EXISTS idx_lines_transaction ON journal_lines(transaction_id);
CREATE INDEX IF NOT EXISTS idx_lines_account ON journal_lines(ledger_account_id);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  transaction_id TEXT REFERENCES transactions(id) ON DELETE CASCADE,
  party_id TEXT REFERENCES parties(id),
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  stored_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attachments_transaction ON attachments(transaction_id);

CREATE TABLE IF NOT EXISTS verification_events (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  source TEXT NOT NULL,
  note TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Explicit aliases only. Nothing is inferred from a similar spelling: an alias
-- row is the sole way a second name for a person becomes usable.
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

-- Evidence actually captured against an entry. The authority column separates
-- what a person typed (declared/documentary) from a record a system reconciled
-- (authoritative). Nothing here is inferred.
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

-- Which payment settled which bill, and by how much. A bill is only "paid"
-- to the extent rows here say so; the transaction's own amount never implies it.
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

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_events(entity_type, entity_id, created_at DESC);

CREATE TABLE IF NOT EXISTS counters (
  business_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  period TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, scope, period)
);

-- Tenant integrity at the database level. SQLite has no row-level security, so
-- these triggers are the equivalent guard rail: a posting or attachment can
-- never be filed against a different business than its parent record, and no
-- record can be moved between businesses after it exists.
CREATE TRIGGER IF NOT EXISTS trg_journal_lines_tenant_insert
BEFORE INSERT ON journal_lines
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.transaction_id)
BEGIN
  SELECT RAISE(ABORT, 'journal line business_id does not match its transaction');
END;

CREATE TRIGGER IF NOT EXISTS trg_attachments_tenant_insert
BEFORE INSERT ON attachments
FOR EACH ROW
WHEN NEW.transaction_id IS NOT NULL
  AND NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.transaction_id)
BEGIN
  SELECT RAISE(ABORT, 'attachment business_id does not match its transaction');
END;

CREATE TRIGGER IF NOT EXISTS trg_parties_ledger_tenant_insert
BEFORE INSERT ON parties
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM ledger_accounts WHERE id = NEW.ledger_account_id)
BEGIN
  SELECT RAISE(ABORT, 'party business_id does not match its ledger account');
END;

CREATE TRIGGER IF NOT EXISTS trg_financial_accounts_ledger_tenant_insert
BEFORE INSERT ON financial_accounts
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM ledger_accounts WHERE id = NEW.ledger_account_id)
BEGIN
  SELECT RAISE(ABORT, 'account business_id does not match its ledger account');
END;

CREATE TRIGGER IF NOT EXISTS trg_categories_ledger_tenant_insert
BEFORE INSERT ON categories
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM ledger_accounts WHERE id = NEW.ledger_account_id)
BEGIN
  SELECT RAISE(ABORT, 'category business_id does not match its ledger account');
END;

CREATE TRIGGER IF NOT EXISTS trg_transactions_tenant_immutable
BEFORE UPDATE OF business_id ON transactions
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_journal_lines_tenant_immutable
BEFORE UPDATE OF business_id ON journal_lines
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_parties_tenant_immutable
BEFORE UPDATE OF business_id ON parties
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_financial_accounts_tenant_immutable
BEFORE UPDATE OF business_id ON financial_accounts
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_categories_tenant_immutable
BEFORE UPDATE OF business_id ON categories
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_attachments_tenant_immutable
BEFORE UPDATE OF business_id ON attachments
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_audit_events_tenant_immutable
BEFORE UPDATE OF business_id ON audit_events
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_verification_events_tenant_immutable
BEFORE UPDATE OF business_id ON verification_events
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_party_aliases_tenant_insert
BEFORE INSERT ON party_aliases
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM parties WHERE id = NEW.party_id)
BEGIN
  SELECT RAISE(ABORT, 'alias business_id does not match its party');
END;

CREATE TRIGGER IF NOT EXISTS trg_party_aliases_tenant_immutable
BEFORE UPDATE OF business_id ON party_aliases
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_evidence_tenant_insert
BEFORE INSERT ON verification_evidence
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.transaction_id)
BEGIN
  SELECT RAISE(ABORT, 'evidence business_id does not match its transaction');
END;

CREATE TRIGGER IF NOT EXISTS trg_evidence_tenant_immutable
BEFORE UPDATE OF business_id ON verification_evidence
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_allocations_tenant_insert
BEFORE INSERT ON payment_allocations
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.payment_transaction_id)
  OR NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.invoice_transaction_id)
BEGIN
  SELECT RAISE(ABORT, 'allocation business_id does not match both transactions');
END;

CREATE TRIGGER IF NOT EXISTS trg_allocations_tenant_immutable
BEFORE UPDATE OF business_id ON payment_allocations
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

-- ---------------------------------------------------------------------------
-- v3 — phone-first identity
--
-- A mobile number is the account identifier. The number is stored once, in
-- E.164, with a unique index: that uniqueness is what prevents two accounts for
-- one phone. OTPs are never stored: a challenge holds an HMAC of the code under
-- a per-challenge salt and a server pepper, so a copied database cannot be used
-- to guess or replay a live code.
-- ---------------------------------------------------------------------------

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

-- Fixed-window counters that survive an isolate: an in-memory limiter on Workers
-- is per-instance, which is no limiter at all.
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

-- A phone may be attached to only one account, and an identity row may not be
-- moved between users by an UPDATE: a takeover must delete and re-create it,
-- which the audit trail records.
CREATE TRIGGER IF NOT EXISTS trg_phone_identity_immutable
BEFORE UPDATE OF user_id, phone_e164 ON phone_identities
FOR EACH ROW WHEN NEW.user_id <> OLD.user_id OR NEW.phone_e164 <> OLD.phone_e164
BEGIN SELECT RAISE(ABORT, 'a verified phone identity cannot be reassigned'); END;

-- A recovery request binds the number being recovered to the number that will
-- prove control of the account. Both are written before any SMS is sent, so the
-- response is identical whether or not the old number has an account.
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

-- Business details that onboarding may collect but nothing depends on. Kept in
-- their own table so adding a question never means altering the business table (D1
-- cannot add a column idempotently inside the schema batch).
CREATE TABLE IF NOT EXISTS business_profile (
  business_id TEXT PRIMARY KEY REFERENCES business(id) ON DELETE CASCADE,
  business_type TEXT,
  updated_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- v5 — Truecaller mobile-web one-tap
--
-- Truecaller posts the access token to our backend, not to the browser, so the
-- browser that started the flow has to be correlated separately. The nonce is
-- the requestNonce handed to Truecaller; browser_hash is the SHA-256 of a random
-- secret held only in that browser's HttpOnly cookie. Both are needed to turn a
-- completed verification into a session, so a leaked or guessed requestId alone
-- cannot sign anyone in.
--
-- access_token_hash is UNIQUE: that is the replay guard. No access token is
-- stored, and no Truecaller profile data beyond the verified number is kept.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- v9 — Truecaller request context
--
-- request_ref is the 12-character correlation handle support quotes. It is the
-- same value the log line and the browser already show, previously derived by
-- hashing every nonce; written once at creation so a look-up is one indexed read
-- instead of a scan of the whole table.
--
-- candidate_salt/candidate_hashes exist only when a profile carried more than one
-- Indian mobile and the person has to say which one is theirs. They hold salted
-- SHA-256 digests and the mask shown on screen, never the numbers: the match with
-- what the user types is what promotes the request to 'verified'. The columns are
-- cleared the moment the request is resolved or expires.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS truecaller_request_state (
  nonce TEXT PRIMARY KEY REFERENCES truecaller_requests(nonce) ON DELETE CASCADE,
  request_ref TEXT NOT NULL,
  candidate_salt TEXT,
  candidate_hashes TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_truecaller_state_ref ON truecaller_request_state(request_ref);

-- ---------------------------------------------------------------------------
-- v10 — the shape of a refused Truecaller profile
--
-- truecaller_requests.failure_reason names the stage a verification stopped at,
-- but it cannot
-- describe a payload. When the stage is "the phone list is not what we read",
-- the next question is always "what was it?" — and on 5 December 2026 that
-- question had no answer because the payload was never kept in any form.
--
-- This table holds the answer without holding any data: how many entries the
-- list had, how many were strings, how many distinct Indian mobiles came out,
-- the JSON type of each entry, and the field names an object entry used. No
-- number, no value and no profile body is written here, ever. It exists only
-- for requests that were refused, and it is deleted with its request.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS truecaller_diagnostics (
  nonce TEXT PRIMARY KEY REFERENCES truecaller_requests(nonce) ON DELETE CASCADE,
  detail_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- v6 — merchant-owned UPI utilities
--
-- This is deliberately not a payment gateway: no credentials, no NPCI or bank
-- connectivity, no fund collection. It stores the merchant's own UPI ID so the
-- app can build a standard UPI URI, render a QR for it, and reconcile a bank
-- statement the merchant exports themselves.
--
-- verification_authority stays the single source of truth for what is proven:
-- a request link is a request, and a recorded payment is only 'matched' when an
-- imported statement line backs it (see verification_evidence).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS upi_profiles (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  label TEXT NOT NULL,
  upi_id TEXT NOT NULL,
  payee_name TEXT NOT NULL,
  merchant_code TEXT,
  account_id TEXT REFERENCES financial_accounts(id),
  is_default INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (business_id, upi_id)
);

CREATE INDEX IF NOT EXISTS idx_upi_profiles_business ON upi_profiles(business_id, is_active);

-- A customer's UPI ID, learned from a recorded statement line or entered by
-- hand. Used only to suggest a match; never proof that a payment is theirs.
CREATE TABLE IF NOT EXISTS party_upi_ids (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  upi_id TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  UNIQUE (business_id, upi_id)
);

CREATE INDEX IF NOT EXISTS idx_party_upi_ids_party ON party_upi_ids(party_id);

CREATE TABLE IF NOT EXISTS payment_requests (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  ref TEXT NOT NULL,
  share_token TEXT NOT NULL UNIQUE,
  upi_profile_id TEXT NOT NULL REFERENCES upi_profiles(id),
  party_id TEXT REFERENCES parties(id),
  invoice_transaction_id TEXT REFERENCES transactions(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  description TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'awaiting' CHECK (status IN
    ('awaiting','partially_paid','paid','cancelled','expired')),
  issued_on TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  cancelled_at TEXT,
  paid_at TEXT,
  UNIQUE (business_id, ref)
);

CREATE INDEX IF NOT EXISTS idx_payment_requests_business
  ON payment_requests(business_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_payment_requests_party ON payment_requests(party_id);

CREATE TABLE IF NOT EXISTS statement_imports (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  filename TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('csv','tsv','xlsx')),
  content_sha256 TEXT NOT NULL,
  row_count INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  period_from TEXT,
  period_to TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  -- Re-uploading the same export is refused rather than silently duplicated.
  UNIQUE (business_id, account_id, content_sha256)
);

CREATE TABLE IF NOT EXISTS statement_lines (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  statement_id TEXT NOT NULL REFERENCES statement_imports(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  value_date TEXT NOT NULL,
  narration TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  direction TEXT NOT NULL CHECK (direction IN ('credit','debit')),
  method TEXT NOT NULL DEFAULT 'other' CHECK (method IN ('upi','bank_transfer','card','cheque','other')),
  counterparty_name TEXT,
  counterparty_vpa TEXT,
  upi_reference TEXT,
  bank_reference TEXT,
  balance_minor INTEGER,
  line_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN
    ('unmatched','matched','ignored','duplicate')),
  matched_transaction_id TEXT REFERENCES transactions(id),
  matched_party_id TEXT REFERENCES parties(id),
  matched_request_id TEXT REFERENCES payment_requests(id),
  match_confidence TEXT,
  match_reason TEXT,
  created_at TEXT NOT NULL,
  matched_at TEXT,
  matched_by TEXT,
  UNIQUE (business_id, line_hash)
);

CREATE INDEX IF NOT EXISTS idx_statement_lines_statement ON statement_lines(statement_id, line_no);
CREATE INDEX IF NOT EXISTS idx_statement_lines_status
  ON statement_lines(business_id, status, value_date DESC);

CREATE TABLE IF NOT EXISTS payment_request_payments (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  request_id TEXT NOT NULL REFERENCES payment_requests(id) ON DELETE CASCADE,
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  statement_line_id TEXT REFERENCES statement_lines(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  reversed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_request_payments_request
  ON payment_request_payments(request_id, reversed_at);

-- Tenant integrity for every new table. NULL comparisons are guarded explicitly:
-- a trigger whose WHEN clause evaluates to NULL would silently allow the row.
CREATE TRIGGER IF NOT EXISTS trg_upi_profiles_tenant_insert
BEFORE INSERT ON upi_profiles
FOR EACH ROW
WHEN NEW.account_id IS NOT NULL
  AND NEW.business_id <> (SELECT business_id FROM financial_accounts WHERE id = NEW.account_id)
BEGIN
  SELECT RAISE(ABORT, 'upi profile business_id does not match its account');
END;

CREATE TRIGGER IF NOT EXISTS trg_upi_profiles_tenant_immutable
BEFORE UPDATE OF business_id ON upi_profiles
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_party_upi_ids_tenant_insert
BEFORE INSERT ON party_upi_ids
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM parties WHERE id = NEW.party_id)
BEGIN SELECT RAISE(ABORT, 'upi id business_id does not match its party'); END;

CREATE TRIGGER IF NOT EXISTS trg_party_upi_ids_tenant_immutable
BEFORE UPDATE OF business_id ON party_upi_ids
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_payment_requests_tenant_insert
BEFORE INSERT ON payment_requests
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM upi_profiles WHERE id = NEW.upi_profile_id)
  OR (NEW.party_id IS NOT NULL AND NEW.business_id <> (SELECT business_id FROM parties WHERE id = NEW.party_id))
  OR (NEW.invoice_transaction_id IS NOT NULL AND NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.invoice_transaction_id))
BEGIN
  SELECT RAISE(ABORT, 'payment request business_id does not match its records');
END;

CREATE TRIGGER IF NOT EXISTS trg_payment_requests_tenant_immutable
BEFORE UPDATE OF business_id ON payment_requests
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_statement_imports_tenant_insert
BEFORE INSERT ON statement_imports
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM financial_accounts WHERE id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'import business_id does not match its account'); END;

CREATE TRIGGER IF NOT EXISTS trg_statement_imports_tenant_immutable
BEFORE UPDATE OF business_id ON statement_imports
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_statement_lines_tenant_insert
BEFORE INSERT ON statement_lines
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM statement_imports WHERE id = NEW.statement_id)
BEGIN SELECT RAISE(ABORT, 'statement line business_id does not match its import'); END;

CREATE TRIGGER IF NOT EXISTS trg_statement_lines_tenant_immutable
BEFORE UPDATE OF business_id ON statement_lines
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_request_payments_tenant_insert
BEFORE INSERT ON payment_request_payments
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM payment_requests WHERE id = NEW.request_id)
  OR NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.transaction_id)
  OR (NEW.statement_line_id IS NOT NULL AND NEW.business_id <> (SELECT business_id FROM statement_lines WHERE id = NEW.statement_line_id))
BEGIN
  SELECT RAISE(ABORT, 'request payment business_id does not match its records');
END;

CREATE TRIGGER IF NOT EXISTS trg_request_payments_tenant_immutable
BEFORE UPDATE OF business_id ON payment_request_payments
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

-- ---------------------------------------------------------------------------
-- v7 — Android bank-SMS companion
--
-- A companion app never writes to the ledger. It registers a device, uploads
-- only candidate transaction messages, and the server decides what they mean.
-- The sms_events table is the evidence trail for that decision: the raw message is kept
-- (unless it is an OTP or a promotion), the deterministic parse is stored, and
-- the resulting ledger entry is linked, never inferred.
--
-- OTP and promotional messages are deliberately not retained: their bodies are
-- replaced before insert so an authentication code can never be read back from
-- this table, uploaded, or used as training material.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS sms_devices (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  label TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'android',
  app_version TEXT,
  token_hash TEXT UNIQUE,
  pairing_code_hash TEXT,
  pairing_expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','paused','revoked')),
  permission_state TEXT NOT NULL DEFAULT 'unknown' CHECK (permission_state IN
    ('unknown','granted','denied','revoked')),
  remote_ai_consent INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT,
  last_sync_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  activated_at TEXT,
  revoked_at TEXT,
  revoked_by TEXT,
  redacted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sms_devices_business ON sms_devices(business_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_devices_pairing
  ON sms_devices(business_id, pairing_code_hash)
  WHERE pairing_code_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS sms_sync_runs (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  device_id TEXT NOT NULL REFERENCES sms_devices(id) ON DELETE CASCADE,
  batch_key TEXT NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 0,
  accepted_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  rejected_count INTEGER NOT NULL DEFAULT 0,
  result_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (device_id, batch_key)
);

CREATE INDEX IF NOT EXISTS idx_sms_sync_runs_device ON sms_sync_runs(device_id, created_at DESC);

CREATE TABLE IF NOT EXISTS sms_events (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  device_id TEXT REFERENCES sms_devices(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'android' CHECK (source IN ('android','manual')),
  provider_message_id TEXT,
  sender TEXT NOT NULL,
  received_at TEXT NOT NULL,
  body TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  event_fingerprint TEXT NOT NULL,
  classification TEXT NOT NULL CHECK (classification IN
    ('transaction','otp','promotional','not_transaction','unknown_sender')),
  bank_code TEXT,
  language TEXT NOT NULL DEFAULT 'en',
  parser_version TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0,
  confidence_band TEXT NOT NULL DEFAULT 'low' CHECK (confidence_band IN ('high','medium','low')),
  confidence_reasons TEXT,
  amount_minor INTEGER CHECK (amount_minor IS NULL OR amount_minor > 0),
  currency TEXT,
  direction TEXT CHECK (direction IS NULL OR direction IN ('credit','debit')),
  occurred_at TEXT,
  business_date TEXT,
  upi_reference TEXT,
  bank_reference TEXT,
  account_hint TEXT,
  counterparty_name TEXT,
  counterparty_vpa TEXT,
  narration TEXT,
  balance_minor INTEGER,
  is_internal_transfer INTEGER NOT NULL DEFAULT 0,
  is_reversal INTEGER NOT NULL DEFAULT 0,
  business_classification TEXT NOT NULL DEFAULT 'unknown' CHECK (business_classification IN
    ('business','personal','unknown')),
  suggested_transaction_type TEXT,
  suggested_party_id TEXT REFERENCES parties(id),
  suggested_invoice_id TEXT REFERENCES transactions(id),
  suggested_request_id TEXT REFERENCES payment_requests(id),
  match_score REAL,
  match_reason TEXT,
  duplicate_of_transaction_id TEXT REFERENCES transactions(id),
  duplicate_of_event_id TEXT REFERENCES sms_events(id),
  status TEXT NOT NULL DEFAULT 'needs_review' CHECK (status IN
    ('detected','needs_review','proposed','recorded','reconciled','duplicate','personal','dismissed','failed')),
  review_reason TEXT,
  transaction_id TEXT REFERENCES transactions(id),
  ai_used INTEGER NOT NULL DEFAULT 0,
  ai_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  recorded_at TEXT,
  reconciled_at TEXT,
  UNIQUE (business_id, event_fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_sms_events_review
  ON sms_events(business_id, status, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_sms_events_match
  ON sms_events(business_id, amount_minor, business_date);
CREATE INDEX IF NOT EXISTS idx_sms_events_reference
  ON sms_events(business_id, upi_reference);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_events_message
  ON sms_events(device_id, provider_message_id)
  WHERE device_id IS NOT NULL AND provider_message_id IS NOT NULL;

-- One row means "a confirmation of this message is in flight".
-- The primary key is the compare-and-set that stops two concurrent
-- confirmations from both deciding to post. The row is deleted when the
-- attempt ends; a row left by a crash is stolen after a few minutes, and the
-- fresh duplicate check then finds the entry the crashed attempt posted.
CREATE TABLE IF NOT EXISTS sms_event_claims (
  event_id TEXT PRIMARY KEY REFERENCES sms_events(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES business(id),
  claimed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sms_event_claims_business
  ON sms_event_claims(business_id);

CREATE TRIGGER IF NOT EXISTS trg_sms_event_claims_tenant_insert
BEFORE INSERT ON sms_event_claims
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM sms_events WHERE id = NEW.event_id)
BEGIN SELECT RAISE(ABORT, 'claim business_id does not match its event'); END;

CREATE TRIGGER IF NOT EXISTS trg_sms_devices_tenant_immutable
BEFORE UPDATE OF business_id ON sms_devices
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_sms_sync_runs_tenant_insert
BEFORE INSERT ON sms_sync_runs
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM sms_devices WHERE id = NEW.device_id)
BEGIN SELECT RAISE(ABORT, 'sync run business_id does not match its device'); END;

CREATE TRIGGER IF NOT EXISTS trg_sms_sync_runs_tenant_immutable
BEFORE UPDATE OF business_id ON sms_sync_runs
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_sms_events_tenant_insert
BEFORE INSERT ON sms_events
FOR EACH ROW
WHEN (NEW.device_id IS NOT NULL AND NEW.business_id <> (SELECT business_id FROM sms_devices WHERE id = NEW.device_id))
  OR (NEW.suggested_party_id IS NOT NULL AND NEW.business_id <> (SELECT business_id FROM parties WHERE id = NEW.suggested_party_id))
  OR (NEW.suggested_invoice_id IS NOT NULL AND NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.suggested_invoice_id))
  OR (NEW.transaction_id IS NOT NULL AND NEW.business_id <> (SELECT business_id FROM transactions WHERE id = NEW.transaction_id))
  OR (NEW.suggested_request_id IS NOT NULL AND NEW.business_id <> (SELECT business_id FROM payment_requests WHERE id = NEW.suggested_request_id))
BEGIN
  SELECT RAISE(ABORT, 'sms event business_id does not match its records');
END;

CREATE TRIGGER IF NOT EXISTS trg_sms_events_tenant_immutable
BEFORE UPDATE OF business_id ON sms_events
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

-- ---------------------------------------------------------------------------
-- v8 — remote-AI cost guard
--
-- AI interpretation is optional and is the only part of SMS processing that
-- can spend money per message. This table is the server-side budget: one row
-- per business per day and one per device per day. The counter is claimed
-- before the provider request, so a provider outage or a burst cannot exceed
-- the configured ceiling. No message text is stored here.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS sms_ai_usage (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  scope TEXT NOT NULL CHECK (scope IN ('business','device')),
  scope_id TEXT NOT NULL,
  used_on TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0 CHECK (calls >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (business_id, scope, scope_id, used_on)
);

CREATE INDEX IF NOT EXISTS idx_sms_ai_usage_day ON sms_ai_usage(business_id, used_on);

CREATE TRIGGER IF NOT EXISTS trg_sms_ai_usage_tenant_insert
BEFORE INSERT ON sms_ai_usage
FOR EACH ROW
WHEN NOT EXISTS (SELECT 1 FROM business WHERE id = NEW.business_id)
  OR (NEW.scope = 'business' AND NEW.scope_id <> NEW.business_id)
  OR (NEW.scope = 'device' AND NOT EXISTS (
        SELECT 1 FROM sms_devices WHERE id = NEW.scope_id AND business_id = NEW.business_id))
BEGIN
  SELECT RAISE(ABORT, 'sms AI usage does not belong to this business');
END;

CREATE TRIGGER IF NOT EXISTS trg_sms_ai_usage_tenant_immutable
BEFORE UPDATE OF business_id ON sms_ai_usage
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

-- ---------------------------------------------------------------------------
-- v11 — language preferences and UPI tracking scope
--
-- A person may read the books in one language and also speak or type in
-- several. These are per-user, not per-business: two staff sharing one set of
-- books can each choose a different interface language. Exactly one row per
-- person is primary, enforced by a partial unique index so two primaries cannot
-- exist even if two requests race.
--
-- locale is the ISO 639 code from the Eighth Schedule list, not a BCP-47 tag:
-- the interface locale is derived from it. A language whose strings are not
-- translated yet is still stored, and the interface falls back string by
-- string rather than pretending the translation exists.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_languages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  locale TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, locale)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_languages_primary
  ON user_languages(user_id) WHERE is_primary = 1;
CREATE INDEX IF NOT EXISTS idx_user_languages_user
  ON user_languages(user_id, is_primary DESC);

-- ---------------------------------------------------------------------------
-- v11 — which saved UPI IDs the ledger is allowed to track
--
-- A merchant often keeps a personal and a business UPI ID in the same books.
-- "Track only my default UPI ID" is a real privacy boundary, not a display
-- preference: when default_only = 1 every other saved ID is excluded from
-- payment requests and from automatic matching. The default itself is still
-- chosen on upi_profiles, so there is exactly one source of truth for it.
--
-- discovery_consent_at is the recorded moment a person allowed the app to read
-- the UPI handles already present in their own imported statements. No reading
-- happens before this timestamp exists. No other app, SMS inbox, notification
-- or accessibility data is ever read.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS upi_tracking_settings (
  business_id TEXT PRIMARY KEY REFERENCES business(id) ON DELETE CASCADE,
  default_only INTEGER NOT NULL DEFAULT 0 CHECK (default_only IN (0, 1)),
  discovery_consent_at TEXT,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- Discovery groups the merchant's own imported statement lines by the UPI
-- handle seen on them. Without this index that is a full scan of every line on
-- every visit to the setup screen.
CREATE INDEX IF NOT EXISTS idx_statement_lines_vpa
  ON statement_lines(business_id, counterparty_vpa)
  WHERE counterparty_vpa IS NOT NULL;

-- ---------------------------------------------------------------------------
-- v12 — documents the person chose to read
--
-- An uploaded file is evidence, not a transaction. The registry stores its
-- fingerprint so the same file is recognised when it is uploaded again, and so
-- a double-tap on Confirm cannot post the same draft twice. The unique key is
-- per business: two businesses may hold the same invoice, and neither may see
-- the other's upload.
--
-- transaction_id is NULL while a confirmation is in flight, which is what
-- makes a crashed request recoverable after the claim window rather than
-- silently stuck.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS intake_documents (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL,
  filename TEXT NOT NULL,
  kind TEXT NOT NULL,
  chars INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  UNIQUE (business_id, content_hash)
);

CREATE INDEX IF NOT EXISTS idx_intake_documents_business
  ON intake_documents(business_id, created_at DESC);

CREATE TABLE IF NOT EXISTS intake_document_uses (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES intake_documents(id) ON DELETE CASCADE,
  candidate_key TEXT NOT NULL,
  source TEXT NOT NULL,
  transaction_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (document_id, candidate_key)
);

CREATE INDEX IF NOT EXISTS idx_intake_document_uses_business
  ON intake_document_uses(business_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- v13 — recognising the same invoice under a different file
--
-- Exact bytes catch a renamed copy. They do not catch a re-scan, a re-photo, or
-- a download from a portal: those have different bytes and the same bill. The
-- signature keeps the normalised reading (so whitespace alone is not a
-- difference) and the printed invoice number (so an OCR character slip does not
-- hide an earlier reading). A keyed row is evidence about a document, never a
-- transaction and never a settlement.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS intake_document_signatures (
  document_id TEXT PRIMARY KEY REFERENCES intake_documents(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  text_hash TEXT,
  invoice_no TEXT,
  pages INTEGER NOT NULL DEFAULT 1,
  ocr INTEGER NOT NULL DEFAULT 0 CHECK (ocr IN (0, 1)),
  language TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_intake_signatures_text
  ON intake_document_signatures(business_id, text_hash)
  WHERE text_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_intake_signatures_invoice
  ON intake_document_signatures(business_id, invoice_no)
  WHERE invoice_no IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS trg_intake_signatures_tenant_insert
BEFORE INSERT ON intake_document_signatures
FOR EACH ROW
WHEN NEW.business_id <> (SELECT business_id FROM intake_documents WHERE id = NEW.document_id)
BEGIN SELECT RAISE(ABORT, 'signature business_id does not match its document'); END;

CREATE TRIGGER IF NOT EXISTS trg_intake_signatures_tenant_immutable
BEFORE UPDATE OF business_id ON intake_document_signatures
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

-- ---------------------------------------------------------------------------
-- v14 — acquisition sources, acquired items and reusable payment profiles
--
-- A source row is a permission record, not a credential store: it says which
-- source the business allowed, what it was allowed to read, and when it last
-- worked. No bank password, PIN, OTP, app database or message content is kept
-- here.
--
-- An acquired item is evidence about something a source revealed. It is never a
-- transaction: the ledger is only written when a person confirms a prepared
-- draft through the existing posting engine. The fingerprint is per business,
-- so running the same source twice updates one row instead of creating a second
-- copy of the same fact.
--
-- A payment profile is a reusable payee the person confirmed after seeing it on
-- a QR code or a shared link. It is a lookup aid for matching, never proof that
-- a payment happened.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS acquisition_sources (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('connected', 'disconnected')),
  permission TEXT NOT NULL CHECK (permission IN ('granted', 'denied', 'revoked', 'not_requested')),
  scope_label TEXT,
  connected_at TEXT,
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  items_discovered INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  UNIQUE (business_id, source_type)
);

CREATE INDEX IF NOT EXISTS idx_acquisition_sources_business
  ON acquisition_sources(business_id, status);

CREATE TABLE IF NOT EXISTS acquisition_items (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  evidence_ref TEXT,
  evidence_text TEXT,
  retrieved_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0,
  consent TEXT NOT NULL,
  duplicate_status TEXT NOT NULL CHECK (duplicate_status IN ('new', 'repeat', 'changed')),
  duplicate_of TEXT,
  match_status TEXT NOT NULL CHECK (match_status IN ('none', 'matched', 'ambiguous', 'conflict')),
  match_party_id TEXT REFERENCES parties(id) ON DELETE SET NULL,
  match_detail TEXT,
  review_status TEXT NOT NULL CHECK (review_status IN ('needs_review', 'ready', 'dismissed', 'imported')),
  review_reasons TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (business_id, fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_acquisition_items_review
  ON acquisition_items(business_id, review_status, retrieved_at DESC);
CREATE INDEX IF NOT EXISTS idx_acquisition_items_source
  ON acquisition_items(business_id, source_type, source_ref);

CREATE TABLE IF NOT EXISTS payment_profiles (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  party_id TEXT REFERENCES parties(id) ON DELETE SET NULL,
  vpa TEXT NOT NULL,
  payee_name TEXT NOT NULL,
  label TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'conflict')),
  times_used INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  UNIQUE (business_id, vpa)
);

CREATE INDEX IF NOT EXISTS idx_payment_profiles_business
  ON payment_profiles(business_id, status);

CREATE TRIGGER IF NOT EXISTS trg_acquisition_items_party_tenant
BEFORE INSERT ON acquisition_items
FOR EACH ROW
WHEN NEW.match_party_id IS NOT NULL
  AND NEW.match_party_id NOT IN (SELECT id FROM parties WHERE business_id = NEW.business_id)
BEGIN SELECT RAISE(ABORT, 'acquired item party is not in this business'); END;

CREATE TRIGGER IF NOT EXISTS trg_acquisition_items_business_immutable
BEFORE UPDATE OF business_id ON acquisition_items
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_payment_profiles_party_tenant
BEFORE INSERT ON payment_profiles
FOR EACH ROW
WHEN NEW.party_id IS NOT NULL
  AND NEW.party_id NOT IN (SELECT id FROM parties WHERE business_id = NEW.business_id)
BEGIN SELECT RAISE(ABORT, 'payment profile party is not in this business'); END;

CREATE TRIGGER IF NOT EXISTS trg_payment_profiles_business_immutable
BEFORE UPDATE OF business_id ON payment_profiles
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

-- ---------------------------------------------------------------------------
-- v15 — synchronisation state and the folder index
--
-- A sync state row is the per-source cursor and retry memory: what was read up
-- to, what failed, how many times, and when a retry is allowed. It is keyed by
-- (business, source) and never stores a file, a message or a credential.
--
-- A folder entry is one file the person allowed Ledger to see, identified by its
-- path inside the folder they opened. The hash is of the file's bytes, so the
-- same invoice copied into two folders is still one document, and a file whose
-- bytes changed is recognised as changed rather than read twice. The index is
-- deleted when the folder permission is revoked.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS acquisition_sync_state (
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  cursor TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error_class TEXT,
  last_error_detail TEXT,
  items_failed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (business_id, source_type)
);

CREATE TABLE IF NOT EXISTS acquisition_sync_runs (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('running', 'ok', 'partial', 'failed', 'blocked')),
  found INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  changed INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  error_class TEXT,
  detail TEXT
);

CREATE INDEX IF NOT EXISTS idx_acquisition_sync_runs
  ON acquisition_sync_runs(business_id, source_type, started_at DESC);

CREATE TABLE IF NOT EXISTS acquisition_folder_entries (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  folder_label TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  modified_at INTEGER,
  content_hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('new', 'reading', 'ready', 'failed', 'changed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error_class TEXT,
  document_id TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (business_id, folder_label, path)
);

CREATE INDEX IF NOT EXISTS idx_acquisition_folder_entries
  ON acquisition_folder_entries(business_id, folder_label, status);
CREATE INDEX IF NOT EXISTS idx_acquisition_folder_entries_hash
  ON acquisition_folder_entries(business_id, content_hash);

CREATE TRIGGER IF NOT EXISTS trg_acquisition_folder_document_tenant
BEFORE INSERT ON acquisition_folder_entries
FOR EACH ROW
WHEN NEW.document_id IS NOT NULL
  AND NEW.document_id NOT IN (SELECT id FROM intake_documents WHERE business_id = NEW.business_id)
BEGIN SELECT RAISE(ABORT, 'folder entry document is not in this business'); END;

CREATE TRIGGER IF NOT EXISTS trg_acquisition_folder_document_tenant_update
BEFORE UPDATE OF document_id ON acquisition_folder_entries
FOR EACH ROW
WHEN NEW.document_id IS NOT NULL
  AND NEW.document_id NOT IN (SELECT id FROM intake_documents WHERE business_id = NEW.business_id)
BEGIN SELECT RAISE(ABORT, 'folder entry document is not in this business'); END;

CREATE TRIGGER IF NOT EXISTS trg_acquisition_folder_business_immutable
BEFORE UPDATE OF business_id ON acquisition_folder_entries
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

-- ---------------------------------------------------------------------------
-- v17 — problem reports
--
-- A report is written once, by the person who saw the problem, and is kept for
-- the operator to read later. The report id is the primary key, so the number a
-- person is shown is the number the operator works from; there is no internal
-- row id to leak. A report belongs to one business and one user, both taken
-- from the session at write time and immutable afterwards.
--
-- The message is capped at 2,000 characters here as well as in the service, so
-- a write that bypasses the service still cannot store an unbounded blob. No
-- screenshot, URL or financial row is stored in this stage.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS problem_reports (
  report_id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  screen TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('bug', 'wrong_data', 'login', 'payment', 'performance', 'other')),
  message TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewing', 'in_progress', 'resolved')),
  app_version TEXT,
  browser TEXT,
  locale TEXT,
  submission_id TEXT CHECK (submission_id IS NULL OR length(submission_id) BETWEEN 16 AND 64),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
);

-- Business-scoped retrieval, status filtering and date-based queries.
CREATE INDEX IF NOT EXISTS idx_problem_reports_business
  ON problem_reports(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_problem_reports_status
  ON problem_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_problem_reports_created
  ON problem_reports(created_at);
CREATE INDEX IF NOT EXISTS idx_problem_reports_user
  ON problem_reports(user_id, created_at DESC);

-- A retry carries the same submission id. Scoping the uniqueness to the
-- business and the person means one browser's token cannot suppress another
-- person's report, even if both generate the same value.
CREATE UNIQUE INDEX IF NOT EXISTS idx_problem_reports_submission
  ON problem_reports(business_id, user_id, submission_id)
  WHERE submission_id IS NOT NULL;

-- A report cannot be moved to another business or handed to another person
-- after it is written. Status, message and resolution stay writable for the
-- status workflow that arrives in a later stage.
CREATE TRIGGER IF NOT EXISTS trg_problem_reports_business_immutable
BEFORE UPDATE OF business_id ON problem_reports
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_problem_reports_user_immutable
BEFORE UPDATE OF user_id ON problem_reports
FOR EACH ROW WHEN NEW.user_id <> OLD.user_id
BEGIN SELECT RAISE(ABORT, 'user_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_problem_reports_id_immutable
BEFORE UPDATE OF report_id ON problem_reports
FOR EACH ROW WHEN NEW.report_id <> OLD.report_id
BEGIN SELECT RAISE(ABORT, 'report_id is immutable'); END;

-- ---------------------------------------------------------------------------
-- v18 — one optional screenshot per problem report
--
-- The attachment is keyed by the report id itself, so a second screenshot for
-- the same report is impossible and a screenshot cannot exist without the
-- report. The business column is checked against the report on insert and is
-- immutable afterwards. No original filename, URL or image bytes are stored in
-- the database: only the generated object name and safe dimensions.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS problem_report_attachments (
  report_id TEXT PRIMARY KEY REFERENCES problem_reports(report_id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES business(id) ON DELETE CASCADE,
  stored_name TEXT NOT NULL UNIQUE CHECK (length(stored_name) BETWEEN 10 AND 80),
  mime TEXT NOT NULL CHECK (mime = 'image/jpeg'),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 4096),
  height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 4096),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_problem_report_attachments_business
  ON problem_report_attachments(business_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_problem_report_attachments_tenant
BEFORE INSERT ON problem_report_attachments
FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM problem_reports
  WHERE report_id = NEW.report_id AND business_id = NEW.business_id
)
BEGIN SELECT RAISE(ABORT, 'attachment report is not in this business'); END;

CREATE TRIGGER IF NOT EXISTS trg_problem_report_attachments_business_immutable
BEFORE UPDATE OF business_id ON problem_report_attachments
FOR EACH ROW WHEN NEW.business_id <> OLD.business_id
BEGIN SELECT RAISE(ABORT, 'business_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_problem_report_attachments_report_immutable
BEFORE UPDATE OF report_id ON problem_report_attachments
FOR EACH ROW WHEN NEW.report_id <> OLD.report_id
BEGIN SELECT RAISE(ABORT, 'report_id is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_problem_report_attachments_name_immutable
BEFORE UPDATE OF stored_name ON problem_report_attachments
FOR EACH ROW WHEN NEW.stored_name <> OLD.stored_name
BEGIN SELECT RAISE(ABORT, 'stored_name is immutable'); END;
`;

/**
 * The columns this schema expects, one entry per column of every table.
 *
 * Why this exists: the SQLite driver applies customer-column migrations from
 * `migrate.ts`, so an existing file gains a column that a later version added.
 * The D1 driver has no such step — and it cannot have one, because the only SQL
 * it can replay is the CREATE text. `CREATE TABLE IF NOT EXISTS` is a no-op on a
 * table that already exists, so a column added to SCHEMA_SQL after a database
 * was first created never reached a deployed database. The first query that
 * selected that column then failed with `D1_ERROR: no such column`, inside the
 * page render, which is the error screen the phone showed.
 *
 * Reading the expected columns back out of the same text the CREATE statements
 * come from keeps the repair and the schema in step: there is no second list to
 * forget.
 */
export interface SchemaColumn {
  table: string;
  column: string;
  /** The column's own definition: type, defaults and constraints. */
  definition: string;
}

/** Table constraints are not columns, so a repair must skip them. */
const CONSTRAINT_START = /^(PRIMARY|UNIQUE|CHECK|FOREIGN|CONSTRAINT)\b/i;

/** Whole-line `--` comments carry prose, not SQL. */
function withoutCommentLines(script: string): string {
  return script
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
}

/** Splits a CREATE TABLE body on its top-level commas only. */
function splitColumnList(body: string): string[] {
  const chunks: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";

  for (const char of body) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      chunks.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

export function schemaColumns(sql: string = SCHEMA_SQL): SchemaColumn[] {
  const script = withoutCommentLines(sql);
  const columns: SchemaColumn[] = [];
  const header = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_]\w*)\s*\(/gi;
  let match: RegExpExecArray | null = header.exec(script);

  while (match) {
    const table = match[1];
    const start = header.lastIndex;
    let depth = 1;
    let quote: string | null = null;
    let end = start;

    for (; end < script.length; end += 1) {
      const char = script[end];
      if (quote) {
        if (char === quote) quote = null;
        continue;
      }
      if (char === "'" || char === '"' || char === "`") {
        quote = char;
        continue;
      }
      if (char === "(") depth += 1;
      else if (char === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }

    for (const raw of splitColumnList(script.slice(start, end))) {
      const chunk = raw.trim().replace(/,$/, "").trim();
      if (!chunk || CONSTRAINT_START.test(chunk)) continue;
      const parsed = /^("([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_]\w*))\s+([\s\S]+)$/.exec(chunk);
      if (!parsed) continue;
      const column = parsed[2] ?? parsed[3] ?? parsed[4] ?? parsed[5];
      const definition = (parsed[6] ?? "").trim();
      if (!column || !definition) continue;
      columns.push({ table, column, definition });
    }

    header.lastIndex = end + 1;
    match = header.exec(script);
  }

  return columns;
}

/**
 * A cheap fingerprint of the schema text.
 *
 * The deployed driver uses it to notice that the schema changed even when the
 * version string did not, which is exactly the case that broke the preview: a
 * table and four columns were added inside v16 after v16 had already shipped.
 */
export function schemaFingerprint(sql: string = SCHEMA_SQL): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < sql.length; index += 1) {
    hash ^= sql.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16).padStart(8, "0")}-${sql.length.toString(16)}`;
}

