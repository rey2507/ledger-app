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
/**
 * Engine-level settings for the SQLite driver only.
 *
 * These are deliberately outside SCHEMA_SQL: D1 rejects `journal_mode` with
 * SQLITE_AUTH (it manages WAL itself) and always enforces foreign keys. Keeping
 * the PRAGMAs separate is what lets the identical schema run on both engines.
 */
export const SQLITE_PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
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
  updated_at TEXT NOT NULL
);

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
`;
