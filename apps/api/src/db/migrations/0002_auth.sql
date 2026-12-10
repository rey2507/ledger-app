CREATE TABLE IF NOT EXISTS "users" (
  "id" bigserial PRIMARY KEY,
  "phone" text NOT NULL UNIQUE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "business_memberships" (
  "id" bigserial PRIMARY KEY,
  "user_id" bigint NOT NULL REFERENCES "users"("id"),
  "business_id" bigint NOT NULL REFERENCES "businesses"("id"),
  "role" text NOT NULL DEFAULT 'owner' CHECK ("role" = 'owner'),
  CONSTRAINT "business_memberships_user_business_unique" UNIQUE ("user_id", "business_id")
);

CREATE TABLE IF NOT EXISTS "otp_challenges" (
  "id" bigserial PRIMARY KEY,
  "phone" text NOT NULL,
  "code_hash" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
  "used_at" timestamp with time zone
);

CREATE TABLE IF NOT EXISTS "sessions" (
  "id" bigserial PRIMARY KEY,
  "user_id" bigint NOT NULL REFERENCES "users"("id"),
  "business_id" bigint NOT NULL REFERENCES "businesses"("id"),
  "token_hash" text NOT NULL UNIQUE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone
);

CREATE INDEX IF NOT EXISTS "otp_challenges_phone_created_at_idx" ON "otp_challenges" ("phone", "created_at");
CREATE INDEX IF NOT EXISTS "sessions_user_business_idx" ON "sessions" ("user_id", "business_id");
CREATE INDEX IF NOT EXISTS "sessions_expires_at_idx" ON "sessions" ("expires_at");
