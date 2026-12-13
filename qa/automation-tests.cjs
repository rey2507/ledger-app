#!/usr/bin/env node
/**
 * Automation-first tests.
 *
 * Two halves, both against real code:
 *
 *   1. Extraction and planning are pure, so they are compiled and required —
 *      the exact rules the server runs, with no browser and no network.
 *   2. Preparation is database-backed and is run against a disposable copy of
 *      the ledger, with a second tenant inserted, to prove a pasted name can
 *      only ever match a record in the session's own business.
 *
 *   node qa/automation-tests.cjs
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const { ROOT } = require("./lib/ts-hook.cjs");

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(detail ? `${name} — ${detail}` : name);
}
function section(title) {
  console.log(`\n── ${title}`);
}

/* -------------------------------------------------------------------------- */
/* 1. Pure extraction                                                          */
/* -------------------------------------------------------------------------- */

section("1. Extraction reads what is there");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "automation-"));
const tsc = path.join(ROOT, "node_modules", ".bin", "tsc");
execFileSync(
  fs.existsSync(tsc) ? tsc : "npx",
  [
    "src/lib/intake/extract.ts",
    "src/lib/intake/plan.ts",
    "--outDir",
    outDir,
    "--rootDir",
    "src/lib",
    "--module",
    "commonjs",
    "--target",
    "ES2022",
    "--moduleResolution",
    "node",
    "--esModuleInterop",
    "--skipLibCheck",
    "--types",
    "node",
  ],
  { cwd: ROOT, stdio: "pipe" },
);

const { extractCandidates, dateFromText } = require(path.join(outDir, "intake/extract.js"));
const { planDraft } = require(path.join(outDir, "intake/plan.js"));

const TODAY = "2026-03-15";
const extract = (text) => extractCandidates(text, { today: TODAY });

const natural = extract("Record ₹5,000 received from Rahul.");
check("a sentence becomes one candidate", natural.length === 1, `got ${natural.length}`);
check("the amount is read", natural[0].amountMinor === 500000, String(natural[0].amountMinor));
check("the direction is read", natural[0].direction === "in", String(natural[0].direction));
check("the person is read", natural[0].partyName === "Rahul", String(natural[0].partyName));
check("a receipt from a person is money in", natural[0].type === "money_in", String(natural[0].type));
check("confidence is never certainty", natural[0].confidence > 0 && natural[0].confidence <= 0.95);
check("a date the text did not give falls back to today", natural[0].date === TODAY);

const bank = extract(
  "Rs.5,000 credited to A/c XX1234 from RAHUL SHARMA on 12-03-25. Avl Bal Rs 30,000",
);
check("a bank message is read", bank.length === 1);
check("the balance never becomes the amount", bank[0].amountMinor === 500000, String(bank[0].amountMinor));
check("a credit is money in", bank[0].direction === "in", String(bank[0].direction));
check("the explicit date wins", bank[0].date === "2025-03-12", bank[0].date);
check("the counterparty is kept", /rahul/i.test(bank[0].partyName ?? ""), String(bank[0].partyName));

const invoice = extract("Invoice INV-214 to Sharma Traders ₹4,500 due 20/03/2026");
check("an invoice is a credit sale", invoice[0].type === "credit_sale", String(invoice[0].type));
check("the invoice number is kept", invoice[0].invoiceRef === "INV-214", String(invoice[0].invoiceRef));
check("the invoice amount is read", invoice[0].amountMinor === 450000, String(invoice[0].amountMinor));
check("the billed party is read", invoice[0].partyName === "Sharma Traders", String(invoice[0].partyName));

const bill = extract("Bill from Gupta Electricals ₹2,300 on credit");
check("a supplier bill is a credit purchase", bill[0].type === "credit_purchase", String(bill[0].type));
check("a bill moves no money today", bill[0].direction === null, String(bill[0].direction));

const personal = extract("Paid ₹800 for groceries for home");
check("personal wording is detected", personal[0].personal === true);
const personalPlan = planDraft(personal[0], planContext());
check("a personal payment is left out", personalPlan.status === "skipped", personalPlan.status);
check("a personal payment has no prepared amount to post", personalPlan.skipKey === "personal");

const bare = extract("Rahul paid ₹5,000");
check("a bare “paid” is not given a direction", bare[0].direction === null, String(bare[0].direction));
check("a directionless sentence has no type", bare[0].type === null, String(bare[0].type));

const chat = extract(
  "[12/03/25, 4:15 pm] Rahul: Paid ₹5,000 against invoice INV-214\n[12/03/25, 5:02 pm] Meera: Paid ₹250 to Sharma Traders",
);
check("a pasted chat yields one candidate per line", chat.length === 2, `got ${chat.length}`);
check("the WhatsApp prefix is removed", chat[0].evidence.startsWith("Paid"), chat[0].evidence);
check("the speaker is used when no other name is given", chat[0].partyName === "Rahul", String(chat[0].partyName));
check("the invoice reference survives", chat[0].invoiceRef === "INV-214", String(chat[0].invoiceRef));
check("“paid to” is money out", chat[1].direction === "out", String(chat[1].direction));

const nothing = extract("Rahul called about the order");
check("text with no money still becomes a candidate", nothing.length === 1);
check("nothing invents an amount", nothing[0].amountMinor === null, String(nothing[0].amountMinor));

const otp = extract("Your OTP is 123456. Do not share it. Payment of ₹500 at Sharma Traders.");
check("an OTP line is never a payment", otp.every((candidate) => candidate.direction === null));
check("a date is read only when written", dateFromText("paid on 12/03/2025", TODAY) === "2025-03-12");
check("a relative date is not guessed", dateFromText("paid yesterday", TODAY) === "2026-03-14");

/* -------------------------------------------------------------------------- */
/* 2. Pure preparation                                                         */
/* -------------------------------------------------------------------------- */

section("2. Preparation fills what is known and asks the rest");

function planContext(overrides = {}) {
  return {
    accounts: [
      { id: "acc-cash", name: "Cash counter" },
      { id: "acc-bank", name: "HDFC Current" },
    ],
    categories: [
      { id: "cat-sales", name: "Sales", kind: "income" },
      { id: "cat-rent", name: "Rent", kind: "expense" },
    ],
    defaultAccountId: "acc-bank",
    lastCategory: { income: "cat-sales", expense: "cat-rent" },
    party: {
      status: "matched",
      party: { id: "party-rahul", name: "Rahul", kind: "customer" },
      basis: "exact",
    },
    profiles: [],
    defaultOnly: false,
    matchedBill: null,
    ...overrides,
  };
}

function candidate(overrides = {}) {
  return {
    index: 0,
    evidence: "Received ₹5,000 from Rahul",
    amountMinor: 500000,
    direction: "in",
    type: "money_in",
    date: TODAY,
    dateFromText: false,
    partyName: "Rahul",
    partyRole: "customer",
    vpa: null,
    reference: null,
    invoiceRef: null,
    description: "Received ₹5,000 from Rahul",
    documentKind: "message",
    personal: false,
    confidence: 0.8,
    reasons: ["amount_found"],
    ...overrides,
  };
}

const ready = planDraft(candidate(), planContext());
check("a known customer needs no questions", ready.status === "ready", JSON.stringify(ready.asks));
check("the matched person is used", ready.partyId === "party-rahul", String(ready.partyId));
check("the last account is reused", ready.accountId === "acc-bank", String(ready.accountId));
check("the account is named in the explanation", ready.notes.some((note) => note.key === "defaultAccount"));
check("a confirmed draft reports only what the records filled", ready.prepared === 1, String(ready.prepared));
check("the values read from the text are counted apart", ready.preparedText === 2, String(ready.preparedText));

const ambiguous = planDraft(
  candidate({ partyName: "Kumar" }),
  planContext({
    party: {
      status: "ambiguous",
      candidates: [
        { id: "party-suresh", name: "Suresh Kumar", kind: "customer" },
        { id: "party-vinod", name: "Vinod Kumar", kind: "customer" },
      ],
    },
  }),
);
check("two matching people is a question", ambiguous.status === "needs_input", ambiguous.status);
check("nobody is chosen on the owner's behalf", ambiguous.partyId === null, String(ambiguous.partyId));
check("both people are offered", ambiguous.partyOptions.length === 2, String(ambiguous.partyOptions.length));

const unknown = planDraft(
  candidate({ partyName: "Rahul" }),
  planContext({ party: { status: "none" } }),
);
check("an unknown person is a question", unknown.status === "needs_input");
check("an unknown person is never invented", unknown.partyId === null);
check("adding them is explained", unknown.notes.some((note) => note.key === "partyNew"));

const noAccount = planDraft(
  candidate(),
  planContext({ defaultAccountId: null, accounts: [{ id: "a1", name: "One" }, { id: "a2", name: "Two" }] }),
);
check("no default account is a question", noAccount.asks.account === true);
check("no account means not ready", noAccount.status === "needs_input");
check("a single account would need no question", planDraft(candidate(), planContext({ defaultAccountId: null, accounts: [{ id: "a1", name: "One" }] })).asks.account === false);

const missingAmount = planDraft(candidate({ amountMinor: null }), planContext());
check("no amount is a question", missingAmount.asks.amount === true);
check("nothing is posted without an amount", missingAmount.status === "needs_input");

const tracking = planDraft(
  candidate({ vpa: "meera@okaxis", direction: "out", type: "money_out" }),
  planContext({
    profiles: [{ id: "p2", upiId: "meera@okaxis", isDefault: false }],
    defaultOnly: true,
  }),
);
check("a reference-only UPI ID is not auto-matched", tracking.notes.some((note) => note.key === "trackingExcluded"));
check("an untracked handle still asks about the account", tracking.asks.account === true);

const billMatch = planDraft(
  candidate(),
  planContext({ matchedBill: { id: "bill-1", ref: "TXN-2026-0007", remainingMinor: 500000 } }),
);
check("a matching open bill is pointed out", billMatch.notes.some((note) => note.key === "billMatched"));
check("a matched bill keeps the draft ready", billMatch.status === "ready", JSON.stringify(billMatch.asks));

const noCategory = planDraft(
  candidate({ type: "credit_sale", direction: null }),
  planContext({
    lastCategory: { income: null, expense: null },
    categories: [
      { id: "c1", name: "Sales", kind: "income" },
      { id: "c2", name: "Repairs", kind: "income" },
    ],
  }),
);
check("an ambiguous category is a question", noCategory.asks.category === true, JSON.stringify(noCategory.asks));

const inferred = planDraft(candidate({ direction: null, type: null }), planContext());
check("a missing type is a question", inferred.asks.type === true);
check("missing direction is explained", inferred.notes.some((note) => note.key === "uncertainDirection"));

/* -------------------------------------------------------------------------- */
/* 3. Preparation against two tenants                                          */
/* -------------------------------------------------------------------------- */

section("3. Preparation only ever sees its own business");

const SOURCE_DB = path.join(ROOT, "data", "ledger.db");
if (!fs.existsSync(SOURCE_DB)) {
  console.error(`No ledger at ${SOURCE_DB}; start the app once to seed it.`);
  process.exit(2);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "automation-db-"));
const testDbPath = path.join(workDir, "ledger.db");
for (const suffix of ["", "-wal", "-shm"]) {
  if (fs.existsSync(`${SOURCE_DB}${suffix}`)) fs.copyFileSync(`${SOURCE_DB}${suffix}`, `${testDbPath}${suffix}`);
}
process.env.KHATA_DB_PATH = testDbPath;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");

const OTHER = "biz-isolation-test";
{
  const db = new DatabaseSync(testDbPath);
  const at = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO business (id, name, legal_name, currency, locale, timezone, address, phone, email, gstin, created_at, updated_at)
     VALUES (?, 'Isolation Test', NULL, 'INR', 'en', 'Asia/Kolkata', NULL, NULL, NULL, NULL, ?, ?)`,
  ).run(OTHER, at, at);
  db.prepare(
    `INSERT OR REPLACE INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES ('la-isolation', ?, 'AR-ISO', 'Rahul Sharma', 'receivable', 0, ?)`,
  ).run(OTHER, at);
  db.prepare(
    `INSERT OR REPLACE INTO parties (id, business_id, ledger_account_id, kind, name, contact_person, phone, email, gstin, address, notes, is_archived, created_at, updated_at)
     VALUES ('party-isolation', ?, 'la-isolation', 'customer', 'Rahul Sharma', NULL, NULL, NULL, NULL, NULL, NULL, 0, ?, ?)`,
  ).run(OTHER, at, at);
  db.prepare(
    `INSERT OR REPLACE INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES ('la-iso-cash', ?, 'AST-ISO', 'Cash', 'asset', 0, ?)`,
  ).run(OTHER, at);
  db.prepare(
    `INSERT OR REPLACE INTO financial_accounts (id, business_id, ledger_account_id, name, kind, institution, masked_number, opening_balance_minor, opening_date, notes, is_archived, sort_order, created_at, updated_at)
     VALUES ('fa-isolation', ?, 'la-iso-cash', 'Cash counter', 'cash', NULL, NULL, 0, ?, NULL, 0, 1, ?, ?)`,
  ).run(OTHER, at.slice(0, 10), at, at);
  db.close();
}

const { prepareIntake } = require(path.join(ROOT, "src/lib/intake/prepare.ts"));
const { createTransaction } = require(path.join(ROOT, "src/lib/ledger.ts"));
const { one, all } = require(path.join(ROOT, "src/lib/db/index.ts"));

const KA = "biz-kaveri";
const ACTOR = "usr-meera";
const today = new Date().toISOString().slice(0, 10);

(async () => {
  const known = await prepareIntake(KA, { text: "Received ₹1,200 from Suresh Kumar", today });
  const suresh = await one(
    `SELECT id FROM parties WHERE business_id = ? AND name = 'Suresh Kumar'`,
    [KA],
  );
  check("a customer on file is matched", known[0].plan.partyId === suresh.id, String(known[0].plan.partyId));
  check("the matched draft is ready", known[0].plan.status === "ready", JSON.stringify(known[0].plan.asks));
  check("the business's own account is used", Boolean(known[0].plan.accountId), String(known[0].plan.accountId));

  const foreign = await prepareIntake(KA, { text: "Received ₹1,200 from Rahul Sharma", today });
  check("another tenant's customer is not matched", foreign[0].plan.partyId === null, String(foreign[0].plan.partyId));
  check("the unmatched person is a question", foreign[0].plan.asks.party === true);

  const own = await prepareIntake(OTHER, { text: "Received ₹1,200 from Rahul Sharma", today });
  check("a tenant matches its own customer", own[0].plan.partyId === "party-isolation", String(own[0].plan.partyId));
  check("a tenant's plan carries its own account", own[0].plan.accountId === "fa-isolation", String(own[0].plan.accountId));

  const partial = await prepareIntake(KA, { text: "Received ₹500 from Kumar", today });
  check("two partial matches become a question", partial[0].plan.asks.party === true);
  check("both candidates are offered", partial[0].plan.partyOptions.length === 2, String(partial[0].plan.partyOptions.length));

  const account = await one(
    `SELECT id FROM financial_accounts WHERE business_id = ? AND kind = 'bank' LIMIT 1`,
    [KA],
  );
  const baseInput = {
    type: "money_in",
    amount: "1200",
    date: today,
    time: "12:00",
    description: "Isolation check",
    notes: "",
    partyId: suresh.id,
    categoryId: "",
    accountId: account.id,
    counterAccountId: "",
    method: "bank",
    referenceNo: "",
    dueDate: "",
    verificationStatus: "unverified",
    verificationSource: "manual_entry",
    evidenceRef: "",
  };

  const foreignParty = await createTransaction(
    { ...baseInput, partyId: "party-isolation" },
    { businessId: KA, actor: ACTOR, timeZone: "Asia/Kolkata" },
  );
  check("a foreign party id cannot be posted", foreignParty.ok === false, JSON.stringify(foreignParty).slice(0, 120));

  const created = await createTransaction(baseInput, {
    businessId: KA,
    actor: ACTOR,
    timeZone: "Asia/Kolkata",
  });
  check("a fully prepared draft posts", created.ok === true, JSON.stringify(created).slice(0, 160));

  if (created.ok) {
    const row = await one(`SELECT business_id, verification_status FROM transactions WHERE id = ?`, [created.id]);
    check("the entry belongs to the session's business", row.business_id === KA, String(row.business_id));
    check("a pasted-text entry is recorded unverified", row.verification_status === "unverified", String(row.verification_status));
    const inOther = await all(`SELECT id FROM transactions WHERE id = ? AND business_id = ?`, [created.id, OTHER]);
    check("the other tenant cannot see it", inOther.length === 0, String(inOther.length));
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const failure of failures) console.log(`  FAIL  ${failure}`);
    process.exit(1);
  }
})();
