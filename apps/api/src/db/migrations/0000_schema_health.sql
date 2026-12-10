CREATE TABLE IF NOT EXISTS "schema_health" (
  "id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
