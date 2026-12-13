#!/usr/bin/env node
/**
 * Discovery tests.
 *
 * What the Add screen now offers, and what it must never claim.
 *
 *   1. Offering: a remembered amount is an offer, never a fill; an unknown
 *      person is not offered somebody else's history; unrelated records are not
 *      shown.
 *   2. Provenance: every filled field says where it came from, and the count on
 *      the progress line counts records only — never the person's own words.
 *   3. Tenant isolation and financial safety: another business can never supply
 *      a suggestion, and taking an offer leaves the entry unverified.
 *   4. Cost: the number of queries does not grow with the number of candidates.
 *   5. Summary: the progress line and the card agree, because both ask the same
 *      rule whether the draft still waits on an answer.
 *
 *   node qa/discovery-tests.cjs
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
/* 1. Planning: offers and provenance (pure)                                   */
/* -------------------------------------------------------------------------- */

section("1. What the draft offers, and what it says it rests on");

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "discovery-"));
const tsc = path.join(ROOT, "node_modules", ".bin", "tsc");
execFileSync(
  fs.existsSync(tsc) ? tsc : "npx",
  [
    "src/lib/intake/extract.ts",
    "src/lib/intake/plan.ts",
    "src/lib/discovery/types.ts",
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

const { planDraft, draftPending } = require(path.join(outDir, "intake/plan.js"));
const {
  duplicateFor,
  referenceFor,
  bankFor,
  duplicateNeedsConfirm,
} = require(path.join(outDir, "discovery/types.js"));

const TODAY = "2026-03-15";

const NO_READINGS = {
  amount: null,
  date: null,
  party: null,
  type: null,
  reference: null,
  dueDate: null,
  total: null,
  tax: null,
};

function candidate(overrides = {}) {
  return {
    index: 0,
    evidence: "Received ₹5,000 from Suresh Kumar",
    amountMinor: 500000,
    direction: "in",
    type: "money_in",
    date: TODAY,
    dateFromText: false,
    partyName: "Suresh Kumar",
    partyRole: "customer",
    vpa: null,
    reference: null,
    invoiceRef: null,
    description: "Received ₹5,000 from Suresh Kumar",
    documentKind: "message",
    invoice: null,
    paymentLink: false,
    personal: false,
    confidence: 0.8,
    reasons: ["amount_found"],
    language: null,
    page: null,
    pageCount: 1,
    fields: { ...NO_READINGS },
    ...overrides,
  };
}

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
      party: { id: "party-suresh", name: "Suresh Kumar", kind: "customer" },
      basis: "exact",
    },
    profiles: [],
    defaultOnly: false,
    matchedBill: null,
    ...overrides,
  };
}

const USUAL = { amountMinor: 480000, count: 6, side: "in" };

const offered = planDraft(candidate({ amountMinor: null }), planContext({ usualAmount: USUAL }));
check("a missing amount is still a question", offered.asks.amount === true);
check("the remembered amount is offered", offered.offers.length === 1, String(offered.offers.length));
check(
  "the offer carries the remembered figure and its count",
  offered.offers[0]?.amountMinor === 480000 && offered.offers[0]?.count === 6,
  JSON.stringify(offered.offers[0]),
);
check("the planner does not fill the offered amount", offered.amountMinor === null, String(offered.amountMinor));
check("the draft is not ready while the amount is missing", offered.status === "needs_input", offered.status);
check(
  "an offer never claims verification",
  !JSON.stringify(offered).includes("authoritative") && !JSON.stringify(offered).includes("matched"),
);

const typedAmount = planDraft(candidate(), planContext({ usualAmount: USUAL }));
check("a stated amount is never replaced by a remembered one", typedAmount.amountMinor === 500000);
check("a stated amount needs no offer", typedAmount.offers.length === 0, String(typedAmount.offers.length));

const unknownPerson = planDraft(
  candidate({ amountMinor: null, partyName: "Rahul Sharma" }),
  planContext({ party: { status: "none" }, usualAmount: USUAL }),
);
check("an unmatched person gets no offer", unknownPerson.offers.length === 0, String(unknownPerson.offers.length));

const outSide = planDraft(
  candidate({ amountMinor: null, type: "money_out", direction: "out", partyName: "Gupta Electricals" }),
  planContext({
    party: {
      status: "matched",
      party: { id: "party-gupta", name: "Gupta Electricals", kind: "supplier" },
      basis: "exact",
    },
    usualAmount: { amountMinor: 250000, count: 4, side: "out" },
  }),
);
check("money out is offered on the outgoing side", outSide.offers[0]?.side === "out", JSON.stringify(outSide.offers[0]));

/* ---- provenance ---------------------------------------------------------- */

section("2. Every filled field says where it came from");

const readings = {
  ...NO_READINGS,
  amount: { confidence: 0.9, evidence: "₹5,000" },
  party: { confidence: 0.8, evidence: "Suresh Kumar" },
  type: { confidence: 0.85, evidence: "Received" },
  date: { confidence: 0.8, evidence: "15/03/2026" },
};
// A type that needs both an account and a category, so the count can tell the
// record fills apart from the values read out of the sentence.
const booked = candidate({ type: "income", direction: null, dateFromText: true, fields: readings });
const fromText = planDraft(booked, planContext({ source: "text" }));
check("a typed amount has a text origin", fromText.origins.amount?.kind === "text", JSON.stringify(fromText.origins.amount));
check(
  "a text origin keeps the words it came from",
  fromText.origins.amount?.evidence === "₹5,000",
  String(fromText.origins.amount?.evidence),
);
check(
  "the matched person has a record origin",
  fromText.origins.party?.kind === "record" && fromText.origins.party.basis === "party_match",
  JSON.stringify(fromText.origins.party),
);
check(
  "the account is a record value with a basis",
  fromText.origins.account?.kind === "record" && fromText.origins.account.basis === "last_used",
  JSON.stringify(fromText.origins.account),
);
check(
  "the category is a record value with a basis",
  fromText.origins.category?.kind === "record",
  JSON.stringify(fromText.origins.category),
);

const fromDocument = planDraft(booked, planContext({ source: "document" }));
check("a document reading is not called typed", fromDocument.origins.amount?.kind === "document", fromDocument.origins.amount?.kind);

const fromChat = planDraft(booked, planContext({ source: "whatsapp" }));
check("a shared message is its own origin", fromChat.origins.amount?.kind === "message", fromChat.origins.amount?.kind);

/* ---- the count on the progress line -------------------------------------- */

section("3. The count says records only, never the person's own words");

const counted = planDraft(booked, planContext({ source: "text" }));
check("the account and category are the only record fills", counted.prepared === 2, String(counted.prepared));
check(
  "the values read from the text are counted apart",
  counted.preparedText >= 3,
  `${counted.preparedText} text / ${counted.prepared} records`,
);
const countNote = counted.notes.find((note) => note.key === "preparedFromRecords");
check("the note carries the record count only", countNote?.count === 2, JSON.stringify(countNote));

const textOnly = planDraft(
  booked,
  planContext({
    accounts: [
      { id: "a1", name: "One" },
      { id: "a2", name: "Two" },
    ],
    defaultAccountId: null,
    lastCategory: { income: null, expense: null },
    categories: [
      { id: "c1", name: "Sales", kind: "income" },
      { id: "c2", name: "Repairs", kind: "income" },
    ],
  }),
);
check("nothing was filled from records", textOnly.prepared === 0, String(textOnly.prepared));
check(
  "no misleading count is shown",
  !textOnly.notes.some((note) => note.key === "preparedFromRecords"),
  JSON.stringify(textOnly.notes.map((note) => note.key)),
);
check("the text is still counted, separately", textOnly.preparedText >= 3, String(textOnly.preparedText));

const billPlan = planDraft(
  booked,
  planContext({ matchedBill: { id: "bill-1", ref: "INV-204", remainingMinor: 500000 } }),
);
check("a matched bill is one more record fill", billPlan.prepared === 3, String(billPlan.prepared));
check("the bill is still only pointed out", billPlan.notes.some((note) => note.key === "billMatched"));

/* ---- an account the records remember ------------------------------------- */

const usualAccount = planDraft(
  candidate(),
  planContext({ usualAccountId: "acc-cash", defaultAccountId: "acc-bank" }),
);
check("the account used with this person wins", usualAccount.accountId === "acc-cash", String(usualAccount.accountId));
check(
  "and it is labelled as a record value",
  usualAccount.origins.account?.kind === "record" && usualAccount.origins.account.basis === "last_used",
  JSON.stringify(usualAccount.origins.account),
);
check(
  "the business default is not explained over it",
  !usualAccount.notes.some((note) => note.key === "defaultAccount"),
  JSON.stringify(usualAccount.notes.map((note) => note.key)),
);

/* -------------------------------------------------------------------------- */
/* 2. Preparation against the real ledger, with a second tenant               */
/* -------------------------------------------------------------------------- */

section("4. The Add screen reads its own business only");

const SOURCE_DB = path.join(ROOT, "data", "ledger.db");
if (!fs.existsSync(SOURCE_DB)) {
  console.error(`No ledger at ${SOURCE_DB}; start the app once to seed it.`);
  process.exit(2);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "discovery-db-"));
const testDbPath = path.join(workDir, "ledger.db");
for (const suffix of ["", "-wal", "-shm"]) {
  if (fs.existsSync(`${SOURCE_DB}${suffix}`)) fs.copyFileSync(`${SOURCE_DB}${suffix}`, `${testDbPath}${suffix}`);
}
process.env.KHATA_DB_PATH = testDbPath;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");

const KA = "biz-kaveri";
const ACTOR = "usr-meera";
const OTHER = "biz-discovery-tenant";
const today = new Date().toISOString().slice(0, 10);

{
  const db = new DatabaseSync(testDbPath);

  // A business that shares the customer's name, so a cross-tenant leak would be
  // visible as the wrong party id in the result.
  const at = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO business (id, name, legal_name, currency, locale, timezone, address, phone, email, gstin, created_at, updated_at)
     VALUES (?, 'Discovery Tenant', NULL, 'INR', 'en', 'Asia/Kolkata', NULL, NULL, NULL, NULL, ?, ?)`,
  ).run(OTHER, at, at);
  db.prepare(
    `INSERT OR REPLACE INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES ('la-disc-iso', ?, 'AR-DISC', 'Anilkumar', 'receivable', 0, ?)`,
  ).run(OTHER, at);
  db.prepare(
    `INSERT OR REPLACE INTO parties (id, business_id, ledger_account_id, kind, name, contact_person, phone, email, gstin, address, notes, is_archived, created_at, updated_at)
     VALUES ('party-disc-iso', ?, 'la-disc-iso', 'customer', 'Anilkumar', NULL, NULL, NULL, NULL, NULL, NULL, 0, ?, ?)`,
  ).run(OTHER, at, at);
  db.prepare(
    `INSERT OR REPLACE INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES ('la-disc-cash', ?, 'AST-DISC', 'Cash', 'asset', 0, ?)`,
  ).run(OTHER, at);
  db.prepare(
    `INSERT OR REPLACE INTO financial_accounts (id, business_id, ledger_account_id, name, kind, institution, masked_number, opening_balance_minor, opening_date, notes, is_archived, sort_order, created_at, updated_at)
     VALUES ('fa-disc-iso', ?, 'la-disc-cash', 'Cash counter', 'cash', NULL, NULL, 0, ?, NULL, 0, 1, ?, ?)`,
  ).run(OTHER, at.slice(0, 10), at, at);
  db.close();
}

const { prepareIntake } = require(path.join(ROOT, "src/lib/intake/prepare.ts"));
const { createTransaction } = require(path.join(ROOT, "src/lib/ledger.ts"));
const { createPartyRecord } = require(path.join(ROOT, "src/lib/parties/service.ts"));
const { one } = require(path.join(ROOT, "src/lib/db/index.ts"));

/**
 * Post real entries through the real engine, so the history under test is
 * history the ledger actually produced.
 */
async function postPayment({ businessId, actor, partyId, accountId, amount, date, reference = "" }) {
  return createTransaction(
    {
      type: "money_in",
      amount,
      date,
      time: "12:00",
      description: "Discovery fixture",
      notes: "",
      partyId,
      categoryId: "",
      accountId,
      counterAccountId: "",
      method: "bank",
      referenceNo: reference,
      dueDate: "",
      verificationStatus: "unverified",
      verificationSource: "manual_entry",
      evidenceRef: "",
    },
    { businessId, actor, timeZone: "Asia/Kolkata" },
  );
}

(async () => {
  const repeat = await createPartyRecord({
    businessId: KA,
    actor: ACTOR,
    kind: "customer",
    name: "Anilkumar",
    notes: "Discovery test",
  });
  const quiet = await createPartyRecord({
    businessId: KA,
    actor: ACTOR,
    kind: "customer",
    name: "Pooja Nair",
    notes: "Discovery test: no history",
  });

  const account = await one(
    `SELECT fa.id, fa.business_id FROM financial_accounts fa
     WHERE fa.business_id = ? AND fa.kind = 'bank' LIMIT 1`,
    [KA],
  );
  for (const amount of ["1000", "2000", "3000"]) {
    const posted = await postPayment({
      businessId: KA,
      actor: ACTOR,
      partyId: repeat.id,
      accountId: account.id,
      amount,
      date: today,
    });
    check(`the fixture entry of ${amount} posts`, posted.ok === true, JSON.stringify(posted).slice(0, 120));
  }

  /* ---- offering ---------------------------------------------------------- */

  const known = await prepareIntake(KA, { text: "Received from Anilkumar", today });
  const draft = known[0];
  check("the repeat customer is matched", draft?.plan.partyId === repeat.id, String(draft?.plan.partyId));
  check("the draft asks for the amount", draft?.plan.asks.amount === true);
  check("the remembered amount is offered", draft?.plan.offers.length === 1, JSON.stringify(draft?.plan.offers));
  check("the offer is the middle of the last three", draft?.plan.offers[0]?.amountMinor === 200000, String(draft?.plan.offers[0]?.amountMinor));
  check("the offer knows how many entries it rests on", draft?.plan.offers[0]?.count === 3, String(draft?.plan.offers[0]?.count));
  check("the amount is not filled in", draft?.plan.amountMinor === null, String(draft?.plan.amountMinor));
  check("the entry stays unverified as a draft", draft?.plan.status === "needs_input", String(draft?.plan.status));

  const noHistory = await prepareIntake(KA, { text: "Received from Pooja Nair", today });
  check("a person with no history is matched", noHistory[0]?.plan.partyId === quiet.id, String(noHistory[0]?.plan.partyId));
  check("and gets no offer from other people's entries", noHistory[0]?.plan.offers.length === 0, JSON.stringify(noHistory[0]?.plan.offers));

  const stranger = await prepareIntake(KA, { text: "Received from Vikram Nobody", today });
  check("a stranger is never matched", stranger[0]?.plan.partyId === null, String(stranger[0]?.plan.partyId));
  check("a stranger gets no offer", stranger[0]?.plan.offers.length === 0, JSON.stringify(stranger[0]?.plan.offers));

  /* ---- tenant isolation --------------------------------------------------- */

  const otherTenant = await prepareIntake(OTHER, { text: "Received from Anilkumar", today });
  check(
    "the same name in another business is that business's party",
    otherTenant[0]?.plan.partyId === "party-disc-iso",
    String(otherTenant[0]?.plan.partyId),
  );
  check(
    "another business never sees this business's history",
    otherTenant[0]?.plan.offers.length === 0,
    JSON.stringify(otherTenant[0]?.plan.offers),
  );

  /* ---- an accepted offer changes nothing financial ------------------------ */

  const confirmed = await postPayment({
    businessId: KA,
    actor: ACTOR,
    partyId: repeat.id,
    accountId: account.id,
    amount: "2000",
    date: today,
  });
  check("a confirmed entry still posts through the engine", confirmed.ok === true, JSON.stringify(confirmed).slice(0, 120));
  if (confirmed.ok) {
    const row = await one(
      `SELECT business_id, verification_status, verification_authority FROM transactions WHERE id = ?`,
      [confirmed.id],
    );
    check("the accepted amount does not verify the entry", row.verification_status === "unverified", String(row.verification_status));
    check("no authority is claimed", row.verification_authority !== "authoritative", String(row.verification_authority));
    check("the entry belongs to the session's business", row.business_id === KA, String(row.business_id));
  }

  /* ---- cost --------------------------------------------------------------- */

  section("5. More candidates do not mean more queries");

  const originalPrepare = DatabaseSync.prototype.prepare;
  let statements = 0;
  DatabaseSync.prototype.prepare = function countStatements(sql) {
    statements += 1;
    return originalPrepare.call(this, sql);
  };

  try {
    const lines = (count) =>
      Array.from({ length: count }, (_, index) => {
        const day = String((index % 28) + 1).padStart(2, "0");
        return `Received ₹${100 + index} from Anilkumar on ${day}/01/2026`;
      }).join("\n");

    statements = 0;
    const single = await prepareIntake(KA, { text: lines(1), today });
    const singleQueries = statements;

    statements = 0;
    const many = await prepareIntake(KA, { text: lines(25), today });
    const manyQueries = statements;

    check("one candidate prepares", single.length === 1, String(single.length));
    check("twenty-five candidates prepare", many.length === 25, String(many.length));
    check(
      "the query count does not grow with the candidates",
      manyQueries <= singleQueries + 2,
      `${singleQueries} queries for 1, ${manyQueries} for 25`,
    );
    console.log(`   queries: 1 candidate ${singleQueries}, 25 candidates ${manyQueries}`);
  } finally {
    DatabaseSync.prototype.prepare = originalPrepare;
  }

  /* ---- one rule for the card and the summary ------------------------------ */

  section("6. The summary and the card agree about the amount");

  const waitingForAmount = planDraft(candidate({ amountMinor: null }), planContext({ usualAmount: USUAL }));
  check("a draft that asks for an amount is waiting", draftPending(waitingForAmount, null) === true);
  check(
    "taking the offered amount answers the only question",
    draftPending(waitingForAmount, 480000) === false,
  );

  const everyValue = planDraft(candidate(), planContext());
  check("a draft with every value is not waiting", draftPending(everyValue, 500000) === false);
  check("clearing a filled amount puts the draft back to waiting", draftPending(everyValue, null) === true);

  const secondQuestion = planDraft(
    candidate({ amountMinor: null }),
    planContext({
      usualAmount: USUAL,
      accounts: [
        { id: "a1", name: "One" },
        { id: "a2", name: "Two" },
      ],
      defaultAccountId: null,
    }),
  );
  check("the second question is really open", secondQuestion.asks.account === true);
  check(
    "an open question keeps the draft waiting after the amount is set",
    draftPending(secondQuestion, 480000) === true,
  );

  const leftOut = planDraft(candidate({ personal: true }), planContext());
  check("a draft left out as personal is never counted as waiting", draftPending(leftOut, null) === false);

  /* ---- a lookup that fails ------------------------------------------------ */

  section("7. A history lookup that fails leaves the question, not an error");

  // History is only ever an offer. A failed read must look exactly like a person
  // with no history: the amount is still asked for, and nothing is invented.
  const suggestPath = path.join(ROOT, "src/lib/acquisition/suggest.ts");
  const suggestModule = require(suggestPath);
  const originalHistories = suggestModule.historiesForParties;
  suggestModule.historiesForParties = () => {
    throw new Error("simulated history failure");
  };
  try {
    const failed = await prepareIntake(KA, { text: "Received from Anilkumar", today });
    check("the draft is still prepared when the history read fails", failed.length === 1, String(failed.length));
    check("the person is still matched", failed[0]?.plan.partyId === repeat.id, String(failed[0]?.plan.partyId));
    check(
      "a failed lookup offers nothing",
      failed[0]?.plan.offers.length === 0,
      JSON.stringify(failed[0]?.plan.offers),
    );
    check("the amount is still asked for", failed[0]?.plan.asks.amount === true);
  } finally {
    suggestModule.historiesForParties = originalHistories;
  }

  /* ------------------------------------------------------------------------ */
  /* Stage 2 — what may already exist                                        */
  /* ------------------------------------------------------------------------ */

  section("8. Duplicate, reference and bank-line rules (pure)");

  const PURE_INDEX = {
    entries: [
      { id: "tx-a", ref: "KH-1", amountMinor: 500000, date: TODAY, side: "in", partyId: "p-a", partyName: "Anilkumar", reference: "123456789012" },
      { id: "tx-b", ref: "KH-2", amountMinor: 500000, date: TODAY, side: "in", partyId: "p-a", partyName: "Anilkumar", reference: null },
      { id: "tx-c", ref: "KH-3", amountMinor: 300000, date: TODAY, side: "in", partyId: "p-c", partyName: "Chandra", reference: "999999999999" },
    ],
    bankLines: [],
    messages: [
      { id: "sms-1", amountMinor: 700000, date: TODAY, side: "in", reference: "555555555555", counterpartyName: "Ravi" },
    ],
  };
  const about = (overrides = {}) => ({
    amountMinor: 500000,
    date: TODAY,
    side: "in",
    partyId: null,
    reference: null,
    ...overrides,
  });
  const line = (id, amountMinor, extra = {}) => ({
    id,
    statementId: `st-${id}`,
    amountMinor,
    date: TODAY,
    side: "in",
    reference: null,
    counterpartyName: null,
    narration: "UPI credit",
    ...extra,
  });

  const exactDuplicate = duplicateFor(PURE_INDEX, about({ partyId: "p-a", reference: "123456789012" }));
  check(
    "an existing payment is found by its reference",
    exactDuplicate?.level === "exact" && exactDuplicate.basis === "reference",
    JSON.stringify(exactDuplicate),
  );
  check("an exact duplicate names the entry", exactDuplicate?.transactionId === "tx-a", String(exactDuplicate?.transactionId));
  check("an exact duplicate must be confirmed", duplicateNeedsConfirm(exactDuplicate) === true);

  const otherPerson = duplicateFor(PURE_INDEX, about({ partyId: "p-c" }));
  check("the same amount from another person is not a duplicate", otherPerson === null, JSON.stringify(otherPerson));
  const otherSide = duplicateFor(PURE_INDEX, about({ side: "out", partyId: "p-a" }));
  check("the same amount on the other side is not a duplicate", otherSide === null, JSON.stringify(otherSide));

  const repeated = duplicateFor(PURE_INDEX, about({ partyId: "p-a" }));
  check(
    "a repeated payment is a possible duplicate",
    repeated?.level === "possible" && repeated.basis === "amount_party_date",
    JSON.stringify(repeated),
  );
  check("a repeated payment is never blocked", duplicateNeedsConfirm(repeated) === false);
  check("no duplicate asks for no confirmation", duplicateNeedsConfirm(null) === false);

  const oneEntry = { ...PURE_INDEX, entries: [PURE_INDEX.entries[2]] };
  check(
    "one entry of the same amount on the same day is possible",
    duplicateFor(oneEntry, about({ amountMinor: 300000 }))?.basis === "amount_date",
  );
  check("two candidates with no person name neither", duplicateFor(PURE_INDEX, about()) === null);

  const shared = referenceFor(PURE_INDEX, { reference: "123456789012", amountMinor: 500000, side: "in" });
  check("a reference already in the books is found", shared?.status === "shared", JSON.stringify(shared));
  check("a reference hit names its source", shared?.hits[0]?.kind === "entry", JSON.stringify(shared?.hits[0]));
  check(
    "the same reference on the other side is a conflict",
    referenceFor(PURE_INDEX, { reference: "123456789012", amountMinor: 500000, side: "out" })?.status === "conflict",
  );
  check(
    "the same reference for another amount is a conflict",
    referenceFor(PURE_INDEX, { reference: "123456789012", amountMinor: 510000, side: "in" })?.status === "conflict",
  );
  check(
    "a short reference is not matched loosely",
    referenceFor(PURE_INDEX, { reference: "12", amountMinor: 500000, side: "in" }) === null,
  );
  check(
    "a reference in a bank message is found",
    referenceFor(PURE_INDEX, { reference: "555555555555", amountMinor: 700000, side: "in" })?.hits[0]?.kind === "message",
  );

  const oneLine = bankFor({ ...PURE_INDEX, bankLines: [line("ln-1", 500000)] }, about());
  check(
    "a bank line of the same amount on the same day matches exactly",
    oneLine.status === "exact" && oneLine.lineId === "ln-1",
    JSON.stringify(oneLine),
  );
  const twoLines = bankFor({ ...PURE_INDEX, bankLines: [line("ln-1", 500000), line("ln-2", 500000)] }, about());
  check(
    "two lines that fit are ambiguous, not chosen",
    twoLines.status === "ambiguous" && twoLines.count === 2,
    JSON.stringify(twoLines),
  );
  check(
    "a smaller bank line is not offered as this payment",
    bankFor({ ...PURE_INDEX, bankLines: [line("ln-3", 300000)] }, about()).status === "none",
  );
  check(
    "a line near the date is probable, not exact",
    bankFor(
      { ...PURE_INDEX, bankLines: [line("ln-4", 500000, { date: "2026-03-12" })] },
      about({ date: "2026-03-15" }),
    ).status === "probable",
  );

  /* ---- the same questions against the real ledger ------------------------ */

  const { getReviewItem, setItemReviewStatus } = require(
    path.join(ROOT, "src/lib/acquisition/store.ts"),
  );
  const { reconcileStatementLine } = require(path.join(ROOT, "src/lib/upi/service.ts"));

  /** One imported statement line, with the minimum the importer would write. */
  function addStatementLine({
    id,
    businessId,
    accountId,
    amountMinor,
    date,
    direction = "credit",
    reference = null,
    narration = "UPI credit",
  }) {
    const db = new DatabaseSync(testDbPath);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR REPLACE INTO statement_imports
         (id, business_id, account_id, filename, format, content_sha256, row_count,
          imported_count, duplicate_count, skipped_count, period_from, period_to, created_at, created_by)
       VALUES (?, ?, ?, ?, 'csv', ?, 1, 1, 0, 0, ?, ?, ?, ?)`,
    ).run(`st-${id}`, businessId, accountId, `${id}.csv`, `sha-${id}`, date, date, now, ACTOR);
    db.prepare(
      `INSERT OR REPLACE INTO statement_lines
         (id, business_id, statement_id, line_no, value_date, narration, amount_minor, direction,
          method, counterparty_name, counterparty_vpa, upi_reference, bank_reference, balance_minor,
          line_hash, status, created_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?, 'upi', NULL, NULL, ?, ?, NULL, ?, 'unmatched', ?)`,
    ).run(id, businessId, `st-${id}`, date, narration, amountMinor, direction, reference, reference, `hash-${id}`, now);
    db.close();
  }

  /** One acquired review item, as the engine stores it. */
  function addItem({ id, businessId, fields, evidenceText = "UPI payment" }) {
    const db = new DatabaseSync(testDbPath);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR REPLACE INTO acquisition_items
         (id, business_id, source_type, source_ref, fingerprint, evidence_ref, evidence_text,
          retrieved_at, payload, confidence, consent, duplicate_status, duplicate_of, match_status,
          match_party_id, match_detail, review_status, review_reasons, created_at, created_by, updated_at)
       VALUES (?, ?, 'upi_qr', ?, ?, NULL, ?, ?, ?, 0.9, 'granted', 'new', NULL, 'none',
               NULL, NULL, 'needs_review', '[]', ?, ?, ?)`,
    ).run(id, businessId, `ref-${id}`, `fp-${id}`, evidenceText, now, JSON.stringify(fields), now, ACTOR, now);
    db.close();
  }

  const countEntries = async (businessId) =>
    Number(
      (await one(`SELECT COUNT(*) AS n FROM transactions WHERE business_id = ?`, [businessId])).n,
    );

  section("9. Duplicate awareness on the Add screen");

  const R1 = "111122223333";
  const firstRepeat = await postPayment({
    businessId: KA,
    actor: ACTOR,
    partyId: repeat.id,
    accountId: account.id,
    amount: "5000",
    date: today,
    reference: R1,
  });
  check("the fixture payment with a reference posts", firstRepeat.ok === true, JSON.stringify(firstRepeat).slice(0, 120));

  const samePayment = await prepareIntake(KA, {
    text: `Received ₹5,000 from Anilkumar on ${today} UTR ${R1}`,
    today,
  });
  check(
    "a pasted payment with the same reference is flagged",
    samePayment[0]?.plan.duplicate?.level === "exact",
    JSON.stringify(samePayment[0]?.plan.duplicate),
  );
  check(
    "the flag names the existing entry",
    samePayment[0]?.plan.duplicate?.transactionId === firstRepeat.id,
    String(samePayment[0]?.plan.duplicate?.transactionId),
  );
  check(
    "an exact duplicate is a decision, not a silent post",
    duplicateNeedsConfirm(samePayment[0]?.plan.duplicate) === true,
  );
  check(
    "the same reference is reported as already used",
    samePayment[0]?.plan.referenceCheck?.status === "shared",
    JSON.stringify(samePayment[0]?.plan.referenceCheck),
  );

  const otherCustomer = await prepareIntake(KA, {
    text: `Received ₹5,000 from Pooja Nair on ${today}`,
    today,
  });
  check(
    "the same amount from another customer is not a duplicate",
    otherCustomer[0]?.plan.duplicate === null,
    JSON.stringify(otherCustomer[0]?.plan.duplicate),
  );

  const repeatedToday = await prepareIntake(KA, {
    text: `Received ₹5,000 from Anilkumar on ${today}`,
    today,
  });
  check(
    "a second payment of the same amount to the same person is a hint",
    repeatedToday[0]?.plan.duplicate?.level === "possible",
    JSON.stringify(repeatedToday[0]?.plan.duplicate),
  );
  check(
    "a legitimate repeated payment is never blocked",
    duplicateNeedsConfirm(repeatedToday[0]?.plan.duplicate) === false,
  );

  const R2 = "444455556666";
  const smaller = await postPayment({
    businessId: KA,
    actor: ACTOR,
    partyId: repeat.id,
    accountId: account.id,
    amount: "1500",
    date: today,
    reference: R2,
  });
  check("the reused-reference fixture posts", smaller.ok === true);
  const reused = await prepareIntake(KA, {
    text: `Received ₹1,200 from Anilkumar on ${today} UTR ${R2}`,
    today,
  });
  check(
    "a reference used for another amount is a conflict",
    reused[0]?.plan.referenceCheck?.status === "conflict",
    JSON.stringify(reused[0]?.plan.referenceCheck),
  );
  check(
    "the conflict keeps the original reference",
    reused[0]?.plan.referenceCheck?.reference === R2,
    String(reused[0]?.plan.referenceCheck?.reference),
  );
  const sameMoney = await prepareIntake(KA, {
    text: `Received ₹1,500 from Anilkumar on ${today} UTR ${R2}`,
    today,
  });
  check(
    "the same reference for the same money is shared",
    sameMoney[0]?.plan.referenceCheck?.status === "shared",
    JSON.stringify(sameMoney[0]?.plan.referenceCheck),
  );

  const R3 = "999988887777";
  const otherPayment = await postPayment({
    businessId: OTHER,
    actor: ACTOR,
    partyId: "party-disc-iso",
    accountId: "fa-disc-iso",
    amount: "2500",
    date: today,
    reference: R3,
  });
  check("another business can hold the same reference", otherPayment.ok === true, JSON.stringify(otherPayment).slice(0, 120));
  const foreign = await prepareIntake(KA, {
    text: `Received ₹2,500 from Anilkumar on ${today} UTR ${R3}`,
    today,
  });
  check(
    "one business never sees another's reference",
    foreign[0]?.plan.referenceCheck === null && foreign[0]?.plan.duplicate === null,
    JSON.stringify(foreign[0]?.plan.referenceCheck),
  );
  const own = await prepareIntake(OTHER, {
    text: `Received ₹2,500 from Anilkumar on ${today} UTR ${R3}`,
    today,
  });
  check(
    "each business sees only its own reference",
    own[0]?.plan.referenceCheck?.status === "shared",
    JSON.stringify(own[0]?.plan.referenceCheck),
  );

  section("10. Imported bank lines in the Add card");

  const beforeAnyRead = await countEntries(KA);
  addStatementLine({
    id: "ln-6000",
    businessId: KA,
    accountId: account.id,
    amountMinor: 600000,
    date: today,
    reference: "222233334444",
  });
  const bankMatch = await prepareIntake(KA, {
    text: `Received ₹6,000 from Anilkumar on ${today} UTR 222233334444`,
    today,
  });
  check(
    "a typed entry matches an imported bank line exactly",
    bankMatch[0]?.plan.bankLine?.status === "exact",
    JSON.stringify(bankMatch[0]?.plan.bankLine),
  );
  check(
    "the offer names the line",
    bankMatch[0]?.plan.bankLine?.lineId === "ln-6000",
    JSON.stringify(bankMatch[0]?.plan.bankLine),
  );
  check("reading the screen posts nothing", (await countEntries(KA)) === beforeAnyRead);

  addStatementLine({
    id: "ln-6000-b",
    businessId: KA,
    accountId: account.id,
    amountMinor: 600000,
    date: today,
    reference: null,
  });
  const ambiguousBank = await prepareIntake(KA, {
    text: `Received ₹6,000 from Anilkumar on ${today} UTR 222233334444`,
    today,
  });
  check(
    "two fitting lines are reported as ambiguous",
    ambiguousBank[0]?.plan.bankLine?.status === "ambiguous" && ambiguousBank[0]?.plan.bankLine?.count === 2,
    JSON.stringify(ambiguousBank[0]?.plan.bankLine),
  );

  addStatementLine({
    id: "ln-3000",
    businessId: KA,
    accountId: account.id,
    amountMinor: 300000,
    date: today,
    reference: null,
  });
  const partialBank = await prepareIntake(KA, {
    text: `Received ₹9,000 from Anilkumar on ${today}`,
    today,
  });
  check(
    "a smaller bank line is not offered as a partial settlement",
    partialBank[0]?.plan.bankLine?.status === "none",
    JSON.stringify(partialBank[0]?.plan.bankLine),
  );

  addStatementLine({
    id: "ln-7000",
    businessId: KA,
    accountId: account.id,
    amountMinor: 700000,
    date: today,
    reference: null,
  });
  const unmatchedEntry = await prepareIntake(KA, {
    text: `Received ₹7,000 from Pooja Nair on ${today}`,
    today,
  });
  check(
    "an imported line with no ledger entry names no duplicate, only evidence",
    unmatchedEntry[0]?.plan.duplicate === null && unmatchedEntry[0]?.plan.bankLine?.status === "exact",
    JSON.stringify(unmatchedEntry[0]?.plan.bankLine),
  );
  check("the unmatched line is still unmatched", (await one(
    `SELECT status FROM statement_lines WHERE id = 'ln-7000'`,
  )).status === "unmatched");

  section("11. A failed matching service leaves the ordinary Add screen");

  const duplicatesModule = require(path.join(ROOT, "src/lib/discovery/duplicates.ts"));
  const originalIndex = duplicatesModule.loadEvidenceIndex;
  duplicatesModule.loadEvidenceIndex = () => {
    throw new Error("simulated evidence failure");
  };
  try {
    const survived = await prepareIntake(KA, { text: "Received ₹4,000 from Anilkumar", today });
    check("the draft is still prepared", survived.length === 1, String(survived.length));
    check("the person is still matched", survived[0]?.plan.partyId === repeat.id, String(survived[0]?.plan.partyId));
    check("no duplicate is claimed without a lookup", survived[0]?.plan.duplicate === null);
    check("no bank line is claimed without a lookup", survived[0]?.plan.bankLine?.status === "none");
  } finally {
    duplicatesModule.loadEvidenceIndex = originalIndex;
  }

  section("12. The imported item keeps its structure");

  addItem({
    id: "item-1",
    businessId: KA,
    evidenceText: "upi://pay?pa=anil@oktest&am=4500&tn=Shop work",
    fields: {
      amountMinor: { value: 450000, confidence: 0.95, evidence: "am=4500" },
      payeeName: { value: "Anilkumar", confidence: 0.9, evidence: "pn=Anilkumar" },
      vpa: { value: "anil@oktest", confidence: 0.95, evidence: "pa=anil@oktest" },
      reference: { value: "888888888888", confidence: 0.9, evidence: "tr=888888888888" },
      direction: { value: "in", confidence: 0.9, evidence: "UPI credit" },
      date: { value: today, confidence: 0.8, evidence: "retrieved today" },
    },
  });
  const fromItem = await prepareIntake(KA, {
    text: "Received from Anilkumar",
    today,
    itemId: "item-1",
  });
  check(
    "the item supplies the amount the text did not state",
    fromItem[0]?.plan.amountMinor === 450000,
    String(fromItem[0]?.plan.amountMinor),
  );
  check(
    "the item supplies its reference",
    fromItem[0]?.plan.reference === "888888888888",
    String(fromItem[0]?.plan.reference),
  );
  check(
    "the amount keeps the item as its origin",
    fromItem[0]?.plan.origins.amount?.kind === "acquired_item" &&
      fromItem[0]?.plan.origins.amount?.itemId === "item-1",
    JSON.stringify(fromItem[0]?.plan.origins.amount),
  );
  check("the draft says which item it came from", fromItem[0]?.item?.id === "item-1", JSON.stringify(fromItem[0]?.item));
  check("the item amount answers the question", fromItem[0]?.plan.asks.amount === false);

  addItem({
    id: "item-2",
    businessId: KA,
    fields: { payeeName: { value: "Anilkumar", confidence: 0.9, evidence: "pn=Anilkumar" } },
  });
  const sparseItem = await prepareIntake(KA, {
    text: "Received from Anilkumar",
    today,
    itemId: "item-2",
  });
  check(
    "a field the item does not carry stays a question",
    sparseItem[0]?.plan.amountMinor === null && sparseItem[0]?.plan.asks.amount === true,
    JSON.stringify(sparseItem[0]?.plan.asks),
  );
  check(
    "nothing is invented to fill it",
    sparseItem[0]?.plan.offers.length === 1 && sparseItem[0]?.plan.amountMinor === null,
    JSON.stringify(sparseItem[0]?.plan.offers),
  );
  const foreignItem = await prepareIntake(OTHER, {
    text: "Received from Anilkumar",
    today,
    itemId: "item-1",
  });
  check(
    "another business cannot use this item",
    foreignItem[0]?.item === null && foreignItem[0]?.plan.amountMinor === null,
    JSON.stringify(foreignItem[0]?.item),
  );

  section("13. Confirmation and idempotency");

  const postedEntry = await postPayment({
    businessId: KA,
    actor: ACTOR,
    partyId: repeat.id,
    accountId: account.id,
    amount: "6000",
    date: today,
  });
  check("the entry posts first", postedEntry.ok === true, JSON.stringify(postedEntry).slice(0, 120));
  const linked = await reconcileStatementLine({
    businessId: KA,
    actor: ACTOR,
    lineId: "ln-6000",
    transactionId: postedEntry.id,
    timeZone: "Asia/Kolkata",
  });
  check("the bank line links to the entry", linked.ok === true, JSON.stringify(linked));
  const verified = await one(
    `SELECT verification_status, verification_authority FROM transactions WHERE id = ?`,
    [postedEntry.id],
  );
  check(
    "only an imported line makes the entry matched",
    verified.verification_status === "matched" && verified.verification_authority === "authoritative",
    JSON.stringify(verified),
  );
  const linkedAgain = await reconcileStatementLine({
    businessId: KA,
    actor: ACTOR,
    lineId: "ln-6000",
    transactionId: postedEntry.id,
    timeZone: "Asia/Kolkata",
  });
  check(
    "linking the same line twice is refused",
    linkedAgain.ok === false && linkedAgain.reason === "lineAlreadyMatched",
    JSON.stringify(linkedAgain),
  );
  const linkedLine = await one(
    `SELECT status, matched_transaction_id FROM statement_lines WHERE id = 'ln-6000'`,
  );
  check(
    "the line records the entry it was linked to",
    linkedLine.status === "matched" && linkedLine.matched_transaction_id === postedEntry.id,
    JSON.stringify(linkedLine),
  );

  await setItemReviewStatus({ businessId: KA, itemId: "item-1", status: "imported" });
  const importedItem = await getReviewItem(KA, "item-1");
  check(
    "the review item is marked imported after confirm",
    importedItem?.review_status === "imported",
    String(importedItem?.review_status),
  );
  check("another business cannot read the item", (await getReviewItem(OTHER, "item-1")) === null);

  section("14. The books and the tenants stay correct");

  const unmatchedBefore = Number(
    (await one(
      `SELECT COUNT(*) AS n FROM statement_lines WHERE business_id = ? AND status = 'unmatched'`,
      [KA],
    )).n,
  );
  await prepareIntake(KA, { text: `Received ₹3,000 from Anilkumar on ${today}`, today });
  const unmatchedAfter = Number(
    (await one(
      `SELECT COUNT(*) AS n FROM statement_lines WHERE business_id = ? AND status = 'unmatched'`,
      [KA],
    )).n,
  );
  check("reading the screen matches nothing by itself", unmatchedBefore === unmatchedAfter);

  const localLine = await prepareIntake(KA, {
    text: `Received ₹3,000 from Anilkumar on ${today}`,
    today,
  });
  check(
    "this business sees its own unmatched line",
    localLine[0]?.plan.bankLine?.status === "exact",
    JSON.stringify(localLine[0]?.plan.bankLine),
  );
  const crossBusiness = await prepareIntake(OTHER, {
    text: `Received ₹3,000 from Anilkumar on ${today}`,
    today,
  });
  check(
    "another business never sees it",
    crossBusiness[0]?.plan.bankLine?.status === "none",
    JSON.stringify(crossBusiness[0]?.plan.bankLine),
  );
  check(
    "another business sees no duplicate from this one",
    crossBusiness[0]?.plan.duplicate === null,
    JSON.stringify(crossBusiness[0]?.plan.duplicate),
  );

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const failure of failures) console.log(`  FAIL  ${failure}`);
    process.exit(1);
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
