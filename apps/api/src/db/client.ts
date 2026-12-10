import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

export function createDatabase(databaseUrl = process.env.DATABASE_URL) {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool);

  return {
    db,
    pool,
    async healthCheck() {
      await pool.query("select 1");
    },
    async close() {
      await pool.end();
    }
  };
}
