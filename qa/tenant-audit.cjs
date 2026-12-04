/**
 * Read-only tenant ownership audit.
 *
 * Answers one question about an existing database: can every row be attributed
 * to exactly one business, and does any row point across a business boundary?
 * It never writes.
 *
 *   node qa/tenant-audit.cjs [path-to-ledger.db]
 */
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const target =
  process.argv[2] || process.env.KHATA_DB_PATH || path.join(__dirname, "..", "data", "ledger.db");

console.log(`Khata tenant audit — ${target}\n`);

let db;
try {
  db = new DatabaseSync(target, { readOnly: true });
} catch (error) {
  console.error(`Cannot open the database: ${error.message}`);
  process.exit(2);
}

const all = (sql) => db.prepare(sql).all();
const hasTable = (name) =>
  all(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = '${name}'`).length > 0;

const issues = [];

function report(label, value) {
  console.log(`  ${label.padEnd(46)} ${value}`);
}

function guard(label, rows, describe) {
  if (rows.length === 0) {
    console.log(`  OK    ${label}`);
    return;
  }
  console.log(`  ISSUE ${label} — ${rows.length}`);
  issues.push(label);
  for (const row of rows.slice(0, 10)) {
    console.log(`          ${describe(row)}`);
  }
}

const version = all("PRAGMA user_version")[0]?.user_version ?? 0;
report("schema version", version);

const businesses = all("SELECT id, name, timezone FROM business");
const users = all("SELECT id, name, email, password_hash FROM users");
report("businesses", businesses.length);
report("users", users.length);
report("users with a password set", users.filter((user) => !!user.password_hash).length);

for (const business of businesses) {
  report(`timezone · ${business.name}`, business.timezone || "(none)");
}

if (!hasTable("business_members")) {
  console.log("\n  business_members does not exist yet — run the app once to migrate.");
  process.exit(1);
}

const memberships = all(
  `SELECT m.business_id, m.user_id, m.role FROM business_members m`,
);
report("memberships", memberships.length);

console.log("\nOwnership");
guard(
  "users with no business membership",
  all(
    `SELECT u.id, u.name, u.email FROM users u
     WHERE NOT EXISTS (SELECT 1 FROM business_members m WHERE m.user_id = u.id)`,
  ),
  (row) => `${row.name} <${row.email ?? "no email"}> (${row.id})`,
);

guard(
  "businesses with no members",
  all(
    `SELECT b.id, b.name FROM business b
     WHERE NOT EXISTS (SELECT 1 FROM business_members m WHERE m.business_id = b.id)`,
  ),
  (row) => `${row.name} (${row.id})`,
);

console.log("\nCross-business integrity");
guard(
  "journal lines filed against a different business than their entry",
  all(
    `SELECT jl.id FROM journal_lines jl JOIN transactions t ON t.id = jl.transaction_id
     WHERE jl.business_id <> t.business_id`,
  ),
  (row) => row.id,
);

guard(
  "journal lines with no transaction",
  all(
    `SELECT jl.id FROM journal_lines jl
     LEFT JOIN transactions t ON t.id = jl.transaction_id WHERE t.id IS NULL`,
  ),
  (row) => row.id,
);

guard(
  "attachments filed against a different business than their entry",
  all(
    `SELECT a.id FROM attachments a JOIN transactions t ON t.id = a.transaction_id
     WHERE a.business_id <> t.business_id`,
  ),
  (row) => row.id,
);

guard(
  "parties whose ledger account belongs to another business",
  all(
    `SELECT p.id FROM parties p JOIN ledger_accounts la ON la.id = p.ledger_account_id
     WHERE p.business_id <> la.business_id`,
  ),
  (row) => row.id,
);

guard(
  "transactions whose party belongs to another business",
  all(
    `SELECT t.id FROM transactions t JOIN parties p ON p.id = t.party_id
     WHERE t.party_id IS NOT NULL AND t.business_id <> p.business_id`,
  ),
  (row) => row.id,
);

guard(
  "transactions whose account belongs to another business",
  all(
    `SELECT t.id FROM transactions t JOIN financial_accounts fa ON fa.id = t.account_id
     WHERE t.account_id IS NOT NULL AND t.business_id <> fa.business_id`,
  ),
  (row) => row.id,
);

guard(
  "unbalanced entries (Σdebit ≠ Σcredit)",
  all(
    `SELECT t.id FROM transactions t JOIN journal_lines jl ON jl.transaction_id = t.id
     GROUP BY t.id HAVING SUM(jl.debit_minor) <> SUM(jl.credit_minor)`,
  ),
  (row) => row.id,
);

const totals = all(
  `SELECT COALESCE(SUM(debit_minor),0) AS debit, COALESCE(SUM(credit_minor),0) AS credit
   FROM journal_lines`,
)[0];
console.log(
  `\n  Ledger totals: Σdebit ${totals.debit} · Σcredit ${totals.credit} · ${
    totals.debit === totals.credit ? "balanced" : "UNBALANCED"
  }`,
);

const triggers = all(`SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`);
console.log(`  Tenant triggers installed: ${triggers.length}`);

console.log(
  `\n${issues.length === 0 ? "No ownership problems found." : `${issues.length} issue(s) need review.`}`,
);
process.exit(issues.length === 0 ? 0 : 1);
