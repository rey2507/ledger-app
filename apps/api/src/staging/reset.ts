import type { Pool } from "pg";

export function assertResetAllowed(nodeEnv: string | undefined, args: string[]): void {
  if (nodeEnv === "production") throw new Error("Reset test data is refused in production");
  if (!args.includes("--confirm")) throw new Error("Reset test data requires --confirm");
}

export async function resetStagingData(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("TRUNCATE sessions, otp_challenges, business_memberships, users, journal_lines, journal_entries, contacts, accounts, businesses RESTART IDENTITY CASCADE");
    await client.query("INSERT INTO businesses (id, name) VALUES (1, 'Default business')");
    await client.query("INSERT INTO accounts (business_id, code, name, kind) VALUES (1, 'cash', 'Cash', 'asset'), (1, 'sales', 'Sales', 'income'), (1, 'customer_receivable', 'Customer receivable', 'receivable'), (1, 'unallocated_customer_credit', 'Unallocated customer credit', 'liability')");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
