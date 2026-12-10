import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./apps/api/src/db/d1-schema.ts",
  out: "./apps/api/src/db/migrations-d1"
});
