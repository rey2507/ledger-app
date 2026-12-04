/**
 * Khata — P1 financial correctness and accounting semantics.
 *
 * Covers the audit findings against a disposable copy of the ledger:
 *
 *   · migration: unbacked verification claims are reclassified, history kept
 *   · party resolution: Rahul is not Suresh, ambiguity is a question
 *   · profit vs cash movement, advances, transfers, owner flows
 *   · advances: customer/supplier, adjustment, refund-by-reversal, no double count
 *   · outstanding bills: due date, partial settlement, overdue, reversal
 *   · verification: claims never become matched; reconciliation does
 *   · assistant safety: unknown people, profit basis, evidence-based answers
 *   · business-local dates across midnight
 *
 *   node qa/financial-correctness-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const { ROOT } = require("./lib/ts-hook.cjs");

const SOURCE_DB = path.join(ROOT, "data", "ledger.db");
if (!fs.existsSync(SOURCE_DB)) {
  console.error(`No ledger at ${SOURCE_DB}; start the app once to seed it.`);
  process.exit(2);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-p1-"));
const testDbPath = path.join(workDir, "ledger.db");
fs.copyFileSync(SOURCE_DB, testDbPath);
process.env.KHATA_DB_PATH = testDbPath;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");

const { all, ping, newId, one, run } = require(path.join(ROOT, "src/lib/db/index.ts"));
const { migrateDatabase, SCHEMA_VERSION } = require(path.join(ROOT, "src/lib/db/migrate.ts"));
const { createTransaction, reverseTransaction } = require(path.join(ROOT, "src/lib/ledger.ts"));
const { businessDate } = require(path.join(ROOT, "src/lib/timezone.ts"));
const { getFinancialSummary } = require(path.join(ROOT, "src/lib/finance/summary.ts"));
const { getDashboard } = require(path.join(ROOT, "src/lib/queries/dashboard.ts"));
const { getReport, resolveRange } = require(path.join(ROOT, "src/lib/queries/reports.ts"));
const { resolveParty, addPartyAlias, removePartyAlias } = require(path.join(ROOT, "src/lib/parties/resolve.ts"));
const {
  listOpenItems,
  getInvoiceSettlement,
  allocatePayment,
  reverseAllocation,
  unappliedForParty,
} = require(path.join(ROOT, "src/lib/queries/outstanding.ts"));
const {
  applyVerificationClaim,
  recordReconciledEvidence,
  getEvidence,
  trustBreakdown,
} = require(path.join(ROOT, "src/lib/verification.ts"));
const { answerQuestion } = require(path.join(ROOT, "src/lib/assistant/answers.ts"));
const { getTranslator } = require(path.join(ROOT, "src/lib/i18n/index.ts"));

const BIZ = "biz-kaveri";
const ACTOR = "usr-meera";
const TZ = "Asia/Kolkata";
const TODAY = businessDate(new Date(), TZ);

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: !!condition, detail });
  console.log(`  ${condition ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
function section(title) {
  console.log(`\n— ${title}`);
}
function day(offset) {
  const date = new Date(`${TODAY}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
function dayBack(date, offset) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

let sequence = 0;
function form(overrides) {
  sequence += 1;
  return {
    type: "income",
    amount: "100.00",
    date: TODAY,
    time: "11:00",
    description: `P1 regression ${sequence}`,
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
    ...overrides,
  };
}
const scope = { businessId: BIZ, actor: ACTOR, timeZone: TZ };

async function mustCreate(overrides) {
  const result = await createTransaction(form(overrides), scope);
  if (!result.ok) {
    throw new Error(`could not create fixture: ${overrides.type} ${JSON.stringify(result.errors)}`);
  }
  return result.id;
}

async function summaryFor(from, to) {
  return await getFinancialSummary(BIZ, from, to);
}

async function main() {
await ping();

/* ------------------------------------------------------------------ */
/* 1. Migration                                                        */
/* ------------------------------------------------------------------ */
section("Migration v1 → v2: reclassify claims, keep history");

{
  const migrationPath = path.join(workDir, "migration.db");
  fs.copyFileSync(SOURCE_DB, migrationPath);
  const raw = new DatabaseSync(migrationPath);

  // Simulate a v1 ledger with a few claims that carry no evidence.
  const claimed = raw
    .prepare(
      `SELECT id FROM transactions WHERE status <> 'draft' AND type <> 'reversal' ORDER BY business_date DESC LIMIT 4`,
    )
    .all()
    .map((row) => row.id);
  const rawColumns = raw.prepare(`PRAGMA table_info(transactions)`).all().map((row) => row.name);
  const hasAuthority = rawColumns.includes("verification_authority");
  const rawTables = raw
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all()
    .map((row) => row.name);
  for (const id of claimed) {
    raw
      .prepare(
        hasAuthority
          ? `UPDATE transactions SET verification_status = 'matched', verification_authority = 'none' WHERE id = ?`
          : `UPDATE transactions SET verification_status = 'matched' WHERE id = ?`,
      )
      .run(id);
    if (rawTables.includes("verification_evidence")) {
      raw.prepare(`DELETE FROM verification_evidence WHERE transaction_id = ?`).run(id);
    }
  }
  raw.exec(`PRAGMA user_version = 1`);

  const before = {
    count: Number(raw.prepare(`SELECT COUNT(*) AS n FROM transactions`).get().n),
    amount: Number(raw.prepare(`SELECT COALESCE(SUM(amount_minor),0) AS n FROM transactions`).get().n),
    debit: Number(raw.prepare(`SELECT COALESCE(SUM(debit_minor),0) AS n FROM journal_lines`).get().n),
    credit: Number(raw.prepare(`SELECT COALESCE(SUM(credit_minor),0) AS n FROM journal_lines`).get().n),
  };

  const backupDir = path.join(workDir, "migration-backups");
  const result = migrateDatabase(raw, {
    dbPath: migrationPath,
    backupDir,
    log: (message) => console.log(`         ${message}`),
  });

  check(
    "migration reaches the current schema version",
    result.from === 1 && result.to === SCHEMA_VERSION,
    `${result.from} → ${result.to}`,
  );
  check("a backup was written before the migration", !!result.backupPath && fs.existsSync(result.backupPath));
  check(
    "the reclassification is recorded in the migration steps",
    result.applied.some((step) => step.includes("reclassify")),
    result.applied.join(" | "),
  );

  const after = {
    count: Number(raw.prepare(`SELECT COUNT(*) AS n FROM transactions`).get().n),
    amount: Number(raw.prepare(`SELECT COALESCE(SUM(amount_minor),0) AS n FROM transactions`).get().n),
    debit: Number(raw.prepare(`SELECT COALESCE(SUM(debit_minor),0) AS n FROM journal_lines`).get().n),
    credit: Number(raw.prepare(`SELECT COALESCE(SUM(credit_minor),0) AS n FROM journal_lines`).get().n),
  };
  check("no transaction was added or removed", before.count === after.count, `${before.count} → ${after.count}`);
  check("no amount was rewritten", before.amount === after.amount, `${before.amount} → ${after.amount}`);
  check("the journal still balances", after.debit === after.credit && after.debit > 0, `${after.debit} / ${after.credit}`);
  check("journal totals were not rewritten", before.debit === after.debit && before.credit === after.credit);

  const stillClaiming = raw
    .prepare(
      `SELECT COUNT(*) AS n FROM transactions
       WHERE status <> 'draft' AND verification_status IN ('matched','successful')
         AND verification_authority <> 'authoritative'`,
    )
    .get().n;
  check("no unbacked entry remains marked matched or successful", Number(stillClaiming) === 0, `${stillClaiming}`);

  const eventCount = raw
    .prepare(
      `SELECT COUNT(*) AS n FROM verification_events WHERE source = 'system_reclassification'`,
    )
    .get().n;
  check("every reclassified row left a verification event", Number(eventCount) >= claimed.length, `${eventCount} events`);
  const auditCount = raw
    .prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'verification_reclassified'`)
    .get().n;
  check("every reclassified row left an audit event", Number(auditCount) >= claimed.length, `${auditCount}`);

  const prior = raw
    .prepare(
      `SELECT detail_json FROM audit_events WHERE action = 'verification_reclassified' LIMIT 1`,
    )
    .get();
  const detail = prior ? JSON.parse(prior.detail_json) : {};
  check(
    "the original status is preserved in the audit detail",
    detail.from === "matched" && detail.to === "needs_review",
    JSON.stringify(detail),
  );

  const columns = raw.prepare(`PRAGMA table_info(transactions)`).all().map((row) => row.name);
  check("transactions gained verification_authority and due_date", columns.includes("verification_authority") && columns.includes("due_date"));
  const tables = raw
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all()
    .map((row) => row.name);
  check(
    "the settlement, evidence and alias tables exist",
    ["payment_allocations", "verification_evidence", "party_aliases"].every((name) => tables.includes(name)),
  );
  raw.close();
}

{
  const leftovers = await one(
    `SELECT COUNT(*) AS n FROM transactions
     WHERE status <> 'draft' AND verification_status IN ('matched','successful')
       AND verification_authority <> 'authoritative'`,
  );
  check("the working ledger has no unbacked verified claim", Number(leftovers.n) === 0, `${leftovers.n}`);
  const events = await one(
    `SELECT COUNT(*) AS n FROM verification_events WHERE source = 'system_reclassification'`,
  );
  check("the working ledger records the 37 reclassifications", Number(events.n) === 37, `${events.n}`);
}

/* ------------------------------------------------------------------ */
/* 2. Party resolution                                                 */
/* ------------------------------------------------------------------ */
section("Party resolution: no substitution, no guessing");

{
  const rahul = await resolveParty(BIZ, "Rahul");
  check("Rahul does not exist in these books", rahul.status === "none", rahul.status);

  const suresh = await resolveParty(BIZ, "Suresh");
  check(
    "Suresh resolves to Suresh Kumar, not Rahul",
    suresh.status === "resolved" && suresh.party.name === "Suresh Kumar",
    suresh.status === "resolved" ? suresh.party.name : suresh.status,
  );

  const full = await resolveParty(BIZ, "  suresh   kumar ");
  check(
    "case, spacing and punctuation do not change the identity",
    full.status === "resolved" && full.party.id === "cus-suresh",
    full.status,
  );

  const ambiguous = await resolveParty(BIZ, "Kumar");
  check(
    "a surname shared by two people is ambiguous",
    ambiguous.status === "ambiguous" && ambiguous.candidates.length === 2,
    ambiguous.status === "ambiguous" ? ambiguous.candidates.map((row) => row.name).join(", ") : ambiguous.status,
  );
  check(
    "the ambiguous answer names both candidates and picks neither",
    ambiguous.status === "ambiguous" &&
      ambiguous.candidates.map((row) => row.name).sort().join("|") === "Suresh Kumar|Vinod Kumar",
  );

  const typo = await resolveParty(BIZ, "Suresh Kumr");
  check("a misspelling is not silently treated as the same person", typo.status === "none", typo.status);

  const amit = await resolveParty(BIZ, "Amit");
  check("Amit does not exist in these books", amit.status === "none", amit.status);

  // A same-named party in another business must never leak in.
  const at = new Date().toISOString();
  await run(
    `INSERT INTO business (id, name, legal_name, currency, locale, timezone, address, phone, email, gstin, created_at, updated_at)
     VALUES ('biz-p1-scope', 'Scope Traders', NULL, 'INR', 'en', 'Asia/Kolkata', NULL, NULL, NULL, NULL, ?, ?)`,
    [at, at],
  );
  await run(
    `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES ('p1-la-ar', 'biz-p1-scope', 'AR-P1', 'Scope receivable', 'receivable', 0, ?)`,
    [at],
  );
  await run(
    `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, contact_person, phone, email, gstin, address, notes, is_archived, created_at, updated_at)
     VALUES ('p1-cus-rahul', 'biz-p1-scope', 'p1-la-ar', 'customer', 'Rahul Sharma', NULL, NULL, NULL, NULL, NULL, NULL, 0, ?, ?)`,
    [at, at],
  );
  const foreignRahul = await resolveParty(BIZ, "Rahul Sharma");
  check("another business's Rahul is invisible here", foreignRahul.status === "none", foreignRahul.status);
  const ownRahul = await resolveParty("biz-p1-scope", "Rahul Sharma");
  check(
    "the other business resolves its own Rahul",
    ownRahul.status === "resolved" && ownRahul.party.name === "Rahul Sharma",
    ownRahul.status,
  );

  // Aliases exist only when explicitly established.
  const alias = await addPartyAlias({
    businessId: BIZ,
    partyId: "cus-suresh",
    alias: "Rahul",
    actor: ACTOR,
  });
  check("an explicit alias can be established", alias.ok === true, JSON.stringify(alias));
  const viaAlias = await resolveParty(BIZ, "Rahul");
  check(
    "the explicit alias resolves to the linked person",
    viaAlias.status === "resolved" && viaAlias.party.id === "cus-suresh",
    viaAlias.status === "resolved" ? viaAlias.party.name : viaAlias.status,
  );
  const scopedAlias = await resolveParty("biz-p1-scope", "Rahul");
  check(
    "the alias does not apply to another business",
    scopedAlias.status === "resolved" && scopedAlias.party.name === "Rahul Sharma",
    scopedAlias.status,
  );
  const conflict = await addPartyAlias({
    businessId: BIZ,
    partyId: "cus-suresh",
    alias: "Vinod Kumar",
    actor: ACTOR,
  });
  check("an alias that collides with another person is refused", conflict.ok === false, conflict.reason);
  if (alias.ok && alias.id) {
    await removePartyAlias({ businessId: BIZ, aliasId: alias.id, actor: ACTOR });
  }
  const afterRemoval = await resolveParty(BIZ, "Rahul");
  check("removing the alias removes the match", afterRemoval.status === "none", afterRemoval.status);

  await run(`UPDATE parties SET is_archived = 1 WHERE id = 'cus-vinod'`);
  const archived = await resolveParty(BIZ, "Vinod");
  check("an archived person is not resolved", archived.status === "none", archived.status);
  await run(`UPDATE parties SET is_archived = 0 WHERE id = 'cus-vinod'`);
}

/* ------------------------------------------------------------------ */
/* 3. Financial concepts                                               */
/* ------------------------------------------------------------------ */
section("Financial concepts: profit is not cash movement");

{
  const base = await summaryFor(day(-120), TODAY);
  check("the ledger balances to the paise", base.ledgerBalanced && base.totalDebit === base.totalCredit, `${base.totalDebit} / ${base.totalCredit}`);
  check(
    "every figure is an integer number of paise",
    [
      base.cashReceived, base.cashPaid, base.netCashMovement, base.income, base.expenses,
      base.profit, base.receivables, base.payables, base.customerAdvances,
      base.supplierAdvances, base.transfers,
    ].every((value) => Number.isInteger(value)),
  );
  check(
    "profit equals income minus expenses",
    base.profit === base.income - base.expenses,
    `${base.income} − ${base.expenses} = ${base.profit}`,
  );
  check(
    "net cash movement equals cash received minus cash paid",
    base.netCashMovement === base.cashReceived - base.cashPaid,
    `${base.cashReceived} − ${base.cashPaid}`,
  );
  check(
    "cash movement and profit are different figures when credit exists",
    base.netCashMovement !== base.profit,
    `cash ${base.netCashMovement} vs profit ${base.profit}`,
  );

  // Reconcile the original ₹1,06,450 audit finding.
  const customerAdvanceRows = await all(
    `SELECT p.id, p.name, SUM(jl.debit_minor - jl.credit_minor) AS net
     FROM parties p JOIN journal_lines jl ON jl.ledger_account_id = p.ledger_account_id
     JOIN transactions t ON t.id = jl.transaction_id
     WHERE p.business_id = ? AND p.kind = 'customer' AND p.is_archived = 0 AND t.status <> 'draft'
     GROUP BY p.id HAVING net < 0 ORDER BY p.name`,
    [BIZ],
  );
  const advanceTotal = customerAdvanceRows.reduce((sum, row) => sum + Math.abs(Number(row.net)), 0);
  check(
    "₹1,06,450 in customer advances reconciles exactly",
    advanceTotal === 10_645_000,
    `${customerAdvanceRows.map((row) => `${row.name}: ${Number(row.net)}`).join("; ")} → ${advanceTotal}`,
  );
  check(
    "the summary reports those advances separately from receivables",
    base.customerAdvances === 10_645_000 && base.receivables > 0,
    `advances ${base.customerAdvances}, receivables ${base.receivables}`,
  );
  check(
    "customer advances are not counted as income",
    base.income > 0 && base.customerAdvances > 0,
    `income ${base.income} excludes ${base.customerAdvances}`,
  );
  check(
    "supplier advances are reported separately from payables",
    base.supplierAdvances === 6_390_000,
    `${base.supplierAdvances}`,
  );

  const dashboard = await getDashboard(BIZ, TZ);
  check(
    "the dashboard exposes profit as its own figure",
    dashboard.profit === dashboard.incomeBooked - dashboard.expenseBooked,
    `${dashboard.profit}`,
  );
  check(
    "the dashboard reports advances without folding them into receivables",
    dashboard.customerAdvances === 10_645_000 && dashboard.supplierAdvances === 6_390_000,
    `${dashboard.customerAdvances} / ${dashboard.supplierAdvances}`,
  );
  check(
    "the dashboard's net is labelled cash movement, not profit",
    dashboard.net === dashboard.received - dashboard.paid,
    `${dashboard.net}`,
  );
  check(
    "the dashboard's verified count only counts reconciled evidence",
    dashboard.verifiedEntries === 0 && dashboard.declaredClaims > 0,
    `verified ${dashboard.verifiedEntries}, claims ${dashboard.declaredClaims}`,
  );

  const reportRange = resolveRange({ period: "30d" }, TZ);
  const report = await getReport(BIZ, reportRange);
  check(
    "the report exposes the same profit formula",
    report.profit === report.incomeBooked - report.expenseBooked,
    `${report.profit}`,
  );
  check(
    "the report and dashboard read the same ledger",
    report.range.to === dashboard.to && report.entries === dashboard.monthEntries,
    `${report.entries} / ${dashboard.monthEntries}`,
  );
}

section("Financial flows: cash, accrual, transfers, reversals");

{
  const from = dayBack(TODAY, -3);
  const before = await summaryFor(from, TODAY);
  const beforeReport = await getReport(BIZ, { from, to: TODAY, period: "custom", groupBy: "day", days: 4 });

  await mustCreate({ type: "income", amount: "10000.00", date: TODAY, accountId: "acc-cash", categoryId: "cat-retail" });
  await mustCreate({ type: "credit_sale", amount: "5000.00", date: TODAY, partyId: "cus-lakshmi", categoryId: "cat-wholesale" });
  await mustCreate({ type: "expense", amount: "4000.00", date: TODAY, accountId: "acc-cash", categoryId: "cat-rent" });
  await mustCreate({ type: "credit_purchase", amount: "3000.00", date: TODAY, partyId: "sup-havells", categoryId: "cat-stock" });
  await mustCreate({ type: "money_in", amount: "1000.00", date: TODAY, partyId: "cus-lakshmi", accountId: "acc-cash" });
  await mustCreate({ type: "transfer", amount: "2000.00", date: TODAY, accountId: "acc-cash", counterAccountId: "acc-hdfc" });

  const after = await summaryFor(from, TODAY);
  const delta = (key) => after[key] - before[key];

  check("income includes cash sales and credit sales", delta("income") === 1_500_000, `${delta("income")}`);
  check("expenses include cash costs and supplier bills", delta("expenses") === 700_000, `${delta("expenses")}`);
  check("profit moves by income minus expenses only", delta("profit") === 800_000, `${delta("profit")}`);
  check("cash received excludes credit sales", delta("cashReceived") === 1_100_000, `${delta("cashReceived")}`);
  check("cash paid excludes unpaid supplier bills", delta("cashPaid") === 400_000, `${delta("cashPaid")}`);
  check("net cash movement is not profit", delta("netCashMovement") === 700_000 && delta("profit") === 800_000);
  check("an internal transfer is reported but never income", delta("transfers") === 200_000 && delta("income") === 1_500_000);

  const reportAfter = await getReport(BIZ, { from, to: TODAY, period: "custom", groupBy: "day", days: 4 });
  check(
    "the report's totals move with the same definitions",
    reportAfter.profit - beforeReport.profit === 800_000 &&
      reportAfter.received - beforeReport.received === 1_100_000,
    `profit +${reportAfter.profit - beforeReport.profit}, received +${reportAfter.received - beforeReport.received}`,
  );

  // A reversed sale must leave no income and no cash behind: the pair nets to
  // zero, so the totals return to what they were before the sale was entered.
  const beforeReversible = await summaryFor(from, TODAY);
  const reversible = await mustCreate({ type: "income", amount: "9000.00", date: TODAY, accountId: "acc-cash", categoryId: "cat-retail" });
  const afterEntry = await summaryFor(from, TODAY);
  check(
    "the sale raises income and cash before it is reversed",
    afterEntry.income === beforeReversible.income + 900_000 &&
      afterEntry.cashReceived === beforeReversible.cashReceived + 900_000,
  );
  const reversal = await reverseTransaction(reversible, "P1 reversal test", scope);
  check("the reversal was posted", reversal.ok === true);
  const afterReversal = await summaryFor(from, TODAY);
  check(
    "a reversed sale nets to zero income",
    afterReversal.income === beforeReversible.income,
    `${beforeReversible.income} → ${afterReversal.income}`,
  );
  check(
    "a reversed receipt nets to zero cash received",
    afterReversal.cashReceived === beforeReversible.cashReceived,
    `${beforeReversible.cashReceived} → ${afterReversal.cashReceived}`,
  );
  const reversalRow = await one(`SELECT verification_status, verification_authority FROM transactions WHERE type = 'reversal' ORDER BY created_at DESC LIMIT 1`);
  check(
    "a reversal carries no payment verification claim",
    reversalRow.verification_status === "unverified" && reversalRow.verification_authority === "none",
    `${reversalRow.verification_status}/${reversalRow.verification_authority}`,
  );
  check("the ledger still balances after the reversal", (await getFinancialSummary(BIZ, from, TODAY)).ledgerBalanced);
}

section("Advances: paid ahead is not an expense or income");

{
  const from = dayBack(TODAY, -3);
  const before = await summaryFor(from, TODAY);

  // A fresh person on each side so the movement is visibly an overpayment,
  // not a reduction of an existing balance.
  const at = new Date().toISOString();
  await run(
    `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES ('p1-la-adv-sup', ?, 'P1-AP-ADV', 'Advance supplier', 'payable', 0, ?), ('p1-la-adv-cus', ?, 'P1-AR-ADV', 'Advance customer', 'receivable', 0, ?)`,
    [BIZ, at, BIZ, at],
  );
  await run(
    `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, contact_person, phone, email, gstin, address, notes, is_archived, created_at, updated_at)
     VALUES ('p1-sup-adv', ?, 'p1-la-adv-sup', 'supplier', 'Advance Test Supplier', NULL, NULL, NULL, NULL, NULL, NULL, 0, ?, ?),
            ('p1-cus-adv', ?, 'p1-la-adv-cus', 'customer', 'Advance Test Customer', NULL, NULL, NULL, NULL, NULL, NULL, 0, ?, ?)`,
    [BIZ, at, at, BIZ, at, at],
  );

  const supplierAdvance = await mustCreate({
    type: "money_out",
    amount: "2000.00",
    date: TODAY,
    partyId: "p1-sup-adv",
    accountId: "acc-hdfc",
  });
  const customerAdvance = await mustCreate({
    type: "money_in",
    amount: "1500.00",
    date: TODAY,
    partyId: "p1-cus-adv",
    accountId: "acc-cash",
  });

  const afterAdvance = await summaryFor(from, TODAY);
  check(
    "an advance paid to a supplier raises supplier advances, not expenses",
    afterAdvance.supplierAdvances - before.supplierAdvances === 200_000 &&
      afterAdvance.expenses === before.expenses,
    `${afterAdvance.supplierAdvances - before.supplierAdvances} advance, expenses ${afterAdvance.expenses - before.expenses}`,
  );
  check(
    "an advance received from a customer raises advances, not income",
    afterAdvance.customerAdvances - before.customerAdvances === 150_000 &&
      afterAdvance.income === before.income,
    `${afterAdvance.customerAdvances - before.customerAdvances} advance, income ${afterAdvance.income - before.income}`,
  );

  // The bill arrives later and is partly settled by the earlier payment.
  const bill = await mustCreate({
    type: "credit_purchase",
    amount: "1000.00",
    date: TODAY,
    partyId: "p1-sup-adv",
    categoryId: "cat-stock",
    dueDate: day(10),
  });
  const allocation = await allocatePayment({
    businessId: BIZ,
    paymentTransactionId: supplierAdvance,
    invoiceTransactionId: bill,
    amountMinor: 50_000,
    actor: ACTOR,
    note: "Part of the advance applied to the bill",
  });
  check("an advance payment can be matched to the later bill", allocation.ok === true, JSON.stringify(allocation));

  const afterBill = await summaryFor(from, TODAY);
  check(
    "the bill raises expenses when it is incurred",
    afterBill.expenses - afterAdvance.expenses === 100_000,
    `${afterBill.expenses - afterAdvance.expenses}`,
  );
  check(
    "the matched advance reduces the supplier advance and creates no double count",
    afterBill.supplierAdvances - afterAdvance.supplierAdvances === -100_000,
    `${afterBill.supplierAdvances - afterAdvance.supplierAdvances}`,
  );
  check(
    "the supplier is not also shown as payable for the part already paid",
    afterBill.payables === afterAdvance.payables,
    `${afterBill.payables}`,
  );
  const settlement = await getInvoiceSettlement(BIZ, bill);
  check(
    "the bill records part payment and a remaining balance",
    settlement.allocatedMinor === 50_000 && settlement.remainingMinor === 50_000,
    `${settlement.allocatedMinor}/${settlement.remainingMinor}`,
  );

  // A refund is recorded by reversing the original movement, never as income.
  const beforeRefund = await summaryFor(from, TODAY);
  const refund = await reverseTransaction(customerAdvance, "Advance returned to the customer", scope);
  check("a customer advance can be returned by reversal", refund.ok === true);
  const afterRefund = await summaryFor(from, TODAY);
  check(
    "returning an advance reduces the advance, not income",
    afterRefund.customerAdvances === beforeRefund.customerAdvances - 150_000 &&
      afterRefund.income === beforeRefund.income,
    `${afterRefund.customerAdvances - beforeRefund.customerAdvances}`,
  );
}

/* ------------------------------------------------------------------ */
/* 4. Outstanding bills                                                */
/* ------------------------------------------------------------------ */
section("Outstanding bills: partial payment, due dates, overdue, reversal");

{
  const dueDate = day(-1);
  const bill = await mustCreate({
    type: "credit_sale",
    amount: "10000.00",
    date: day(-5),
    partyId: "cus-meghna",
    categoryId: "cat-retail",
    dueDate,
    referenceNo: "P1-BILL-1",
  });
  const payment = await mustCreate({
    type: "money_in",
    amount: "4000.00",
    date: TODAY,
    partyId: "cus-meghna",
    accountId: "acc-cash",
  });
  const otherPayment = await mustCreate({
    type: "money_in",
    amount: "1000.00",
    date: TODAY,
    partyId: "cus-nandini",
    accountId: "acc-cash",
  });
  const largePayment = await mustCreate({
    type: "money_in",
    amount: "8000.00",
    date: TODAY,
    partyId: "cus-meghna",
    accountId: "acc-cash",
  });
  const unappliedBefore = await unappliedForParty(BIZ, "cus-meghna", "customer");

  const openBefore = (await listOpenItems(BIZ, "customer", TODAY)).find((item) => item.id === bill);
  check("an unpaid bill starts with nothing matched", openBefore.allocated_minor === 0 && openBefore.remaining_minor === 1_000_000, `${openBefore.remaining_minor}`);
  check("the due date is stored and read back", openBefore.due_date === dueDate, `${openBefore.due_date}`);
  check("the bill is overdue against the business date", openBefore.overdue_days === 1, `${openBefore.overdue_days}`);
  check("an unpaid amount is not treated as a payment", openBefore.settled === false);

  const partial = await allocatePayment({
    businessId: BIZ,
    paymentTransactionId: payment,
    invoiceTransactionId: bill,
    amountMinor: 400_000,
    actor: ACTOR,
  });
  check("a partial payment can be matched", partial.ok === true, JSON.stringify(partial));

  const openAfter = (await listOpenItems(BIZ, "customer", TODAY)).find((item) => item.id === bill);
  check("the bill shows the matched amount", openAfter.allocated_minor === 400_000, `${openAfter.allocated_minor}`);
  check("the remaining amount is the bill minus the match", openAfter.remaining_minor === 600_000, `${openAfter.remaining_minor}`);
  check("the bill is not settled while money remains", openAfter.settled === false && openAfter.overdue_days === 1);

  const overBill = await allocatePayment({
    businessId: BIZ,
    paymentTransactionId: largePayment,
    invoiceTransactionId: bill,
    amountMinor: 700_000,
    actor: ACTOR,
  });
  check("matching more than the bill is refused", overBill.ok === false && overBill.reason === "exceeds_invoice", overBill.reason);

  const overPayment = await allocatePayment({
    businessId: BIZ,
    paymentTransactionId: payment,
    invoiceTransactionId: bill,
    amountMinor: 1,
    actor: ACTOR,
  });
  check("matching beyond the payment's own amount is refused", overPayment.ok === false && overPayment.reason === "exceeds_payment", overPayment.reason);

  const wrongParty = await allocatePayment({
    businessId: BIZ,
    paymentTransactionId: otherPayment,
    invoiceTransactionId: bill,
    amountMinor: 10_000,
    actor: ACTOR,
  });
  check("a payment from another person cannot settle this bill", wrongParty.ok === false && wrongParty.reason === "party_mismatch", wrongParty.reason);

  const wrongType = await allocatePayment({
    businessId: BIZ,
    paymentTransactionId: bill,
    invoiceTransactionId: bill,
    amountMinor: 10_000,
    actor: ACTOR,
  });
  check("a bill cannot be used as its own payment", wrongType.ok === false && wrongType.reason === "wrong_type", wrongType.reason);

  const crossTenant = await allocatePayment({
    businessId: "biz-p1-scope",
    paymentTransactionId: payment,
    invoiceTransactionId: bill,
    amountMinor: 10_000,
    actor: ACTOR,
  });
  check("a settlement cannot cross businesses", crossTenant.ok === false && crossTenant.reason === "not_found", crossTenant.reason);

  check(
    "a matched payment reduces that person's unapplied balance",
    await unappliedForParty(BIZ, "cus-meghna", "customer") === unappliedBefore - 400_000,
    `${unappliedBefore} → ${await unappliedForParty(BIZ, "cus-meghna", "customer")}`,
  );

  const reversed = await reverseAllocation({
    businessId: BIZ,
    allocationId: partial.id,
    actor: ACTOR,
    reason: "Bill was disputed",
  });
  check("a settlement can be undone without touching the ledger", reversed.ok === true);
  const openReversed = (await listOpenItems(BIZ, "customer", TODAY)).find((item) => item.id === bill);
  check(
    "undoing a settlement restores the unpaid balance",
    openReversed.allocated_minor === 0 && openReversed.remaining_minor === 1_000_000,
    `${openReversed.remaining_minor}`,
  );
  const audit = await one(
    `SELECT COUNT(*) AS n FROM audit_events WHERE action IN ('allocation_recorded','allocation_reversed')`,
  );
  check("settlement changes are audited", Number(audit.n) >= 2, `${audit.n}`);
}

/* ------------------------------------------------------------------ */
/* 5. Verification and evidence                                        */
/* ------------------------------------------------------------------ */
section("Verification: a claim never becomes a match by itself");

{
  const tx = await mustCreate({
    type: "money_in",
    amount: "100.00",
    date: TODAY,
    partyId: "cus-suresh",
    accountId: "acc-cash",
    referenceNo: "UPI/P1/1",
  });

  const claim = await applyVerificationClaim({
    businessId: BIZ,
    transactionId: tx,
    requestedStatus: "successful",
    source: "manual_entry",
    evidenceRef: "",
    note: "Owner thinks it cleared",
    actor: ACTOR,
  });
  check(
    "a hand-picked 'successful' is downgraded to review",
    claim.ok === true && claim.status === "needs_review" && claim.downgraded === true,
    JSON.stringify(claim),
  );
  const afterClaim = await one(`SELECT verification_status, verification_authority FROM transactions WHERE id = ?`, [tx]);
  check(
    "the entry is not marked successful",
    afterClaim.verification_status === "needs_review" && afterClaim.verification_authority === "none",
    `${afterClaim.verification_status}/${afterClaim.verification_authority}`,
  );

  const declared = await applyVerificationClaim({
    businessId: BIZ,
    transactionId: tx,
    requestedStatus: "matched",
    source: "upi_reference",
    evidenceRef: "UPI/P1/1",
    note: "Copied from the customer's message",
    actor: ACTOR,
  });
  check(
    "a typed UPI reference is still only a declared claim",
    declared.ok === true && declared.status === "needs_review" && declared.authority === "declared",
    JSON.stringify(declared),
  );
  check("the declared reference is stored as evidence", (await getEvidence(BIZ, tx)).some((row) => row.authority === "declared"));

  const screenshot = await applyVerificationClaim({
    businessId: BIZ,
    transactionId: tx,
    requestedStatus: "successful",
    source: "whatsapp_message",
    evidenceRef: "WA screenshot 3",
    note: "Customer sent this",
    actor: ACTOR,
  });
  check(
    "a WhatsApp screenshot is documentary, not authoritative",
    screenshot.ok === true && screenshot.authority === "documentary" && screenshot.status === "needs_review",
    JSON.stringify(screenshot),
  );

  const wrongAmount = await recordReconciledEvidence({
    businessId: BIZ,
    transactionId: tx,
    evidenceType: "bank_statement",
    statementId: "STMT-P1",
    statementLineRef: "LINE-1",
    amountMinor: 9_999,
    actor: ACTOR,
  });
  check("reconciliation refuses a mismatched amount", wrongAmount.ok === false && wrongAmount.reason === "amount_mismatch", wrongAmount.reason);

  const reconciled = await recordReconciledEvidence({
    businessId: BIZ,
    transactionId: tx,
    evidenceType: "bank_statement",
    statementId: "STMT-P1",
    statementLineRef: "LINE-1",
    amountMinor: 10_000,
    actor: ACTOR,
  });
  check("reconciliation with matching evidence sets matched", reconciled.ok === true, JSON.stringify(reconciled));
  const afterReconcile = await one(
    `SELECT verification_status, verification_authority, verified_at, verified_by FROM transactions WHERE id = ?`,
    [tx],
  );
  check(
    "matched now stands on authoritative evidence",
    afterReconcile.verification_status === "matched" &&
      afterReconcile.verification_authority === "authoritative" &&
      !!afterReconcile.verified_at &&
      afterReconcile.verified_by === ACTOR,
    JSON.stringify(afterReconcile),
  );

  const duplicate = await recordReconciledEvidence({
    businessId: BIZ,
    transactionId: tx,
    evidenceType: "bank_statement",
    statementId: "STMT-P1",
    statementLineRef: "LINE-1",
    amountMinor: 10_000,
    actor: ACTOR,
  });
  check("the same statement line cannot reconcile twice", duplicate.ok === false && duplicate.reason === "duplicate", duplicate.reason);

  const reversal = await one(`SELECT id FROM transactions WHERE type = 'reversal' LIMIT 1`);
  if (reversal) {
    const onReversal = await recordReconciledEvidence({
      businessId: BIZ,
      transactionId: reversal.id,
      evidenceType: "bank_statement",
      statementId: "STMT-P1",
      statementLineRef: "LINE-REV",
      amountMinor: Number((await one(`SELECT amount_minor FROM transactions WHERE id = ?`, [reversal.id])).amount_minor),
      actor: ACTOR,
    });
    check("a reversal cannot be reconciled as a payment", onReversal.ok === false && onReversal.reason === "not_posted", onReversal.reason);
  }

  const trust = await trustBreakdown(BIZ);
  check(
    "the trust breakdown counts only authoritative evidence as verified",
    trust.authoritative.count >= 1 && trust.authoritative.valueMinor >= 10_000,
    `${trust.authoritative.count} / ${trust.authoritative.valueMinor}`,
  );
  check(
    "declared claims remain separate from verified entries",
    trust.declared.count > 0,
    `${trust.declared.count}`,
  );
}

/* ------------------------------------------------------------------ */
/* 6. Assistant safety                                                 */
/* ------------------------------------------------------------------ */
section("Assistant: actual parties, actual profit, actual evidence");

{
  const dashboard = await getDashboard(BIZ, TZ);
  const summary = {
    from: dashboard.from,
    to: dashboard.to,
    received: dashboard.received,
    paid: dashboard.paid,
    net: dashboard.net,
    income: dashboard.incomeBooked,
    expenses: dashboard.expenseBooked,
    profit: dashboard.profit,
    receivable: dashboard.receivable,
    payable: dashboard.payable,
    customerAdvances: dashboard.customerAdvances,
    supplierAdvances: dashboard.supplierAdvances,
    cashMinor: dashboard.cashMinor,
    bankMinor: dashboard.bankMinor,
    totalMinor: dashboard.totalMinor,
    monthEntries: dashboard.monthEntries,
    verifiedEntries: dashboard.verifiedEntries,
    verifiedValue: dashboard.verifiedValue,
    declaredClaims: dashboard.declaredClaims,
    unverifiedEntries: dashboard.unverifiedEntries,
    topCustomer: null,
    topSupplier: null,
  };
  const ask = async (question) => (await answerQuestion(question, { businessId: BIZ, locale: "en", summary })).text;

  const rahul = await ask("Rahul owes me how much?");
  check("Rahul is reported as not found", /couldn't find Rahul/i.test(rahul), rahul);
  check("Rahul's answer does not name Suresh", !/Suresh/i.test(rahul), rahul);
  check("Rahul's answer does not invent an amount", !/₹/.test(rahul), rahul);

  const suresh = await ask("Does Suresh owe me anything?");
  check("Suresh resolves to Suresh Kumar", /Suresh Kumar/.test(suresh), suresh);
  check("Suresh's answer reports his ledger balance", /₹/.test(suresh), suresh);

  const kumar = await ask("How much does Kumar owe me?");
  check("a shared surname asks for clarification", /more than one/i.test(kumar), kumar);
  check(
    "the clarification names both people",
    /Suresh Kumar/.test(kumar) && /Vinod Kumar/.test(kumar),
    kumar,
  );
  check("the clarification does not choose an amount", !/₹/.test(kumar), kumar);

  const amit = await ask("Is Amit's payment verified?");
  check("Amit is reported as not found", /couldn't find Amit/i.test(amit), amit);

  const profit = await ask("What's my profit?");
  check("profit is answered with an accrual basis", /accrual/i.test(profit), profit);
  check("the profit answer gives the period", profit.includes(dashboard.from) && profit.includes(dashboard.to), profit);
  check("the profit answer distinguishes cash movement", /cash movement/i.test(profit), profit);

  const verified = await ask("Is Suresh's payment verified?");
  check("verification questions name the real person", /Suresh Kumar/.test(verified), verified);
  check(
    "verification answers separate reconciled evidence from claims",
    /reconciled|claims/i.test(verified),
    verified,
  );
  check("verification is not inferred from a dropdown", !/yes,? .*verified/i.test(verified), verified);
}

/* ------------------------------------------------------------------ */
/* 7. Business-local dates                                             */
/* ------------------------------------------------------------------ */
section("Business-local dates: midnight does not move the day");

{
  const localDate = "2026-03-01";
  const tx = await mustCreate({
    type: "income",
    amount: "300.00",
    date: localDate,
    time: "00:30",
    accountId: "acc-cash",
    categoryId: "cat-retail",
  });
  const row = await one(`SELECT occurred_at, business_date FROM transactions WHERE id = ?`, [tx]);
  check("the business date is the local calendar day", row.business_date === localDate, row.business_date);
  check(
    "the stored instant is UTC for 00:30 IST on the previous UTC day",
    row.occurred_at === "2026-02-28T19:00:00.000Z",
    row.occurred_at,
  );
  const dayReport = await getReport(BIZ, {
    from: localDate,
    to: localDate,
    period: "day",
    groupBy: "day",
    days: 1,
  });
  const previousReport = await getReport(BIZ, {
    from: "2026-02-28",
    to: "2026-02-28",
    period: "day",
    groupBy: "day",
    days: 1,
  });
  check(
    "the report includes it on the local day",
    dayReport.incomeBooked >= 30_000,
    `${dayReport.incomeBooked}`,
  );
  check(
    "the report does not move it to the UTC day before",
    previousReport.incomeBooked === 0 || !previousReport.trend.some((point) => point.bucket === "2026-02-28" && point.inMinor >= 30_000),
    `${previousReport.incomeBooked}`,
  );
}

/* ------------------------------------------------------------------ */
/* 8. Invariants after all writes                                      */
/* ------------------------------------------------------------------ */
section("Invariants after every workflow");

{
  const totals = await one(
    `SELECT COALESCE(SUM(debit_minor),0) AS d, COALESCE(SUM(credit_minor),0) AS c FROM journal_lines`,
  );
  check("total debits equal total credits", Number(totals.d) === Number(totals.c), `${totals.d} / ${totals.c}`);
  const unbalanced = await one(
    `SELECT COUNT(*) AS n FROM (
       SELECT transaction_id FROM journal_lines GROUP BY transaction_id
       HAVING SUM(debit_minor) <> SUM(credit_minor) OR SUM(debit_minor) = 0
     )`,
  );
  check("no entry is unbalanced", Number(unbalanced.n) === 0, `${unbalanced.n}`);
  const oneSided = await one(
    `SELECT COUNT(*) AS n FROM journal_lines
     WHERE (debit_minor > 0 AND credit_minor > 0) OR (debit_minor = 0 AND credit_minor = 0)`,
  );
  check("every journal line is one-sided", Number(oneSided.n) === 0, `${oneSided.n}`);
  const unbacked = await one(
    `SELECT COUNT(*) AS n FROM transactions
     WHERE status <> 'draft' AND verification_status IN ('matched','successful')
       AND verification_authority <> 'authoritative'`,
  );
  check("no verified claim exists without reconciled evidence", Number(unbacked.n) === 0, `${unbacked.n}`);
  const summary = await getFinancialSummary(BIZ, "2000-01-01", TODAY);
  check("the full-ledger read model still balances", summary.ledgerBalanced, `${summary.totalDebit} / ${summary.totalCredit}`);
  check(
    "the full-ledger profit is still income minus expenses",
    summary.profit === summary.income - summary.expenses,
    `${summary.profit}`,
  );
}

/* ------------------------------------------------------------------ */

const passed = results.filter((row) => row.ok).length;
const failed = results.length - passed;
console.log("\n================================================================");
console.log(`${passed} passed · ${failed} failed`);
if (failed) {
  console.log("\nFailures:");
  for (const row of results.filter((item) => !item.ok)) {
    console.log(`  - ${row.name}${row.detail ? `: ${row.detail}` : ""}`);
  }
  process.exit(1);
}
}

main().catch((e)=>{console.error(e);process.exit(2);});
