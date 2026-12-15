#!/usr/bin/env node
/**
 * Ledger AI — typed plan, validation, context and read-only retrieval.
 *
 *   node qa/ledger-ai-plan-tests.cjs
 *
 * Everything is offline. The model is a fake `fetch`, and the database is a
 * fresh empty schema in a temporary folder. No real ledger is read or written.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { ROOT } = require("./lib/ts-hook.cjs");

// The database must be prepared before any module that opens it is required.
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-plan-"));
const dbPath = path.join(workDir, "ledger.db");
process.env.KHATA_DB_PATH = dbPath;
process.env.KHATA_DB = "sqlite";
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");

const { DatabaseSync } = require("node:sqlite");
const { SCHEMA_SQL } = require(path.join(ROOT, "src/lib/db/schema.ts"));
{
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA_SQL);
  db.exec("PRAGMA user_version = 19");
  db.close();
}

const plan = require(path.join(ROOT, "src/lib/ledger-ai/plan.ts"));
const planModel = require(path.join(ROOT, "src/lib/ledger-ai/plan-model.ts"));
const context = require(path.join(ROOT, "src/lib/ledger-ai/context.ts"));
const guard = require(path.join(ROOT, "src/lib/ledger-ai/guard.ts"));
const answers = require(path.join(ROOT, "src/lib/assistant/answers.ts"));
const retrieve = require(path.join(ROOT, "src/lib/ledger-ai/retrieve.ts"));
const aiConfig = require(path.join(ROOT, "src/lib/ai/config.ts"));

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${error.message}`);
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${error.message}`);
  }
}

function check(name, value, detail = "") {
  if (value) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ""}`);
  }
}

const TODAY = "2026-12-14";

const VALID_PLAN = {
  version: 1,
  intent: "received",
  focus: "balance",
  range: { kind: "preset", preset: "last_month" },
  compareTo: null,
  party: { text: null, partyId: null, side: "either" },
  amount: { minor: null, toMinor: null, relation: "none" },
  reference: null,
  filters: {
    status: "posted",
    verification: "any",
    source: "any",
    type: "any",
    accountId: null,
    categoryId: null,
    limit: 10,
  },
  confidence: 0.9,
  source: "model",
};

const ENV = {
  CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  CLOUDFLARE_API_TOKEN: "test-token-not-a-real-secret",
  CLOUDFLARE_AI_GATEWAY_ID: "ledger-app",
};

function jsonReply(value) {
  return new Response(JSON.stringify({ result: { response: JSON.stringify(value) } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function textReply(text) {
  return new Response(JSON.stringify({ result: { response: text } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function run() {
  console.log("— one parser, one plan");
  const cases = [
    ["How much did I receive this month?", "received"],
    ["How much did I spend last week?", "spent"],
    ["What's my profit?", "profit"],
    ["who owes me", "receivable"],
    ["I owe the supplier", "payable"],
    ["what is my cash balance", "balances"],
    ["what are my biggest expenses this month", "biggest_expenses"],
    ["compare this month with last month", "compare"],
    ["which bills are pending", "pending"],
    ["how many payments are verified", "verification"],
    ["Is Suresh's payment verified?", "party"],
    ["Does Suresh owe me anything?", "party"],
    ["Rahul owes me how much?", "party"],
    ["show me payments from Asha", "search_transactions"],
    ["which payments are unmatched", "unmatched_payments"],
    ["do I have any duplicate payments", "duplicate_candidates"],
    ["what category should I use for Asha", "suggest_classification"],
    ["why is this payment not matched", "explain_reconciliation"],
    ["record 500 paid to Asha", "record"],
    ["hello", "greeting"],
    ["what is my income", "summary"],
  ];
  for (const [question, intent] of cases) {
    test(`"${question}" plans as ${intent}`, () => {
      const result = plan.planFromRules(question, TODAY);
      if (!result.ok) throw new Error(`no plan: ${result.reason} ${result.detail ?? ""}`);
      if (result.plan.intent !== intent) {
        throw new Error(`got ${result.plan.intent}`);
      }
    });
  }

  test("a party question carries the words, not an id", () => {
    const result = plan.planFromRules("Rahul owes me how much?", TODAY);
    if (!result.ok) throw new Error(result.reason);
    if (result.plan.party.text !== "Rahul") throw new Error(result.plan.party.text);
    if (result.plan.party.partyId !== null) throw new Error("party id was filled by the parser");
  });

  test("a payable question looks on the supplier side", () => {
    const result = plan.planFromRules("what about Suresh the supplier", TODAY);
    if (!result.ok) throw new Error(result.reason);
    if (result.plan.party.side !== "supplier") throw new Error(result.plan.party.side);
  });

  test("a verification question about a person is marked as verification", () => {
    const result = plan.planFromRules("Is Suresh's payment verified?", TODAY);
    if (!result.ok) throw new Error(result.reason);
    if (result.plan.focus !== "verification") throw new Error(result.plan.focus);
  });

  test("a stop word is not a person", () => {
    const result = plan.planFromRules("who owes me", TODAY);
    if (!result.ok) throw new Error(result.reason);
    if (result.plan.intent === "party") throw new Error("read as a party question");
  });

  test("a record request is never a read intent", () => {
    const result = plan.planFromRules("record 500 paid to Asha", TODAY);
    if (!result.ok) throw new Error(result.reason);
    if (result.plan.intent !== "record") throw new Error(result.plan.intent);
  });

  console.log("\n— custom dates, amounts, references and filters");
  test("one ISO date is one day", () => {
    const range = plan.parsePlanRange("what came in on 2026-12-01");
    if (!range || range.kind !== "custom") throw new Error("no custom range");
    if (range.from !== "2026-12-01" || range.to !== "2026-12-01") {
      throw new Error(`${range.from}..${range.to}`);
    }
  });

  test("two ISO dates are a range, in order", () => {
    const range = plan.parsePlanRange("from 2026-12-10 to 2026-12-01");
    if (!range || range.kind !== "custom") throw new Error("no custom range");
    if (range.from !== "2026-12-01" || range.to !== "2026-12-10") {
      throw new Error(`${range.from}..${range.to}`);
    }
  });

  test("a slashed Indian date is day-first", () => {
    const range = plan.parsePlanRange("on 05/12/2026");
    if (!range || range.kind !== "custom") throw new Error("no custom range");
    if (range.from !== "2026-12-05") throw new Error(range.from);
  });

  test("an impossible date is not a range", () => {
    if (plan.parsePlanRange("on 31/02/2026")) throw new Error("accepted 31 February");
  });

  test("last 30 days is a day count", () => {
    const range = plan.parsePlanRange("payments from the last 30 days");
    if (!range || range.kind !== "last_days" || range.days !== 30) {
      throw new Error(JSON.stringify(range));
    }
  });

  test("a day count outside 1..366 is ignored", () => {
    if (plan.parsePlanRange("last 900 days")) throw new Error("accepted 900 days");
  });

  test("rupees become integer paise", () => {
    const amount = plan.parsePlanAmount("payment of ₹1,23,456.78");
    if (!amount || amount.minor !== 12345678) throw new Error(JSON.stringify(amount));
  });

  test("a day count is not read as an amount", () => {
    if (plan.parsePlanAmount("show me payments from the last 30 days")) {
      throw new Error("read 30 days as money");
    }
  });

  test("a date is not read as an amount", () => {
    if (plan.parsePlanAmount("on 2026-12-01")) throw new Error("read a date as money");
  });

  test("a 12-digit reference is kept", () => {
    const reference = plan.parsePlanReference("UTR 123456789012");
    if (reference !== "123456789012") throw new Error(String(reference));
  });

  test("an unverified filter is read", () => {
    const result = plan.planFromRules("show unverified payments", TODAY);
    if (!result.ok) throw new Error(result.reason);
    if (result.plan.filters.verification !== "unverified") {
      throw new Error(result.plan.filters.verification);
    }
  });

  console.log("\n— strict validation");
  const rejects = (name, mutate) => {
    test(name, () => {
      const value = JSON.parse(JSON.stringify(VALID_PLAN));
      mutate(value);
      const result = plan.validateQueryPlan(value, TODAY);
      if (result.ok) throw new Error("plan was accepted");
    });
  };

  rejects("an unknown intent is refused", (value) => {
    value.intent = "delete_everything";
  });
  rejects("an unknown key is refused", (value) => {
    value.sql = "DROP TABLE transactions";
  });
  rejects("a wrong version is refused", (value) => {
    value.version = 2;
  });
  rejects("reversed dates are refused", (value) => {
    value.range = { kind: "custom", from: "2026-12-10", to: "2026-12-01" };
  });
  rejects("a future date is refused", (value) => {
    value.range = { kind: "custom", from: "2026-12-01", to: "2026-12-31" };
  });
  rejects("a range older than five years is refused", (value) => {
    value.range = { kind: "custom", from: "2019-01-01", to: "2019-01-02" };
  });
  rejects("a fractional amount is refused", (value) => {
    value.amount = { minor: 10.5, toMinor: null, relation: "exact" };
  });
  rejects("a zero amount is refused", (value) => {
    value.amount = { minor: 0, toMinor: null, relation: "exact" };
  });
  rejects("a between range in the wrong order is refused", (value) => {
    value.amount = { minor: 900, toMinor: 500, relation: "between" };
  });
  rejects("a limit of 0 is refused", (value) => {
    value.filters.limit = 0;
  });
  rejects("a limit above 50 is refused", (value) => {
    value.filters.limit = 51;
  });
  rejects("an unknown verification filter is refused", (value) => {
    value.filters.verification = "probably";
  });
  rejects("a confidence above 1 is refused", (value) => {
    value.confidence = 1.5;
  });
  rejects("an unknown focus is refused", (value) => {
    value.focus = "whatever";
  });

  test("the valid plan passes unchanged", () => {
    const result = plan.validateQueryPlan(VALID_PLAN, TODAY);
    if (!result.ok) throw new Error(`${result.reason} ${result.detail ?? ""}`);
    if (result.plan.intent !== "received") throw new Error(result.plan.intent);
  });

  console.log("\n— model fallback returns only a plan");
  const rest = aiConfig.resolveAiConfig({ env: ENV });

  await testAsync("a valid model plan is accepted and marked as a model plan", async () => {
    const result = await planModel.planFromModel(
      { question: "pichle mahine kitna aaya", today: TODAY, language: "hi-Latn" },
      { config: rest, fetchImpl: async () => jsonReply(VALID_PLAN) },
    );
    if (!result.ok) throw new Error(`${result.reason} ${result.detail ?? ""}`);
    if (result.plan.source !== "model") throw new Error(result.plan.source);
    if (result.plan.range.kind !== "preset") throw new Error(result.plan.range.kind);
  });

  await testAsync("a model may not choose a party id", async () => {
    const withId = JSON.parse(JSON.stringify(VALID_PLAN));
    withId.intent = "party";
    withId.party = { text: "Suresh", partyId: "another-business-party", side: "either" };
    const result = await planModel.planFromModel(
      { question: "Suresh ka kitna baaki hai", today: TODAY, language: "hi-Latn" },
      { config: rest, fetchImpl: async () => jsonReply(withId) },
    );
    if (!result.ok) throw new Error(result.reason);
    if (result.plan.party.partyId !== null) throw new Error("party id was kept");
  });

  await testAsync("an unknown model intent is refused", async () => {
    const bad = { ...VALID_PLAN, intent: "run_sql" };
    const result = await planModel.planFromModel(
      { question: "something odd", today: TODAY, language: "en" },
      { config: rest, fetchImpl: async () => jsonReply(bad) },
    );
    if (result.ok) throw new Error("accepted an unknown intent");
  });

  await testAsync("a prose reply is refused", async () => {
    const result = await planModel.planFromModel(
      { question: "something odd", today: TODAY, language: "en" },
      { config: rest, fetchImpl: async () => textReply("I recorded it for you.") },
    );
    if (result.ok) throw new Error("accepted prose");
  });

  await testAsync("a reply with the wrong JSON shape is refused", async () => {
    const result = await planModel.planFromModel(
      { question: "something odd", today: TODAY, language: "en" },
      { config: rest, fetchImpl: async () => jsonReply([VALID_PLAN]) },
    );
    if (result.ok) throw new Error("accepted an array");
  });

  await testAsync("no credentials means no model call", async () => {
    let called = false;
    const result = await planModel.planFromModel(
      { question: "something odd", today: TODAY, language: "en" },
      {
        config: aiConfig.resolveAiConfig({ env: {} }),
        fetchImpl: async () => {
          called = true;
          return jsonReply(VALID_PLAN);
        },
      },
    );
    if (called) throw new Error("the model was called without credentials");
    if (result.ok) throw new Error("a plan was returned without a model");
  });

  console.log("\n— conversation context");
  const binding = { sessionId: "session-1", userId: "user-1", businessId: "business-1" };
  const turn = {
    question: "who owes me",
    intent: "receivable",
    range: { kind: "preset", preset: "month" },
    partyText: null,
    at: Date.parse("2026-12-14T10:00:00Z"),
  };

  test("a sealed context opens for the same binding", () => {
    const state = context.appendTurn(null, binding, turn, turn.at);
    const opened = context.openContext(context.sealContext(state), binding, turn.at);
    if (!opened) throw new Error("did not open");
    if (opened.turns.length !== 1) throw new Error(String(opened.turns.length));
  });

  test("a changed value is refused", () => {
    const state = context.appendTurn(null, binding, turn, turn.at);
    const raw = context.sealContext(state);
    const tampered = raw.replace(/^./, (first) => (first === "A" ? "B" : "A"));
    if (context.openContext(tampered, binding, turn.at)) throw new Error("tampering was accepted");
  });

  test("another business cannot read the context", () => {
    const state = context.appendTurn(null, binding, turn, turn.at);
    const raw = context.sealContext(state);
    if (context.openContext(raw, { ...binding, businessId: "business-2" }, turn.at)) {
      throw new Error("cross-business context was accepted");
    }
  });

  test("another user cannot read the context", () => {
    const state = context.appendTurn(null, binding, turn, turn.at);
    const raw = context.sealContext(state);
    if (context.openContext(raw, { ...binding, userId: "user-2" }, turn.at)) {
      throw new Error("cross-user context was accepted");
    }
  });

  test("an idle context expires", () => {
    const state = context.appendTurn(null, binding, turn, turn.at);
    const raw = context.sealContext(state);
    const later = turn.at + context.CONTEXT_IDLE_MS + 1;
    if (context.openContext(raw, binding, later)) throw new Error("idle context did not expire");
  });

  test("a context older than the hard limit expires", () => {
    const state = context.appendTurn(null, binding, turn, turn.at);
    const raw = context.sealContext(state);
    const later = turn.at + context.CONTEXT_HARD_MS + 1;
    if (context.openContext(raw, binding, later)) throw new Error("old context did not expire");
  });

  test("only the last ten turns are kept", () => {
    let state = null;
    for (let index = 0; index < 15; index += 1) {
      state = context.appendTurn(state, binding, { ...turn, question: `q${index}` }, turn.at + index);
    }
    if (state.turns.length !== 10) throw new Error(String(state.turns.length));
    if (state.turns[9].question !== "q14") throw new Error(state.turns[9].question);
  });

  test("an empty or garbage value is refused", () => {
    if (context.openContext("", binding)) throw new Error("empty value accepted");
    if (context.openContext("not-a-sealed-value", binding)) throw new Error("garbage accepted");
  });

  test("a follow-up keeps the intent and changes the period", () => {
    const first = plan.planFromRules("who owes me", TODAY);
    if (!first.ok) throw new Error(first.reason);
    const follow = plan.followUpPlan(first.plan, "and last month?", TODAY);
    if (!follow.ok) throw new Error(`${follow.reason} ${follow.detail ?? ""}`);
    if (follow.plan.intent !== "receivable") throw new Error(follow.plan.intent);
    if (follow.plan.range.kind !== "preset" || follow.plan.range.preset !== "last_month") {
      throw new Error(JSON.stringify(follow.plan.range));
    }
  });

  test("a follow-up without a period is refused", () => {
    const first = plan.planFromRules("who owes me", TODAY);
    if (!first.ok) throw new Error(first.reason);
    if (plan.followUpPlan(first.plan, "and what else?", TODAY).ok) {
      throw new Error("accepted a follow-up with no period");
    }
  });

  test("a greeting is not remembered for a follow-up", () => {
    const first = plan.planFromRules("hello", TODAY);
    if (!first.ok) throw new Error(first.reason);
    if (context.rememberable(first.plan)) throw new Error("greeting was rememberable");
  });

  console.log("\n— grounded answers and read-only guards");
  test("a claim to have changed the books is refused", () => {
    if (!guard.replyClaimsAction("I have matched this payment to the bill.")) {
      throw new Error("a match claim passed");
    }
    if (!guard.replyClaimsAction("I recorded it for you.")) throw new Error("a record claim passed");
    if (guard.replyClaimsAction("You received ₹500 this month.")) {
      throw new Error("a plain answer was refused");
    }
  });

  await testAsync("the account summary engine answers profit from the summary", async () => {
    const summary = {
      from: "2026-12-01",
      to: "2026-12-14",
      received: 1250000,
      paid: 400000,
      net: 850000,
      income: 1300000,
      expenses: 450000,
      profit: 850000,
      receivable: 250000,
      payable: 100000,
      customerAdvances: 0,
      supplierAdvances: 0,
      cashMinor: 200000,
      bankMinor: 600000,
      totalMinor: 800000,
      monthEntries: 7,
      verifiedEntries: 2,
      verifiedValue: 500000,
      declaredClaims: 1,
      unverifiedEntries: 4,
      topCustomer: null,
      topSupplier: null,
    };
    const profit = await answers.answerQuestion("What's my profit?", {
      businessId: "business-1",
      locale: "en",
      summary,
    });
    if (!/accrual/i.test(profit.text)) throw new Error(profit.text);
  });

  test("both modules expose the same party-name reader", () => {
    if (answers.extractPartyName !== plan.extractPartyName) {
      throw new Error("two party readers still exist");
    }
  });

  test("no AI module can reach a ledger writer", () => {
    const forbidden = [
      "createTransaction",
      "updateTransaction",
      "reverseTransaction",
      "allocatePayment",
      "reverseAllocation",
      "recordReconciledEvidence",
    ];
    for (const file of [
      "src/lib/ledger-ai/plan.ts",
      "src/lib/ledger-ai/plan-model.ts",
      "src/lib/ledger-ai/retrieve.ts",
      "src/lib/assistant/answers.ts",
    ]) {
      const source = fs.readFileSync(path.join(ROOT, file), "utf8");
      for (const name of forbidden) {
        if (source.includes(name)) throw new Error(`${file} refers to ${name}`);
      }
      if (/INSERT INTO|UPDATE\s+\w+\s+SET|DELETE FROM/i.test(source)) {
        throw new Error(`${file} contains a write statement`);
      }
    }
  });

  console.log("\n— read-only retrieval against an empty ledger");
  const searchPlan = plan.planFromRules("show me payments from the last 30 days", TODAY);
  if (!searchPlan.ok) throw new Error("search plan did not parse");

  await testAsync("search returns nothing on an empty ledger", async () => {
    const found = await retrieve.searchTransactions("business-1", searchPlan.plan, TODAY);
    if (found.rows.length !== 0) throw new Error(String(found.rows.length));
    if (found.truncated) throw new Error("truncated on an empty ledger");
  });

  await testAsync("unmatched lines return nothing on an empty ledger", async () => {
    const found = await retrieve.unmatchedStatementLines("business-1", searchPlan.plan, TODAY);
    if (found.rows.length !== 0) throw new Error(String(found.rows.length));
  });

  await testAsync("duplicate candidates return nothing on an empty ledger", async () => {
    const found = await retrieve.duplicateCandidates("business-1", TODAY);
    if (found.groups.length !== 0 || found.references.length !== 0) {
      throw new Error(JSON.stringify(found));
    }
  });

  await testAsync("reconciliation facts are zero on an empty ledger", async () => {
    const facts = await retrieve.reconciliationFacts("business-1");
    if (facts.unmatchedLines !== 0 || facts.authoritativeEntries !== 0) {
      throw new Error(JSON.stringify(facts));
    }
  });

  await testAsync("classification hints are empty on an empty ledger", async () => {
    const hints = await retrieve.classificationHints("business-1", null, TODAY);
    if (hints.length !== 0) throw new Error(JSON.stringify(hints));
  });

  test("a limit is clamped to 50", () => {
    if (retrieve.clampLimit(999) !== 50) throw new Error("limit was not clamped");
    if (retrieve.clampLimit(0) !== 1) throw new Error("a zero limit was not raised");
    if (retrieve.clampLimit(Number.NaN) !== 20) throw new Error("a bad limit was not replaced");
  });

  console.log("\n— Stage 1.1 amount units, counts and dates");
  test("1.5 lakh is one hundred and fifty thousand rupees", () => {
    const amount = plan.parsePlanAmount("₹1.5 lakh");
    if (!amount || amount.minor !== 15000000) throw new Error(JSON.stringify(amount));
  });

  test("2 crore is twenty million rupees", () => {
    const amount = plan.parsePlanAmount("payments of 2 crore");
    if (!amount || amount.minor !== 2000000000) throw new Error(JSON.stringify(amount));
  });

  test("50k is fifty thousand rupees", () => {
    const amount = plan.parsePlanAmount("received 50k");
    if (!amount || amount.minor !== 5000000) throw new Error(JSON.stringify(amount));
  });

  test("Rs 5 lakh is five hundred thousand rupees", () => {
    const amount = plan.parsePlanAmount("Rs 5 lakh");
    if (!amount || amount.minor !== 50000000) throw new Error(JSON.stringify(amount));
  });

  test("a row count is not money", () => {
    if (plan.parsePlanAmount("show only 5 payments")) throw new Error("read the count as money");
    const result = plan.planFromRules("show only 5 payments", TODAY);
    if (!result.ok) throw new Error(result.reason);
    if (result.plan.amount.relation !== "none") throw new Error(result.plan.amount.relation);
    if (result.plan.filters.limit !== 5) throw new Error(String(result.plan.filters.limit));
  });

  test("above is an at-least amount", () => {
    const amount = plan.parsePlanAmount("payments above 5000");
    if (!amount || amount.relation !== "at_least" || amount.minor !== 500000) {
      throw new Error(JSON.stringify(amount));
    }
  });

  test("below is an at-most amount", () => {
    const amount = plan.parsePlanAmount("payments below 2000");
    if (!amount || amount.relation !== "at_most" || amount.minor !== 200000) {
      throw new Error(JSON.stringify(amount));
    }
  });

  test("day and month names make a range", () => {
    const range = plan.parsePlanRange("1 November 2026 to 30 November 2026");
    if (!range || range.kind !== "custom") throw new Error("no custom range");
    if (range.from !== "2026-11-01" || range.to !== "2026-11-30") {
      throw new Error(`${range.from}..${range.to}`);
    }
  });

  test("a month-name date is not an amount", () => {
    if (plan.parsePlanAmount("1 November 2026 to 30 November 2026")) {
      throw new Error("read a date as money");
    }
  });

  console.log("\n— Stage 1.1 named retrieval and native search words");
  test("payments from Asha carries the name", () => {
    const result = plan.planFromRules("show me payments from Asha", TODAY);
    if (!result.ok) throw new Error(result.reason);
    if (result.plan.intent !== "search_transactions") throw new Error(result.plan.intent);
    if (result.plan.party.text !== "Asha") throw new Error(String(result.plan.party.text));
  });

  test("Asha payments carries the name", () => {
    const name = plan.extractPartyName("Asha payments");
    if (name !== "Asha") throw new Error(String(name));
  });

  test("a period phrase is not a person", () => {
    if (plan.extractPartyName("show payments from the last 30 days")) {
      throw new Error("read the period as a person");
    }
  });

  test("Ramesh ko kitna dena hai asks about Ramesh, not the total", () => {
    const result = plan.planFromRules("Ramesh ko kitna dena hai", TODAY);
    if (!result.ok) throw new Error(`${result.reason} ${result.detail ?? ""}`);
    if (result.plan.intent !== "party") throw new Error(result.plan.intent);
    if (result.plan.party.text !== "Ramesh") throw new Error(String(result.plan.party.text));
    if (result.plan.party.side !== "supplier") throw new Error(result.plan.party.side);
  });

  test("a native search word asks for a list", () => {
    const result = plan.planFromRules("பணப் பட்டியல் காட்டு", TODAY);
    if (!result.ok) throw new Error(result.reason);
    if (result.plan.intent !== "search_transactions") throw new Error(result.plan.intent);
  });

  console.log("\n— Stage 1.1 filters reach the query");
  test("every accepted filter is applied and stays inside the business", () => {
    const filtered = {
      ...VALID_PLAN,
      source: "rules",
      intent: "search_transactions",
      party: { text: "Asha", partyId: "party-1", side: "either" },
      amount: { minor: 500000, toMinor: null, relation: "at_least" },
      filters: {
        status: "any",
        verification: "unverified",
        source: "sms",
        type: "expense",
        accountId: "acct-1",
        categoryId: "cat-1",
        limit: 5,
      },
    };
    const query = retrieve.buildSearchQuery("business-1", filtered, TODAY);
    for (const clause of [
      "t.business_id = ?",
      "t.status <> 'reversed'",
      "t.type = ?",
      "t.party_id = ?",
      "t.amount_minor >= ?",
      "t.verification_authority <> 'authoritative'",
      "t.verification_source = 'bank_sms'",
      "t.account_id = ?",
      "t.category_id = ?",
    ]) {
      if (!query.sql.includes(clause)) throw new Error(`missing: ${clause}`);
    }
    if (query.params[0] !== "business-1") throw new Error(String(query.params[0]));
    for (const value of ["expense", "party-1", 500000, "acct-1", "cat-1"]) {
      if (!query.params.includes(value)) throw new Error(`missing param: ${value}`);
    }
  });

  test("a valid range older than 400 days is not truncated", () => {
    const old = {
      ...VALID_PLAN,
      range: { kind: "custom", from: "2024-01-01", to: "2024-01-31" },
    };
    const checked = plan.validateQueryPlan(old, TODAY);
    if (!checked.ok) throw new Error(`${checked.reason} ${checked.detail ?? ""}`);
    const query = retrieve.buildSearchQuery("business-1", checked.plan, TODAY);
    if (query.params[1] !== "2024-01-01" || query.params[2] !== "2024-01-31") {
      throw new Error(`retrieval window changed the dates: ${JSON.stringify(query.params.slice(1, 3))}`);
    }
  });

  test("all recorded entries is not cut to five years", () => {
    const all = {
      ...VALID_PLAN,
      range: { kind: "preset", preset: "all" },
    };
    const checked = plan.validateQueryPlan(all, TODAY);
    if (!checked.ok) throw new Error(`${checked.reason} ${checked.detail ?? ""}`);
    const query = retrieve.buildSearchQuery("business-1", checked.plan, TODAY);
    if (query.params[1] !== "1900-01-01") {
      throw new Error(`all range was cut to ${String(query.params[1])}`);
    }
  });

  test("a valid account and category id pass validation unchanged", () => {
    const value = JSON.parse(JSON.stringify(VALID_PLAN));
    value.filters.accountId = "acct-1";
    value.filters.categoryId = "cat_1";
    const checked = plan.validateQueryPlan(value, TODAY);
    if (!checked.ok) throw new Error(`${checked.reason} ${checked.detail ?? ""}`);
    if (checked.plan.filters.accountId !== "acct-1") throw new Error("account id changed");
    if (checked.plan.filters.categoryId !== "cat_1") throw new Error("category id changed");
  });

  rejects("a malformed account id is refused", (value) => {
    value.filters.accountId = "acct 1";
  });
  rejects("an oversized account id is refused", (value) => {
    value.filters.accountId = "a".repeat(81);
  });
  rejects("a malformed category id is refused", (value) => {
    value.filters.categoryId = "cat;1";
  });
  rejects("an oversized category id is refused", (value) => {
    value.filters.categoryId = "c".repeat(81);
  });
  rejects("a missing type filter is refused", (value) => {
    delete value.filters.type;
  });
  rejects("an unknown type filter is refused", (value) => {
    value.filters.type = "everything";
  });

  console.log("\n— Stage 1.2 context size and follow-up fidelity");
  test("ten turns fit one cookie", () => {
    let state = null;
    for (let index = 0; index < 10; index += 1) {
      const q = `show me payments from Asha for question number ${index} `.padEnd(200, "x");
      const built = plan.planFromRules("show me payments of 5000", TODAY);
      if (!built.ok) throw new Error(built.reason);
      state = context.appendTurn(
        state,
        binding,
        context.turnFromPlan(q, { ...built.plan, range: { kind: "preset", preset: "month" } }),
        turn.at + index,
      );
    }
    const raw = context.sealContext(state);
    const bytes = Buffer.byteLength(raw, "utf8");
    if (bytes > context.CONTEXT_MAX_BYTES) throw new Error(`${bytes} bytes`);
    const opened = context.openContext(raw, binding, turn.at + 10);
    if (!opened) throw new Error("the capped cookie did not open");
    if (opened.turns.length < 1) throw new Error("the newest turn was dropped");
  });

  test("a follow-up keeps the amount, the filters and the side", () => {
    const first = plan.planFromRules("unverified expense payments above 5000 from Suresh", TODAY);
    if (!first.ok) throw new Error(`${first.reason} ${first.detail ?? ""}`);
    const state = context.appendTurn(null, binding, context.turnFromPlan("q", first.plan), turn.at);
    const opened = context.openContext(context.sealContext(state), binding, turn.at);
    const previous = context.lastPlan(opened);
    if (!previous) throw new Error("no previous plan");
    const follow = plan.followUpPlan(previous, "and last month?", TODAY);
    if (!follow.ok) throw new Error(`${follow.reason} ${follow.detail ?? ""}`);
    if (follow.plan.amount.relation !== "at_least" || follow.plan.amount.minor !== 500000) {
      throw new Error(JSON.stringify(follow.plan.amount));
    }
    if (follow.plan.filters.verification !== "unverified") {
      throw new Error(follow.plan.filters.verification);
    }
    if (follow.plan.filters.type !== "expense") throw new Error(follow.plan.filters.type);
    if (follow.plan.party.text !== "Suresh") throw new Error(String(follow.plan.party.text));
  });

  test("an oversized stored account id is removed, not the whole turn", () => {
    const bad = {
      ...VALID_PLAN,
      range: { kind: "preset", preset: "month" },
      filters: {
        ...VALID_PLAN.filters,
        accountId: "A".repeat(5000),
        categoryId: "bad category id",
      },
    };
    const state = context.appendTurn(null, binding, context.turnFromPlan("q", bad), turn.at);
    const raw = context.sealContext(state);
    if (Buffer.byteLength(raw, "utf8") > context.CONTEXT_MAX_BYTES) {
      throw new Error("the cookie stayed oversized");
    }
    const opened = context.openContext(raw, binding, turn.at);
    if (!opened) throw new Error("the context did not open");
    if (opened.turns.length !== 1) throw new Error(`turns: ${opened.turns.length}`);
    if (opened.turns[0].plan?.filters.accountId !== null) {
      throw new Error("the oversized account id was kept");
    }
    if (opened.turns[0].plan?.filters.categoryId !== null) {
      throw new Error("the malformed category id was kept");
    }
  });

  test("a follow-up keeps a party id chosen from a clarification", () => {
    const first = plan.planFromRules("show me payments from Asha", TODAY);
    if (!first.ok) throw new Error(`${first.reason} ${first.detail ?? ""}`);
    const selected = { ...first.plan, party: { ...first.plan.party, partyId: "party-1" } };
    const state = context.appendTurn(null, binding, context.turnFromPlan("q", selected), turn.at);
    const opened = context.openContext(context.sealContext(state), binding, turn.at);
    const previous = context.lastPlan(opened);
    if (!previous) throw new Error("no previous plan");
    const follow = plan.followUpPlan(previous, "and last month?", TODAY);
    if (!follow.ok) throw new Error(`${follow.reason} ${follow.detail ?? ""}`);
    if (follow.plan.party.partyId !== "party-1") {
      throw new Error(String(follow.plan.party.partyId));
    }
  });

  test("a valid account and category id survive context storage", () => {
    const valid = {
      ...VALID_PLAN,
      range: { kind: "preset", preset: "month" },
      filters: { ...VALID_PLAN.filters, accountId: "acct-1", categoryId: "cat-1" },
    };
    const state = context.appendTurn(null, binding, context.turnFromPlan("q", valid), turn.at);
    const opened = context.openContext(context.sealContext(state), binding, turn.at);
    if (!opened) throw new Error("the context did not open");
    if (opened.turns[0].plan?.filters.accountId !== "acct-1") throw new Error("account id lost");
    if (opened.turns[0].plan?.filters.categoryId !== "cat-1") throw new Error("category id lost");
  });

  await testAsync("an unknown name never becomes an unfiltered list", async () => {
    const ledgerAnswer = require(path.join(ROOT, "src/lib/ledger-ai/answer.ts"));
    const answer = await ledgerAnswer.answerLedgerQuestion({
      question: "show me payments from Asha",
      businessId: "business-empty",
      timeZone: "Asia/Kolkata",
      locale: "en",
      today: TODAY,
      allowModel: false,
    });
    if (/entries? found|No posted entry matches/i.test(answer.reply.text)) {
      throw new Error(answer.reply.text);
    }
    if (!/couldn't find|not find/i.test(answer.reply.text)) {
      throw new Error(answer.reply.text);
    }
  });

  fs.rmSync(workDir, { recursive: true, force: true });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
