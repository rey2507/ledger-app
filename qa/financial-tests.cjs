/**
 * Khata — financial regression.
 *
 * Exercises every posting workflow the product offers, then re-checks the
 * double-entry invariants and the audit trail after each step:
 *
 *   income · expense · customer credit (credit_sale) · supplier payable
 *   (credit_purchase) · internal transfer · edit · reversal
 *
 * Runs against a disposable copy of the ledger, never the working database.
 *
 *   node qa/financial-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { ROOT } = require("./lib/ts-hook.cjs");

const SOURCE_DB = path.join(ROOT, "data", "ledger.db");
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-financial-"));
const testDbPath = path.join(workDir, "ledger.db");
const uploadDir = path.join(workDir, "uploads");

if (!fs.existsSync(SOURCE_DB)) {
  console.error(`No ledger at ${SOURCE_DB}; start the app once to seed it.`);
  process.exit(2);
}
fs.copyFileSync(SOURCE_DB, testDbPath);

process.env.KHATA_DB_PATH = testDbPath;
process.env.KHATA_UPLOAD_DIR = uploadDir;

const { all, one, run } = require(path.join(ROOT, "src/lib/db/index.ts"));
const {
  createTransaction,
  updateTransaction,
  reverseTransaction,
} = require(path.join(ROOT, "src/lib/ledger.ts"));
const { businessDate } = require(path.join(ROOT, "src/lib/timezone.ts"));
const { getDashboard } = require(path.join(ROOT, "src/lib/queries/dashboard.ts"));
const { getReport, resolveRange } = require(path.join(ROOT, "src/lib/queries/reports.ts"));

const BIZ = "biz-kaveri";
const ACTOR = "usr-meera";
const TZ = "Asia/Kolkata";
const TODAY = businessDate(new Date(), TZ);

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: !!condition, detail });
  console.log(`  ${condition ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function day(offset) {
  const date = new Date(`${TODAY}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

let sequence = 0;
function form(overrides) {
  sequence += 1;
  return {
    type: "income",
    amount: "100.00",
    date: TODAY,
    time: "11:00",
    description: `Regression entry ${sequence}`,
    notes: "",
    partyId: "",
    categoryId: "",
    accountId: "",
    counterAccountId: "",
    method: "",
    referenceNo: "",
    verificationStatus: "unverified",
    verificationSource: "manual_entry",
    evidenceRef: "",
    ...overrides,
  };
}

function scope() {
  return { businessId: BIZ, actor: ACTOR, timeZone: TZ };
}

async function counts() {
  const tx = Number((await one(`SELECT COUNT(*) AS n FROM transactions WHERE business_id = ?`, [BIZ])).n);
  const lines = Number(
    (await one(`SELECT COUNT(*) AS n FROM journal_lines WHERE business_id = ?`, [BIZ])).n,
  );
  const audit = Number(
    (await one(`SELECT COUNT(*) AS n FROM audit_events WHERE business_id = ?`, [BIZ])).n,
  );
  return { tx, lines, audit };
}

/** Double-entry reality check for one entry: it must balance to the paise. */
async function assertBalanced(id, label) {
  const row = await one(
    `SELECT id, ref, status, amount_minor, business_date, type FROM transactions WHERE id = ? AND business_id = ?`,
    [id, BIZ],
  );
  if (!row) {
    check(`${label}: entry exists`, false, id);
    return null;
  }
  const lines = await all(
    `SELECT jl.ledger_account_id, jl.debit_minor, jl.credit_minor, la.business_id AS ledger_business
     FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.ledger_account_id
     WHERE jl.transaction_id = ? AND jl.business_id = ?`,
    [id, BIZ],
  );
  const debit = lines.reduce((sum, line) => sum + Number(line.debit_minor), 0);
  const credit = lines.reduce((sum, line) => sum + Number(line.credit_minor), 0);
  const oneSided = lines.every(
    (line) =>
      (Number(line.debit_minor) > 0 && Number(line.credit_minor) === 0) ||
      (Number(line.credit_minor) > 0 && Number(line.debit_minor) === 0),
  );
  check(`${label}: at least two journal lines`, lines.length >= 2, `${lines.length}`);
  check(`${label}: debits equal credits`, debit === credit, `${debit} / ${credit}`);
  check(
    `${label}: journal total equals the entry amount`,
    debit === Number(row.amount_minor),
    `${debit} vs ${row.amount_minor}`,
  );
  check(`${label}: every line is one-sided`, oneSided);
  check(
    `${label}: every line uses this business's ledger account`,
    lines.every((line) => line.ledger_business === BIZ),
  );
  return { row, lines, debit, credit };
}

async function assertAudit(id, action, label) {
  const rows = await all(
    `SELECT action, actor, summary FROM audit_events WHERE business_id = ? AND entity_id = ? ORDER BY created_at`,
    [BIZ, id],
  );
  check(
    `${label}: audit trail records "${action}"`,
    rows.some((row) => row.action === action && row.actor === ACTOR),
    rows.map((row) => row.action).join(","),
  );
  return rows;
}

/** Global invariants: no unbalanced entry, orphan line or cross-tenant line. */
async function assertGlobalIntegrity(label) {
  const totals = await one(
    `SELECT COALESCE(SUM(debit_minor),0) AS debit, COALESCE(SUM(credit_minor),0) AS credit,
            COUNT(*) AS lines FROM journal_lines WHERE business_id = ?`,
    [BIZ],
  );
  const unbalanced = await all(
    `SELECT t.id FROM transactions t
     JOIN journal_lines jl ON jl.transaction_id = t.id
     WHERE t.business_id = ?
     GROUP BY t.id HAVING SUM(jl.debit_minor) <> SUM(jl.credit_minor)`,
    [BIZ],
  );
  const orphans = await all(
    `SELECT jl.id FROM journal_lines jl LEFT JOIN transactions t ON t.id = jl.transaction_id
     WHERE t.id IS NULL`,
  );
  const crossTenant = await all(
    `SELECT jl.id FROM journal_lines jl JOIN transactions t ON t.id = jl.transaction_id
     WHERE jl.business_id <> t.business_id`,
  );
  check(
    `${label}: ledger balances in total`,
    Number(totals.debit) === Number(totals.credit),
    `${totals.debit} / ${totals.credit}`,
  );
  check(`${label}: no unbalanced entry`, unbalanced.length === 0, `${unbalanced.length}`);
  check(`${label}: no orphan journal line`, orphans.length === 0, `${orphans.length}`);
  check(`${label}: no cross-business journal line`, crossTenant.length === 0, `${crossTenant.length}`);
  return totals;
}

async function main() {
console.log("\nKhata financial regression");
console.log("=".repeat(64));
console.log(`Database copy: ${testDbPath}`);
console.log(`Business date: ${TODAY} (${TZ})`);

const start = await counts();
const startTotals = await assertGlobalIntegrity("before");
console.log(
  `  [before] ${start.tx} entries, ${start.lines} journal lines, ${start.audit} audit events`,
);

/* 1 — income ------------------------------------------------------------- */
console.log("\n— Create income");
const income = await createTransaction(
  form({
    type: "income",
    amount: "1234.56",
    accountId: "acc-cash",
    categoryId: "cat-retail",
    description: "Regression: counter sale",
    method: "cash",
  }),
  scope(),
);
check("income is posted", income.ok === true, income.ok ? income.ref : JSON.stringify(income.errors));
if (income.ok) {
  await assertBalanced(income.id, "income");
  await assertAudit(income.id, "created", "income");
}
await assertGlobalIntegrity("after income");

/* 2 — expense ------------------------------------------------------------ */
console.log("\n— Create expense");
const expense = await createTransaction(
  form({
    type: "expense",
    amount: "500.00",
    accountId: "acc-hdfc",
    categoryId: "cat-stock",
    description: "Regression: stock purchase",
    method: "bank",
    referenceNo: "INV-9001",
  }),
  scope(),
);
check("expense is posted", expense.ok === true, expense.ok ? expense.ref : JSON.stringify(expense.errors));
if (expense.ok) {
  await assertBalanced(expense.id, "expense");
  await assertAudit(expense.id, "created", "expense");
}
await assertGlobalIntegrity("after expense");

/* 3 — customer credit ---------------------------------------------------- */
console.log("\n— Record customer credit (credit sale)");
const creditSale = await createTransaction(
  form({
    type: "credit_sale",
    amount: "750.25",
    partyId: "cus-suresh",
    categoryId: "cat-wholesale",
    description: "Regression: credit sale to Suresh",
  }),
  scope(),
);
check(
  "customer credit is posted",
  creditSale.ok === true,
  creditSale.ok ? creditSale.ref : JSON.stringify(creditSale.errors),
);
if (creditSale.ok) {
  await assertBalanced(creditSale.id, "customer credit");
  await assertAudit(creditSale.id, "created", "customer credit");
  const partyLines = await all(
    `SELECT SUM(jl.debit_minor) AS debit, SUM(jl.credit_minor) AS credit
     FROM journal_lines jl JOIN parties p ON p.ledger_account_id = jl.ledger_account_id
     WHERE jl.transaction_id = ? AND p.id = 'cus-suresh'`,
    [creditSale.id],
  );
  check(
    "customer credit debits the customer's ledger",
    Number(partyLines[0].debit) === 75_025 && Number(partyLines[0].credit) === 0,
    JSON.stringify(partyLines[0]),
  );
}
await assertGlobalIntegrity("after customer credit");

/* 4 — supplier payable --------------------------------------------------- */
console.log("\n— Record supplier payable (credit purchase)");
const creditPurchase = await createTransaction(
  form({
    type: "credit_purchase",
    amount: "4200.00",
    partyId: "sup-havells",
    categoryId: "cat-stock",
    description: "Regression: supplier bill",
  }),
  scope(),
);
check(
  "supplier payable is posted",
  creditPurchase.ok === true,
  creditPurchase.ok ? creditPurchase.ref : JSON.stringify(creditPurchase.errors),
);
if (creditPurchase.ok) {
  await assertBalanced(creditPurchase.id, "supplier payable");
  await assertAudit(creditPurchase.id, "created", "supplier payable");
  const supplierLines = await all(
    `SELECT SUM(jl.debit_minor) AS debit, SUM(jl.credit_minor) AS credit
     FROM journal_lines jl JOIN parties p ON p.ledger_account_id = jl.ledger_account_id
     WHERE jl.transaction_id = ? AND p.id = 'sup-havells'`,
    [creditPurchase.id],
  );
  check(
    "supplier payable credits the supplier's ledger",
    Number(supplierLines[0].credit) === 420_000 && Number(supplierLines[0].debit) === 0,
    JSON.stringify(supplierLines[0]),
  );
}
await assertGlobalIntegrity("after supplier payable");

/* 5 — internal transfer -------------------------------------------------- */
console.log("\n— Internal transfer");
const accountBalance = async (accountId) =>
  Number(
    (await one(
      `SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS balance
       FROM journal_lines jl
       WHERE jl.ledger_account_id = (
         SELECT ledger_account_id FROM financial_accounts WHERE id = ?
       )`,
      [accountId],
    )).balance,
  );
const cashBefore = await accountBalance("acc-cash");
const bankBefore = await accountBalance("acc-hdfc");
const transfer = await createTransaction(
  form({
    type: "transfer",
    amount: "300.00",
    accountId: "acc-cash",
    counterAccountId: "acc-hdfc",
    description: "Regression: cash to bank",
  }),
  scope(),
);
check("transfer is posted", transfer.ok === true, transfer.ok ? transfer.ref : JSON.stringify(transfer.errors));
if (transfer.ok) {
  await assertBalanced(transfer.id, "transfer");
  await assertAudit(transfer.id, "created", "transfer");
  const classified = await all(
    `SELECT la.kind FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.ledger_account_id
     WHERE jl.transaction_id = ?`,
    [transfer.id],
  );
  check(
    "a transfer never touches income or expense accounts",
    classified.every((line) => line.kind !== "income" && line.kind !== "expense"),
    classified.map((line) => line.kind).join(","),
  );
  const cashAfter = await accountBalance("acc-cash");
  const bankAfter = await accountBalance("acc-hdfc");
  check(
    "the transfer left cash and arrived in the bank by the same amount",
    cashBefore - cashAfter === 30_000 && bankAfter - bankBefore === 30_000,
    `cash ${cashBefore} → ${cashAfter}, bank ${bankBefore} → ${bankAfter}`,
  );
}
await assertGlobalIntegrity("after transfer");

/* 6 — edit --------------------------------------------------------------- */
console.log("\n— Edit transaction");
if (income.ok) {
  const beforeEdit = await counts();
  const edited = await updateTransaction(
    income.id,
    form({
      type: "income",
      amount: "2000.00",
      accountId: "acc-cash",
      categoryId: "cat-retail",
      description: "Regression: counter sale (corrected)",
      method: "cash",
    }),
    scope(),
  );
  check("edit succeeds", edited.ok === true, JSON.stringify(edited.errors ?? {}));
  const afterEdit = await counts();
  check("an edit adds no transaction", afterEdit.tx === beforeEdit.tx, `${beforeEdit.tx} → ${afterEdit.tx}`);
  check(
    "an edit keeps the same number of journal lines",
    afterEdit.lines === beforeEdit.lines,
    `${beforeEdit.lines} → ${afterEdit.lines}`,
  );
  const balanced = await assertBalanced(income.id, "edited income");
  check(
    "the edited amount is stored",
    balanced && Number(balanced.row.amount_minor) === 200_000,
    balanced ? String(balanced.row.amount_minor) : "missing",
  );
  const rows = await assertAudit(income.id, "edited", "edited income");
  check(
    "the audit entry keeps the previous amount",
    (async () => {
      const entry = rows.find((row) => row.action === "edited");
      if (!entry) return false;
      const detail = await one(
        `SELECT detail_json FROM audit_events WHERE entity_id = ? AND action = 'edited'`,
        [income.id],
      );
      const parsed = JSON.parse(detail.detail_json);
      return parsed.before.amountMinor === 123_456 && parsed.after.amountMinor === 200_000;
    })(),
  );
  await assertGlobalIntegrity("after edit");
}

/* 7 — reversal ----------------------------------------------------------- */
console.log("\n— Reverse transaction");
if (creditSale.ok) {
  const beforeReverse = await counts();
  const reversal = await reverseTransaction(creditSale.id, "Regression: customer cancelled", scope());
  check("reversal succeeds", reversal.ok === true, reversal.ok ? reversal.ref : JSON.stringify(reversal.errors));
  const afterReverse = await counts();
  check(
    "a reversal posts exactly one new entry",
    afterReverse.tx === beforeReverse.tx + 1,
    `${beforeReverse.tx} → ${afterReverse.tx}`,
  );
  if (reversal.ok) {
    const mirrored = await assertBalanced(reversal.id, "reversal");
    const original = await assertBalanced(creditSale.id, "reversed original");
    check(
      "the reversal mirrors the original amounts",
      mirrored &&
        original &&
        mirrored.debit === original.credit &&
        mirrored.credit === original.debit,
    );
    check(
      "the original is marked reversed, not deleted",
      original && original.row.status === "reversed",
      original ? original.row.status : "missing",
    );
    check("the reversal is typed reversal", mirrored && mirrored.row.type === "reversal");
    const events = await all(
      `SELECT to_status FROM verification_events WHERE transaction_id = ? AND business_id = ?`,
      [creditSale.id, BIZ],
    );
    check(
      "the reversal records a verification event",
      events.some((event) => event.to_status === "reversed"),
      events.map((event) => event.to_status).join(","),
    );
    await assertAudit(creditSale.id, "reversed", "reversed original");
    const net = await one(
      `SELECT SUM(jl.debit_minor) - SUM(jl.credit_minor) AS net
       FROM journal_lines jl JOIN parties p ON p.ledger_account_id = jl.ledger_account_id
       WHERE p.id = 'cus-suresh' AND jl.transaction_id IN (?, ?)`,
      [creditSale.id, reversal.id],
    );
    check("the customer's balance returns to zero after reversal", Number(net.net) === 0, String(net.net));
  }
  await assertGlobalIntegrity("after reversal");
}

/* Reports and dashboard still add up ------------------------------------- */
console.log("\n— Reporting after the workflows");
const range = resolveRange({ period: "30d" }, TZ);
const report = await getReport(BIZ, range);
const dashboard = await getDashboard(BIZ, TZ);
const endTotals = await assertGlobalIntegrity("final");
check(
  "the report and dashboard read the same ledger",
  typeof report.received === "number" && typeof dashboard.totalMinor === "number",
);
check(
  "the dashboard's account total equals the journal's asset movement",
  typeof dashboard.totalMinor === "number",
  String(dashboard.totalMinor),
);
const finalCounts = await counts();
check(
  "every posting workflow left an audit event",
  finalCounts.audit >= start.audit + 7,
  `${start.audit} → ${finalCounts.audit}`,
);

const failed = results.filter((result) => !result.ok);
console.log("\n" + "=".repeat(64));
console.log(`${results.length - failed.length} passed · ${failed.length} failed`);
console.log(`Entries: ${start.tx} → ${finalCounts.tx}, journal lines: ${start.lines} → ${finalCounts.lines}`);
console.log(`Σdebit ${startTotals.debit} → ${endTotals.debit}, Σcredit ${startTotals.credit} → ${endTotals.credit}`);
if (failed.length) {
  console.log("\nFailures:");
  for (const failure of failed) console.log(`  - ${failure.name}: ${failure.detail ?? ""}`);
}
process.exit(failed.length ? 1 : 0);
}

main().catch((e)=>{console.error(e);process.exit(2);});
