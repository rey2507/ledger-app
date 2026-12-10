import { bigint, bigserial, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const schemaHealth = pgTable("schema_health", {
  id: integer("id").primaryKey().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const businesses = pgTable("businesses", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const contacts = pgTable("contacts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  name: text("name").notNull(),
  phone: text("phone"),
  city: text("city"),
  cityStatus: text("city_status").notNull().default("unknown"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const accounts = pgTable("accounts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  kind: text("kind").notNull()
});

export const journalEntries = pgTable("journal_entries", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  entryType: text("entry_type").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  reversalOf: bigint("reversal_of", { mode: "number" })
});

export const journalLines = pgTable("journal_lines", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  journalEntryId: bigint("journal_entry_id", { mode: "number" }).notNull(),
  accountId: bigint("account_id", { mode: "number" }).notNull(),
  contactId: bigint("contact_id", { mode: "number" }),
  amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
  side: text("side").notNull()
});

export const users = pgTable("users", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  phone: text("phone").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const businessMemberships = pgTable("business_memberships", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" }).notNull(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  role: text("role").notNull().default("owner")
});

export const otpChallenges = pgTable("otp_challenges", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  phone: text("phone").notNull(),
  codeHash: text("code_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  usedAt: timestamp("used_at", { withTimezone: true })
});

export const sessions = pgTable("sessions", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" }).notNull(),
  businessId: bigint("business_id", { mode: "number" }).notNull(),
  tokenHash: text("token_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true })
});
