CREATE TABLE IF NOT EXISTS "businesses" (
  "id" bigserial PRIMARY KEY,
  "name" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "contacts" (
  "id" bigserial PRIMARY KEY,
  "business_id" bigint NOT NULL REFERENCES "businesses"("id"),
  "name" text NOT NULL,
  "phone" text,
  "city" text,
  "city_status" text DEFAULT 'unknown' NOT NULL CHECK ("city_status" IN ('known', 'unknown')),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "accounts" (
  "id" bigserial PRIMARY KEY,
  "business_id" bigint NOT NULL REFERENCES "businesses"("id"),
  "code" text NOT NULL,
  "name" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('asset', 'income', 'receivable', 'liability')),
  CONSTRAINT "accounts_business_code_unique" UNIQUE ("business_id", "code")
);

CREATE TABLE IF NOT EXISTS "journal_entries" (
  "id" bigserial PRIMARY KEY,
  "business_id" bigint NOT NULL REFERENCES "businesses"("id"),
  "idempotency_key" text NOT NULL,
  "entry_type" text NOT NULL CHECK ("entry_type" IN ('sale', 'collection', 'reversal')),
  "occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
  "reversal_of" bigint REFERENCES "journal_entries"("id"),
  CONSTRAINT "journal_entries_business_idempotency_unique" UNIQUE ("business_id", "idempotency_key")
);

CREATE TABLE IF NOT EXISTS "journal_lines" (
  "id" bigserial PRIMARY KEY,
  "business_id" bigint NOT NULL REFERENCES "businesses"("id"),
  "journal_entry_id" bigint NOT NULL REFERENCES "journal_entries"("id"),
  "account_id" bigint NOT NULL REFERENCES "accounts"("id"),
  "contact_id" bigint REFERENCES "contacts"("id"),
  "amount_paise" bigint NOT NULL CHECK ("amount_paise" > 0),
  "side" text NOT NULL CHECK ("side" IN ('debit', 'credit'))
);

INSERT INTO "businesses" ("id", "name") VALUES (1, 'Default business') ON CONFLICT ("id") DO NOTHING;
INSERT INTO "accounts" ("business_id", "code", "name", "kind") VALUES
  (1, 'cash', 'Cash', 'asset'),
  (1, 'sales', 'Sales', 'income'),
  (1, 'customer_receivable', 'Customer receivable', 'receivable'),
  (1, 'unallocated_customer_credit', 'Unallocated customer credit', 'liability')
ON CONFLICT ("business_id", "code") DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS "journal_entries_one_reversal_per_entry" ON "journal_entries" ("business_id", "reversal_of") WHERE "reversal_of" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "contacts_business_id_idx" ON "contacts" ("business_id", "id");
CREATE INDEX IF NOT EXISTS "journal_entries_business_id_idx" ON "journal_entries" ("business_id", "id");
CREATE INDEX IF NOT EXISTS "journal_lines_business_account_contact_idx" ON "journal_lines" ("business_id", "account_id", "contact_id");

SELECT setval(pg_get_serial_sequence('businesses', 'id'), GREATEST((SELECT COALESCE(MAX(id), 1) FROM businesses), 1));
