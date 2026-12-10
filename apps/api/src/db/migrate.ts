import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "./client.js";

const database = createDatabase();
await migrate(database.db, { migrationsFolder: "apps/api/src/db/migrations" });
await database.close();
