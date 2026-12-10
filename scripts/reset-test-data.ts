import { spawnSync } from "node:child_process";

function assertResetAllowed(nodeEnv: string | undefined, args: string[]): void {
  if (nodeEnv === "production") throw new Error("Reset test data is refused in production");
  if (!args.includes("--confirm")) throw new Error("Reset test data requires --confirm");
}

assertResetAllowed(process.env.NODE_ENV, process.argv.slice(2));
const databaseName = process.env.D1_DATABASE_NAME ?? "ledger";
const sql = `PRAGMA foreign_keys=ON;
DELETE FROM sessions; DELETE FROM otp_challenges; DELETE FROM business_memberships; DELETE FROM users;
DELETE FROM journal_lines; DELETE FROM journal_entries; DELETE FROM contacts; DELETE FROM accounts; DELETE FROM businesses;
INSERT INTO businesses (id, name) VALUES (1, 'Default business');
INSERT INTO accounts (business_id, code, name, kind) VALUES (1, 'cash', 'Cash', 'asset'), (1, 'sales', 'Sales', 'income'), (1, 'customer_receivable', 'Customer receivable', 'receivable'), (1, 'unallocated_customer_credit', 'Unallocated customer credit', 'liability');`;
const result = spawnSync("npx", ["wrangler", "d1", "execute", databaseName, "--local", "--command", sql, "--config", "wrangler.jsonc"], { stdio: "inherit", shell: true });
if (result.status !== 0) process.exit(result.status ?? 1);
console.log("Staging test data reset completed.");
