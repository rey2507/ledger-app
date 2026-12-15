#!/usr/bin/env node
/**
 * Ledger AI — Stage 1.3 multilingual golden tests.
 *
 *   node qa/ledger-ai-multilingual-tests.cjs
 *
 * Everything is offline. A temporary SQLite ledger holds two businesses, so
 * every language can be checked against real parsing, read-only retrieval,
 * clarification, follow-up context and tenant isolation. No live model is
 * called: `allowModel: false` keeps the deterministic path.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert");

const { ROOT } = require("./lib/ts-hook.cjs");

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-multilingual-"));
const dbPath = path.join(workDir, "ledger.db");
process.env.KHATA_DB_PATH = dbPath;
process.env.KHATA_DB = "sqlite";
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");

const { DatabaseSync } = require("node:sqlite");
const { SCHEMA_SQL } = require(path.join(ROOT, "src/lib/db/schema.ts"));

const TODAY = "2026-12-14";
const AT = "2026-12-10T09:00:00.000Z";
const A = "business-a";
const B = "business-b";

const LANGS = {
  bn: {
    name: "আশা",
    script: /[\u0980-\u09ff]/u,
    answerWord: "নগদ",
    digits: "০১২৩৪৫৬৭৮৯",
  },
  gu: {
    name: "આશા",
    script: /[\u0a80-\u0aff]/u,
    answerWord: "રોકડ",
    digits: "૦૧૨૩૪૫૬૭૮૯",
  },
  kn: {
    name: "ಆಶಾ",
    script: /[\u0c80-\u0cff]/u,
    answerWord: "ನಗದು",
    digits: "೦೧೨೩೪೫೬೭೮೯",
  },
  ml: {
    name: "ആശ",
    script: /[\u0d00-\u0d7f]/u,
    answerWord: "ക്യാഷ്",
    digits: "൦൧൨൩൪൫൬൭൮൯",
  },
  mr: {
    name: "आशा",
    script: /[\u0900-\u097f]/u,
    answerWord: "रोख",
    digits: "०१२३४५६७८९",
  },
  or: {
    name: "ଆଶା",
    script: /[\u0b00-\u0b7f]/u,
    answerWord: "ନଗଦ",
    digits: "୦୧୨୩୪୫୬୭୮୯",
  },
  pa: {
    name: "ਆਸ਼ਾ",
    script: /[\u0a00-\u0a7f]/u,
    answerWord: "ਨਕਦ",
    digits: "੦੧੨੩੪੫੬੭੮੯",
  },
  ta: {
    name: "ஆஷா",
    script: /[\u0b80-\u0bff]/u,
    answerWord: "ரொக்க",
    digits: "௦௧௨௩௪௫௬௭௮௯",
  },
  te: {
    name: "ఆశ",
    script: /[\u0c00-\u0c7f]/u,
    answerWord: "నగదు",
    digits: "౦౧౨౩౪౫౬౭౮౯",
  },
  ur: {
    name: "آشا",
    script: /[\u0600-\u06ff]/u,
    answerWord: "نقد",
    digits: "۰۱۲۳۴۵۶۷۸۹",
  },
};

const CODES = Object.keys(LANGS);

function nativeDigits(code, value) {
  const chars = LANGS[code].digits;
  return String(value).replace(/\d/g, (digit) => chars[Number(digit)]);
}

{
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA_SQL);
  db.exec("PRAGMA user_version = 19");

  const business = db.prepare(
    `INSERT INTO business (id, name, currency, locale, timezone, created_at, updated_at)
     VALUES (?, ?, 'INR', 'en', 'Asia/Kolkata', ?, ?)`,
  );
  business.run(A, "Asha Traders", AT, AT);
  business.run(B, "Other Books", AT, AT);

  const account = db.prepare(
    `INSERT INTO ledger_accounts (id, business_id, code, name, kind, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  account.run("la-a-recv", A, "AR", "Receivable", "receivable", AT);
  account.run("la-a-pay", A, "AP", "Payable", "payable", AT);
  account.run("la-b-recv", B, "AR", "Receivable", "receivable", AT);
  account.run("la-b-pay", B, "AP", "Payable", "payable", AT);

  const party = db.prepare(
    `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, is_archived, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
  );
  party.run("party-asha1", A, "la-a-recv", "customer", "Asha Traders", AT, AT);
  party.run("party-asha2", A, "la-a-recv", "customer", "Asha Stores", AT, AT);
  party.run("party-meera", A, "la-a-recv", "customer", "Meera Devi", AT, AT);
  party.run("party-secret", B, "la-b-pay", "supplier", "Secret Supplier", AT, AT);
  for (const code of CODES) {
    party.run(`native-${code}`, A, "la-a-recv", "customer", LANGS[code].name, AT, AT);
  }

  const tx = db.prepare(
    `INSERT INTO transactions
       (id, business_id, ref, type, occurred_at, business_date, amount_minor, description,
        party_id, status, verification_status, verification_source, verification_authority,
        created_at, updated_at)
     VALUES (?, ?, ?, 'money_in', ?, ?, ?, ?, ?, 'posted', 'unverified', 'manual_entry', 'none', ?, ?)`,
  );
  tx.run("tx-asha1", A, "KH-A1", AT, "2026-12-10", 325000, "Asha receipt", "party-asha1", AT, AT);
  tx.run("tx-asha2", A, "KH-A2", AT, "2026-12-11", 410000, "Asha stores receipt", "party-asha2", AT, AT);
  tx.run("tx-secret", B, "KH-B1", AT, "2026-12-10", 999900, "Other tenant receipt", "party-secret", AT, AT);
  CODES.forEach((code, index) => {
    tx.run(
      `tx-native-${code}`,
      A,
      `KH-N-${code}`,
      AT,
      "2026-12-11",
      100000 + index * 10000,
      "Native name receipt",
      `native-${code}`,
      AT,
      AT,
    );
  });
  db.close();
}

const plan = require(path.join(ROOT, "src/lib/ledger-ai/plan.ts"));
const lexicon = require(path.join(ROOT, "src/lib/ledger-ai/lexicon.ts"));
const context = require(path.join(ROOT, "src/lib/ledger-ai/context.ts"));
const answer = require(path.join(ROOT, "src/lib/ledger-ai/answer.ts"));
const retrieve = require(path.join(ROOT, "src/lib/ledger-ai/retrieve.ts"));
const resolve = require(path.join(ROOT, "src/lib/parties/resolve.ts"));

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

function extras(code) {
  return lexicon.NATIVE_EXTRAS[code];
}

function nativeLexicon(code) {
  return lexicon.NATIVE_LANGUAGES.find((entry) => entry.code === code);
}

const FACTS = {
  range: { from: "2026-12-01", to: "2026-12-14", kind: "month" },
  received: 1250000,
  paid: 400000,
  net: 850000,
  income: 1300000,
  expenses: 450000,
  profit: 850000,
  receivables: 250000,
  payables: 100000,
  customerAdvances: 0,
  supplierAdvances: 0,
  entries: 7,
  empty: false,
  topCustomers: [{ name: "Asha Traders", minor: 250000 }],
  topSuppliers: [],
  topExpenses: [{ name: "Stock", minor: 300000 }],
  pending: {
    bills: [{ party: "Asha Traders", minor: 250000, dueDate: "2026-12-05", overdueDays: 8 }],
    totalMinor: 250000,
    overdueCount: 1,
  },
  balances: { cashMinor: 200000, bankMinor: 600000, totalMinor: 800000 },
  previous: {
    range: { from: "2026-11-01", to: "2026-11-30", kind: "last_month" },
    received: 900000,
    paid: 500000,
    net: 400000,
    profit: 600000,
    entries: 5,
  },
};

async function run() {
  console.log("\n— 1. Language coverage");
  test("the golden set covers exactly the ten priority languages", () => {
    assert.deepEqual(lexicon.NATIVE_LANGUAGES.map((entry) => entry.code).sort(), [...CODES].sort());
  });

  for (const code of CODES) {
    const lang = LANGS[code];
    const words = nativeLexicon(code);
    const extra = extras(code);
    const marker = extra.partyMarkers.from[0];

    test(`${code} native intent and period still parse`, () => {
      const q = `${words.intents.spent[0]} ${words.periods.today[0]}`;
      const parsed = plan.planFromRules(q, TODAY);
      assert.equal(parsed.ok, true, JSON.stringify(parsed));
      assert.equal(parsed.plan.intent, "spent");
      assert.equal(parsed.plan.range.kind, "preset");
      assert.equal(parsed.plan.range.preset, "today");
    });

    test(`${code} native digits and amount units parse`, () => {
      const amount = plan.parsePlanAmount(`${nativeDigits(code, "2")} ${extra.amountUnits.lakh[0]}`);
      assert.ok(amount, "no amount");
      assert.equal(amount.minor, 20000000);
      assert.equal(amount.relation, "exact");
      const plain = plan.parsePlanAmount(nativeDigits(code, "5000"));
      assert.ok(plain);
      assert.equal(plain.minor, 500000);
    });

    test(`${code} native date digits and month name parse`, () => {
      const numeric = plan.parsePlanRange(
        `${nativeDigits(code, "05")}/${nativeDigits(code, "12")}/2026`,
      );
      assert.deepEqual(numeric, { kind: "custom", from: "2026-12-05", to: "2026-12-05" });
      const monthName = plan.parsePlanRange(`${nativeDigits(code, "5")} ${extra.months[11]} 2026`);
      assert.deepEqual(monthName, { kind: "custom", from: "2026-12-05", to: "2026-12-05" });
    });

    test(`${code} native-script party name extracts beside its marker`, () => {
      const question = `${lang.name} ${marker} ${words.intents.search[0]}`;
      const result = plan.planFromRules(question, TODAY);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.plan.intent, "search_transactions");
      assert.equal(result.plan.party.text, lang.name);
    });

    test(`${code} mixed-language question uses the same plan`, () => {
      const question = `${nativeDigits(code, "5000")} ${words.intents.spent[0]} this month`;
      const result = plan.planFromRules(question, TODAY);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.plan.intent, "spent");
      assert.equal(result.plan.range.kind, "preset");
      assert.equal(result.plan.range.preset, "month");
      assert.equal(result.plan.amount.minor, 500000);
    });

    test(`${code} fixed answer is written in the selected language`, () => {
      const reply = answer.rulesAnswer(FACTS, "received", code, code);
      assert.match(reply.text, lang.script);
      assert.ok(reply.text.includes(lang.answerWord), reply.text);
      assert.ok(!/cash in was/i.test(reply.text), reply.text);
    });

    await testAsync(`${code} clarification prompt is translated and keeps both choices`, async () => {
      const result = await answer.answerLedgerQuestion({
        question: "show me payments from Asha",
        businessId: A,
        timeZone: "Asia/Kolkata",
        locale: "en",
        language: code,
        today: TODAY,
        allowModel: false,
      });
      assert.ok(result.reply.clarify, JSON.stringify(result.reply));
      assert.equal(result.reply.clarify.options.length, 2);
      assert.match(result.reply.text, lang.script);
      assert.ok(result.reply.text.includes("Asha"));
      assert.equal(result.meta.language, code);
    });

    await testAsync(`${code} selected clarification choice retrieves only that person's row`, async () => {
      const result = await answer.answerLedgerQuestion({
        question: "show me payments from Asha",
        businessId: A,
        timeZone: "Asia/Kolkata",
        locale: "en",
        language: code,
        today: TODAY,
        allowModel: false,
        selectedPartyId: "party-asha1",
      });
      assert.equal(result.reply.clarify, undefined);
      assert.equal(result.plan.party.partyId, "party-asha1");
      assert.match(result.reply.text, lang.script);
      assert.ok(result.reply.text.includes("Asha Traders"), result.reply.text);
    });

    await testAsync(`${code} native retrieval resolves the native-script party in this business`, async () => {
      const question = `${lang.name} ${marker} ${words.intents.search[0]}`;
      const result = await answer.answerLedgerQuestion({
        question,
        businessId: A,
        timeZone: "Asia/Kolkata",
        locale: "en",
        language: code,
        today: TODAY,
        allowModel: false,
      });
      assert.equal(result.reply.clarify, undefined, JSON.stringify(result.reply));
      assert.equal(result.plan.intent, "search_transactions");
      assert.equal(result.plan.party.partyId, `native-${code}`);
      assert.match(result.reply.text, lang.script);
      assert.ok(result.reply.text.includes(lang.name), result.reply.text);
    });

    test(`${code} follow-up keeps the resolved party and changes only the period`, () => {
      const question = `${lang.name} ${marker} ${words.intents.search[0]}`;
      const first = plan.planFromRules(question, TODAY);
      assert.equal(first.ok, true);
      const resolved = {
        ...first.plan,
        party: { ...first.plan.party, partyId: `native-${code}` },
      };
      const binding = { sessionId: "s", userId: "u", businessId: A };
      const state = context.appendTurn(
        null,
        binding,
        context.turnFromPlan(question, resolved),
        Date.parse("2026-12-14T10:00:00Z"),
      );
      const opened = context.openContext(
        context.sealContext(state),
        binding,
        Date.parse("2026-12-14T10:01:00Z"),
      );
      const previous = context.lastPlan(opened);
      assert.ok(previous);
      const follow = plan.followUpPlan(previous, words.periods.last_month[0], TODAY);
      assert.equal(follow.ok, true, JSON.stringify(follow));
      assert.equal(follow.plan.intent, "search_transactions");
      assert.equal(follow.plan.party.partyId, `native-${code}`);
      assert.equal(follow.plan.party.text, lang.name);
      assert.deepEqual(follow.plan.range, { kind: "preset", preset: "last_month" });
    });

    await testAsync(`${code} unknown question returns a translated fallback, not English`, async () => {
      const result = await answer.answerLedgerQuestion({
        question: "zzzz not a ledger question",
        businessId: A,
        timeZone: "Asia/Kolkata",
        locale: "en",
        language: code,
        today: TODAY,
        allowModel: false,
      });
      assert.equal(result.meta.intent, "unknown");
      assert.match(result.reply.text, lang.script);
      assert.ok(!/I can help with money/i.test(result.reply.text), result.reply.text);
    });
  }

  console.log("\n— 2. Tenant isolation and read-only retrieval");
  await testAsync("another business's party is not resolved", async () => {
    const resolution = await resolve.resolvePartyById(A, "party-secret");
    assert.equal(resolution.status, "none");
    const result = await answer.answerLedgerQuestion({
      question: "show me payments from Secret Supplier",
      businessId: A,
      timeZone: "Asia/Kolkata",
      locale: "en",
      language: "ta",
      today: TODAY,
      allowModel: false,
    });
    assert.equal(result.reply.clarify, undefined);
    assert.equal(result.plan.party.partyId, null);
    assert.match(result.reply.text, /[\u0b80-\u0bff]/u);
    assert.ok(!/9,999/.test(result.reply.text), result.reply.text);
  });

  await testAsync("a tenant-scoped query cannot read another business's rows", async () => {
    const built = plan.planFromRules("show me payments from Secret Supplier", TODAY);
    assert.equal(built.ok, true);
    const foreign = {
      ...built.plan,
      party: { ...built.plan.party, partyId: "party-secret" },
    };
    const found = await retrieve.searchTransactions(A, foreign, TODAY);
    assert.equal(found.rows.length, 0);
    const own = await retrieve.searchTransactions(B, foreign, TODAY);
    assert.equal(own.rows.length, 1);
    assert.equal(own.rows[0].partyName, "Secret Supplier");
  });

  await testAsync("a selected party id from another tenant still cannot leak a row", async () => {
    const result = await answer.answerLedgerQuestion({
      question: "show me payments from Asha",
      businessId: A,
      timeZone: "Asia/Kolkata",
      locale: "en",
      language: "en",
      today: TODAY,
      allowModel: false,
      selectedPartyId: "party-secret",
    });
    assert.equal(result.plan.party.partyId, "party-secret");
    assert.equal(result.reply.clarify, undefined);
    assert.ok(!/Secret Supplier/.test(result.reply.text), result.reply.text);
    assert.ok(!/9,999/.test(result.reply.text), result.reply.text);
  });

  test("the retrieve module contains no writer call", () => {
    const source = fs.readFileSync(path.join(ROOT, "src/lib/ledger-ai/retrieve.ts"), "utf8");
    assert.ok(!/INSERT INTO|UPDATE\s+\w+\s+SET|DELETE FROM/i.test(source));
  });

  fs.rmSync(workDir, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
  console.log("Stage 1.3 multilingual golden set passed.");
}

run().catch((error) => {
  console.error(error);
  fs.rmSync(workDir, { recursive: true, force: true });
  process.exit(1);
});
