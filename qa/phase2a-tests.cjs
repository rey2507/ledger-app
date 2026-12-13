/**
 * Khata — Phase 2A: contact roles, sides and structured city.
 *
 * One disposable database, built in the shape it had at schema v15, migrated to
 * v16 and then used through the real services. Covers:
 *
 *   · v16 migration: backup, additive only, no figure moves, idempotent
 *   · a fresh install and a migrated database have the same party shape
 *   · one contact with two financial sides: two accounts, two balances, no netting
 *   · a label such as distributor creates no account and no money
 *   · a buyer-only contact refuses a supplier bill, and the reverse
 *   · the last financial role cannot be removed
 *   · city: known, unknown and unreviewed; never parsed from the address
 *   · tenant triggers refuse a foreign role or an account of the wrong kind
 *
 *   node qa/phase2a-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const { ROOT } = require("./lib/ts-hook.cjs");
const { SCHEMA_SQL } = require(path.join(ROOT, "src/lib/db/schema.ts"));
const { migrateDatabase, SCHEMA_VERSION } = require(path.join(ROOT, "src/lib/db/migrate.ts"));

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-phase2a-"));
const dbPath = path.join(workDir, "ledger.db");
const backupDir = path.join(workDir, "backups");

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: !!condition, detail });
  console.log(`  ${condition ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
function section(title) {
  console.log(`\n${title}`);
}

const AT = "2026-04-01T09:00:00.000Z";
const BIZ = "biz-phase2a";

/* -------------------------------------------------------------------------- */
/* 1. A database in the v15 shape, with real rows in it                        */
/* -------------------------------------------------------------------------- */

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA foreign_keys = ON");
db.exec(SCHEMA_SQL);
// Build the current version, then take v16 back out so the fixture is a true
// v15 database: no role tables and no place columns.
migrateDatabase(db, { dbPath, backupDir, log: () => {} });

db.prepare(
  `INSERT INTO business (id, name, currency, locale, timezone, created_at, updated_at)
   VALUES (?, 'Phase 2A Books', 'INR', 'en', 'Asia/Kolkata', ?, ?)`,
).run(BIZ, AT, AT);
db.prepare(`INSERT INTO users (id, name, role, created_at) VALUES ('usr-test', 'Test owner', 'owner', ?)`).run(
  AT,
);

const ledger = (id, code, name, kind) =>
  db
    .prepare(
      `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    )
    .run(id, BIZ, code, name, kind, AT);

ledger("la-cus", "AR-OLD", "Old buyer", "receivable");
ledger("la-sup", "AP-OLD", "Old supplier", "payable");
ledger("la-cash", "AST-CASH", "Cash", "asset");
ledger("la-sale", "INC-SALE", "Sales", "income");
ledger("la-buy", "EXP-BUY", "Purchases", "expense");

db.prepare(
  `INSERT INTO financial_accounts (id, business_id, ledger_account_id, name, kind,
     opening_balance_minor, is_archived, sort_order, created_at, updated_at)
   VALUES ('acc-cash', ?, 'la-cash', 'Cash box', 'cash', 0, 0, 1, ?, ?)`,
).run(BIZ, AT, AT);

db.prepare(
  `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, address, is_archived, created_at, updated_at)
   VALUES ('p-old-cus', ?, 'la-cus', 'customer', 'Ravi', 'Whitefield, Bengaluru', 0, ?, ?)`,
).run(BIZ, AT, AT);
db.prepare(
  `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, address, is_archived, created_at, updated_at)
   VALUES ('p-old-sup', ?, 'la-sup', 'supplier', 'Meghna', 'Hoodi', 0, ?, ?)`,
).run(BIZ, AT, AT);

for (const [id, kind, name, ledgerId] of [
  ["cat-sale", "income", "Sales", "la-sale"],
  ["cat-buy", "expense", "Purchases", "la-buy"],
]) {
  db.prepare(
    `INSERT INTO categories (id, business_id, ledger_account_id, kind, name, is_archived, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
  ).run(id, BIZ, ledgerId, kind, name, AT);
}

const post = (id, ref, type, amount, description, lines, partyId = null, categoryId = null) => {
  db.prepare(
    `INSERT INTO transactions (id, business_id, ref, type, occurred_at, business_date, amount_minor,
       currency, description, party_id, category_id, status, verification_status, verification_source,
       verification_authority, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, '2026-04-01', ?, 'INR', ?, ?, ?, 'posted', 'unverified', 'manual_entry', 'none', ?, ?)`,
  ).run(id, BIZ, ref, type, AT, amount, description, partyId, categoryId, AT, AT);
  lines.forEach(([account, debit, credit], index) => {
    db.prepare(
      `INSERT INTO journal_lines (id, business_id, transaction_id, ledger_account_id, debit_minor,
         credit_minor, memo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'fixture', ?)`,
    ).run(`${id}-l${index}`, BIZ, id, account, debit, credit, AT);
  });
};

post("t-sale", "S-1", "credit_sale", 1_000_000, "Old credit sale", [
  ["la-cus", 1_000_000, 0],
  ["la-sale", 0, 1_000_000],
], "p-old-cus", "cat-sale");
post("t-buy", "P-1", "credit_purchase", 800_000, "Old supplier bill", [
  ["la-buy", 800_000, 0],
  ["la-sup", 0, 800_000],
], "p-old-sup", "cat-buy");
post("t-in", "R-1", "money_in", 400_000, "Old receipt", [
  ["la-cash", 400_000, 0],
  ["la-cus", 0, 400_000],
], "p-old-cus");

const totals = () =>
  db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM transactions) AS transactions,
         (SELECT COUNT(*) FROM journal_lines) AS lines,
         (SELECT COALESCE(SUM(debit_minor), 0) FROM journal_lines) AS debits,
         (SELECT COALESCE(SUM(credit_minor), 0) FROM journal_lines) AS credits,
         (SELECT COUNT(*) FROM parties) AS parties`,
    )
    .get();
const before = totals();

db.exec(`DROP TABLE IF EXISTS party_roles;`);
db.exec(`DROP TABLE IF EXISTS party_accounts;`);
for (const column of ["city", "state", "pincode", "city_status"]) {
  db.exec(`ALTER TABLE parties DROP COLUMN ${column};`);
}
db.exec(`PRAGMA user_version = 15`);

const partyColumns = () =>
  db.prepare(`PRAGMA table_info(parties)`).all().map((row) => row.name);

/* -------------------------------------------------------------------------- */
/* 2. Migration to v16                                                         */
/* -------------------------------------------------------------------------- */

section("Migration v15 → v16");

check(
  "the fixture is a v15 database",
  db.prepare(`PRAGMA user_version`).get().user_version === 15 &&
    !partyColumns().includes("city"),
  partyColumns().join(","),
);
check(
  "v16 tables do not exist before the migration",
  db
    .prepare(
      `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'
       AND name IN ('party_roles','party_accounts')`,
    )
    .get().n === 0,
);

const migrated = migrateDatabase(db, { dbPath, backupDir, log: () => {} });

check("the migration reports v15 → v16", migrated.from === 15 && migrated.to === 16, `${migrated.from} → ${migrated.to}`);
check("the schema version is 16", db.prepare(`PRAGMA user_version`).get().user_version === SCHEMA_VERSION);
check("a backup was written before the change", !!migrated.backupPath && fs.existsSync(migrated.backupPath), migrated.backupPath ?? "none");

const after = totals();
check(
  "no transaction, line, amount or party changed",
  JSON.stringify(before) === JSON.stringify(after),
  `${JSON.stringify(before)} vs ${JSON.stringify(after)}`,
);
check(
  "every old contact has exactly one role row",
  db.prepare(`SELECT COUNT(*) AS n FROM party_roles`).get().n === before.parties,
  String(db.prepare(`SELECT COUNT(*) AS n FROM party_roles`).get().n),
);
check(
  "every old contact has exactly one account row",
  db.prepare(`SELECT COUNT(*) AS n FROM party_accounts`).get().n === before.parties,
  String(db.prepare(`SELECT COUNT(*) AS n FROM party_accounts`).get().n),
);
check(
  "a buyer kept the customer side and a supplier kept the supplier side",
  db.prepare(`SELECT role FROM party_roles WHERE party_id = 'p-old-cus'`).get()?.role === "customer" &&
    db.prepare(`SELECT role FROM party_roles WHERE party_id = 'p-old-sup'`).get()?.role === "supplier",
);
check(
  "each account row points at the contact's own account",
  db.prepare(`SELECT ledger_account_id AS a FROM party_accounts WHERE party_id = 'p-old-cus'`).get()?.a === "la-cus" &&
    db.prepare(`SELECT ledger_account_id AS a FROM party_accounts WHERE party_id = 'p-old-sup'`).get()?.a === "la-sup",
);
check(
  "no city was parsed from an address",
  db.prepare(`SELECT COUNT(*) AS n FROM parties WHERE city IS NOT NULL`).get().n === 0,
);
check(
  "every contact is unreviewed, not guessed",
  db.prepare(`SELECT COUNT(*) AS n FROM parties WHERE city_status <> 'unreviewed'`).get().n === 0,
);

const again = migrateDatabase(db, { dbPath, backupDir, log: () => {} });
check(
  "a second run applies nothing",
  again.applied.length === 0 && again.backupPath === null,
  JSON.stringify(again.applied),
);

// The two paths must produce the same party shape.
const freshPath = path.join(workDir, "fresh.db");
const fresh = new DatabaseSync(freshPath);
fresh.exec(SCHEMA_SQL);
check(
  "a fresh install has the same party columns as a migrated database",
  JSON.stringify(fresh.prepare(`PRAGMA table_info(parties)`).all().map((row) => row.name)) ===
    JSON.stringify(partyColumns()),
);
check(
  "a fresh install has the same v16 tables",
  fresh
    .prepare(
      `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'
       AND name IN ('party_roles','party_accounts')`,
    )
    .get().n === 2,
);
fresh.close();

db.close();

/* -------------------------------------------------------------------------- */
/* 3. Roles and sides, through the real services                               */
/* -------------------------------------------------------------------------- */

process.env.KHATA_DB_PATH = dbPath;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");

const { all, one, run } = require(path.join(ROOT, "src/lib/db/index.ts"));
const { createPartyRecord } = require(path.join(ROOT, "src/lib/parties/service.ts"));
const { createTransaction } = require(path.join(ROOT, "src/lib/ledger.ts"));
const {
  addPartyRole,
  listPartyRoles,
  parseCityInput,
  removePartyRole,
} = require(path.join(ROOT, "src/lib/parties/accounts.ts"));
const {
  getParty,
  listParties,
  outstandingOf,
  advanceOf,
} = require(path.join(ROOT, "src/lib/queries/parties.ts"));
const { getFinancialSummary } = require(path.join(ROOT, "src/lib/finance/summary.ts"));

const ACTOR = "usr-test";
const postEntry = (input) =>
  createTransaction(
    {
      date: "2026-04-01",
      time: "12:00",
      notes: "",
      partyId: "",
      categoryId: "",
      accountId: "",
      counterAccountId: "",
      method: "",
      referenceNo: "",
      dueDate: "",
      verificationStatus: "unverified",
      verificationSource: "manual_entry",
      evidenceRef: "",
      ...input,
    },
    { businessId: BIZ, actor: ACTOR },
  );

(async () => {
  section("One contact, two roles");

  const dual = await createPartyRecord({
    businessId: BIZ,
    actor: ACTOR,
    kind: "customer",
    name: "Anand Traders",
    roles: ["customer", "supplier", "distributor"],
    city: "Whitefield",
  });

  const dualRoles = await listPartyRoles(BIZ, dual.id);
  check(
    "the contact holds both financial roles and the label",
    ["customer", "supplier", "distributor"].every((role) => dualRoles.includes(role)),
    dualRoles.join(","),
  );
  check(
    "the duplicate contact rule was not needed: one contact, one row",
    (await all(`SELECT id FROM parties WHERE business_id = ? AND name = 'Anand Traders'`, [BIZ])).length === 1,
  );
  check(
    "two financial sides created exactly two accounts",
    (await all(`SELECT side FROM party_accounts WHERE party_id = ? ORDER BY side`, [dual.id])).length === 2,
  );
  check(
    "the distributor label created no third account",
    (
      await all(`SELECT side FROM party_accounts WHERE party_id = ?`, [dual.id])
    ).length === 2,
  );

  const sale = await postEntry({
    type: "credit_sale",
    amount: "10000.00",
    description: "Credit sale to Anand",
    partyId: dual.id,
    categoryId: "cat-sale",
  });
  const bill = await postEntry({
    type: "credit_purchase",
    amount: "8000.00",
    description: "Supplier bill from Anand",
    partyId: dual.id,
    categoryId: "cat-buy",
  });
  check("both sides can be posted for one contact", sale.ok && bill.ok, JSON.stringify([sale, bill]));

  const saleAccounts = (
    await all(
      `SELECT DISTINCT jl.ledger_account_id AS id FROM journal_lines jl
       JOIN transactions t ON t.id = jl.transaction_id
       JOIN ledger_accounts la ON la.id = jl.ledger_account_id
       WHERE t.id = ? AND la.kind = 'receivable'`,
      [sale.id],
    )
  ).map((row) => row.id);
  const billAccounts = (
    await all(
      `SELECT DISTINCT jl.ledger_account_id AS id FROM journal_lines jl
       JOIN transactions t ON t.id = jl.transaction_id
       JOIN ledger_accounts la ON la.id = jl.ledger_account_id
       WHERE t.id = ? AND la.kind = 'payable'`,
      [bill.id],
    )
  ).map((row) => row.id);
  check("the sale posted to a receivable account", saleAccounts.length === 1);
  check("the bill posted to a payable account", billAccounts.length === 1);
  check("the two sides use different accounts", saleAccounts[0] !== billAccounts[0]);

  const party = await getParty(BIZ, dual.id);
  check("the contact shows a separate receivable", party.receivable_net === 1_000_000, String(party.receivable_net));
  check("the contact shows a separate payable", party.payable_net === -800_000, String(party.payable_net));
  check(
    "the two sides are not netted",
    outstandingOf(party, "customer") === 1_000_000 && outstandingOf(party, "supplier") === 800_000,
    `${outstandingOf(party, "customer")} / ${outstandingOf(party, "supplier")}`,
  );
  check(
    "the ledger total is the sum of both sides",
    party.ledger_net === 200_000,
    String(party.ledger_net),
  );

  const summary = await getFinancialSummary(BIZ, "2026-04-01", "2026-04-30");
  check(
    "receivables and payables keep both sides separate in reports",
    summary.receivables >= 1_000_000 && summary.payables >= 800_000,
    `${summary.receivables} / ${summary.payables}`,
  );

  const listCustomer = await listParties(BIZ, "customer");
  const listSupplier = await listParties(BIZ, "supplier");
  check(
    "the dual contact appears once in each list, never twice in one",
    listCustomer.filter((row) => row.id === dual.id).length === 1 &&
      listSupplier.filter((row) => row.id === dual.id).length === 1,
  );
  check(
    "the list shows the balance for the side it was opened from",
    outstandingOf(listSupplier.find((row) => row.id === dual.id), "supplier") === 800_000,
  );

  section("Role limits");

  const buyerOnly = await createPartyRecord({
    businessId: BIZ,
    actor: ACTOR,
    kind: "customer",
    name: "Buyer Only",
  });
  const buyerBill = await postEntry({
    type: "credit_purchase",
    amount: "500.00",
    description: "Should be refused",
    partyId: buyerOnly.id,
    categoryId: "cat-buy",
  });
  const buyerPaymentOut = await postEntry({
    type: "money_out",
    amount: "500.00",
    description: "Should be refused",
    partyId: buyerOnly.id,
    accountId: "acc-cash",
  });
  check("a buyer cannot be posted a supplier bill", buyerBill.ok === false);
  check("a buyer cannot be paid as a supplier", buyerPaymentOut.ok === false);

  const supplierOnly = await createPartyRecord({
    businessId: BIZ,
    actor: ACTOR,
    kind: "supplier",
    name: "Supplier Only",
  });
  const supplierReceipt = await postEntry({
    type: "money_in",
    amount: "500.00",
    description: "Should be refused",
    partyId: supplierOnly.id,
    accountId: "acc-cash",
  });
  check("a supplier cannot be posted a customer receipt", supplierReceipt.ok === false);

  const lastRole = await removePartyRole(BIZ, buyerOnly.id, "customer");
  check(
    "the last financial role cannot be removed",
    lastRole.ok === false && lastRole.reason === "last_financial_role",
  );

  await addPartyRole(BIZ, buyerOnly.id, "stockist");
  const labelOnly = await removePartyRole(BIZ, buyerOnly.id, "stockist");
  check("a label can be removed", labelOnly.ok === true);

  section("City states");

  const known = parseCityInput({ city: "  Pune ", pincode: "411001" });
  check(
    "a typed city is known and trimmed",
    known.ok && known.fields.city === "Pune" && known.fields.city_status === "known",
  );
  const unknown = parseCityInput({ city: "", cityUnknown: true });
  check(
    "not known is stored as unknown, not as an empty guess",
    unknown.ok && unknown.fields.city === null && unknown.fields.city_status === "unknown",
  );
  const unreviewed = parseCityInput({ city: "", address: "Kundalahalli Gate" });
  check(
    "a blank city stays unreviewed and is never read from the address",
    unreviewed.ok && unreviewed.fields.city === null && unreviewed.fields.city_status === "unreviewed",
  );
  check("a short PIN code is refused", parseCityInput({ city: "Pune", pincode: "4110" }).ok === false);
  check(
    "a city and 'not known' together are refused",
    parseCityInput({ city: "Pune", cityUnknown: true }).ok === false,
  );

  const fromAddress = await createPartyRecord({
    businessId: BIZ,
    actor: ACTOR,
    kind: "supplier",
    name: "No City Co",
    address: "Hoskote, Karnataka",
  });
  const noCity = await getParty(BIZ, fromAddress.id);
  check(
    "a saved contact with only an address has no city",
    noCity.city === null && noCity.city_status === "unreviewed",
    `${noCity.city} / ${noCity.city_status}`,
  );

  section("Tenant and side guards");

  let tenantRefused = false;
  try {
    await run(
      `INSERT INTO party_roles (id, business_id, party_id, role, created_at)
       VALUES ('x-role', 'biz-other', ?, 'supplier', ?)`,
      [dual.id, AT],
    );
  } catch {
    tenantRefused = true;
  }
  check("a role row cannot point at another business", tenantRefused);

  let wrongSideRefused = false;
  try {
    await run(
      `INSERT INTO party_accounts (id, business_id, party_id, side, ledger_account_id, created_at)
       VALUES ('x-acc', ?, 'p-old-sup', 'supplier', 'la-cus', ?)`,
      [BIZ, AT],
    );
  } catch {
    wrongSideRefused = true;
  }
  check("a supplier side cannot point at a receivable account", wrongSideRefused);

  const failed = results.filter((row) => !row.ok);
  console.log(
    `\n${results.length - failed.length} passed, ${failed.length} failed (of ${results.length})`,
  );
  if (failed.length) {
    for (const row of failed) console.log(`  FAIL  ${row.name}${row.detail ? ` — ${row.detail}` : ""}`);
    process.exitCode = 1;
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
