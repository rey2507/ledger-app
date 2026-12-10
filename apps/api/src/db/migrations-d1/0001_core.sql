CREATE TABLE IF NOT EXISTS schema_health (id INTEGER PRIMARY KEY CHECK (id = 1), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
INSERT OR IGNORE INTO schema_health (id) VALUES (1);

CREATE TABLE IF NOT EXISTS businesses (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, business_id INTEGER NOT NULL REFERENCES businesses(id), name TEXT NOT NULL, phone TEXT, city TEXT, city_status TEXT NOT NULL DEFAULT 'unknown' CHECK (city_status IN ('known','unknown')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, business_id INTEGER NOT NULL REFERENCES businesses(id), code TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('asset','income','receivable','liability')), UNIQUE (business_id, code));
CREATE TABLE IF NOT EXISTS journal_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, business_id INTEGER NOT NULL REFERENCES businesses(id), idempotency_key TEXT NOT NULL, entry_type TEXT NOT NULL CHECK (entry_type IN ('sale','collection','reversal')), occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reversal_of INTEGER REFERENCES journal_entries(id), UNIQUE (business_id, idempotency_key));
CREATE TABLE IF NOT EXISTS journal_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, business_id INTEGER NOT NULL REFERENCES businesses(id), journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id), account_id INTEGER NOT NULL REFERENCES accounts(id), contact_id INTEGER REFERENCES contacts(id), amount_paise INTEGER NOT NULL CHECK (amount_paise > 0), side TEXT NOT NULL CHECK (side IN ('debit','credit')));
CREATE UNIQUE INDEX IF NOT EXISTS journal_entries_one_reversal_per_entry ON journal_entries (business_id, reversal_of) WHERE reversal_of IS NOT NULL;
CREATE INDEX IF NOT EXISTS contacts_business_id_idx ON contacts (business_id, id);
CREATE INDEX IF NOT EXISTS journal_entries_business_id_idx ON journal_entries (business_id, id);
CREATE INDEX IF NOT EXISTS journal_lines_business_account_contact_idx ON journal_lines (business_id, account_id, contact_id);

INSERT OR IGNORE INTO businesses (id, name) VALUES (1, 'Default business');
INSERT OR IGNORE INTO accounts (business_id, code, name, kind) VALUES (1, 'cash', 'Cash', 'asset'), (1, 'sales', 'Sales', 'income'), (1, 'customer_receivable', 'Customer receivable', 'receivable'), (1, 'unallocated_customer_credit', 'Unallocated customer credit', 'liability');
