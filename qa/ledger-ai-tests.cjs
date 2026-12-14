#!/usr/bin/env node
/**
 * Ledger AI tests.
 *
 *   node qa/ledger-ai-tests.cjs
 *
 * Everything here is offline. The model is a fake `fetch` that returns a fixed
 * reply, so a pass proves the request shape, the parsing and the guards — not
 * that Cloudflare answers. The live check remains `qa/ai-connectivity.cjs
 * --live`, which is opt-in and costs one request.
 */
require("./lib/ts-hook.cjs");
const assert = require("node:assert");
const config = require("../src/lib/ai/config.ts");
const client = require("../src/lib/ai/client.ts");
const periods = require("../src/lib/ledger-ai/period.ts");
const intents = require("../src/lib/ledger-ai/intent.ts");
const language = require("../src/lib/ledger-ai/language.ts");
const voice = require("../src/lib/ledger-ai/voice.ts");
const guard = require("../src/lib/ledger-ai/guard.ts");
const answer = require("../src/lib/ledger-ai/answer.ts");

let passed = 0;
let failed = 0;

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`PASS  ${name}`);
    })
    .catch((error) => {
      failed += 1;
      console.log(`FAIL  ${name}\n      ${error.message}`);
    });
}

const ENV = {
  CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  CLOUDFLARE_API_TOKEN: "test-token-not-a-real-secret",
  CLOUDFLARE_AI_GATEWAY_ID: "ledger-app",
};

function response(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const FACTS = {
  range: { from: "2026-12-01", to: "2026-12-13", kind: "month" },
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

function replyBody(text) {
  return { result: { response: text } };
}

async function run() {
  console.log("— configuration");
  await test("no credentials leaves Ledger AI unconfigured", () => {
    const resolved = config.resolveAiConfig({ env: {} });
    assert.equal(resolved.mode, "unconfigured");
    assert.equal(resolved.reason, "missing_credentials");
  });

  await test("the REST path needs a valid account id and token", () => {
    const resolved = config.resolveAiConfig({ env: ENV });
    assert.equal(resolved.mode, "rest");
    assert.equal(resolved.gatewayId, "ledger-app");
    assert.ok(resolved.model.startsWith("@cf/"));
  });

  await test("a URL in the model id is refused", () => {
    const resolved = config.resolveAiConfig({
      env: { ...ENV, KHATA_AI_MODEL: "http://evil/model" },
    });
    assert.equal(resolved.mode, "unconfigured");
    assert.equal(resolved.reason, "invalid_model");
  });

  await test("the timeout is clamped", () => {
    const resolved = config.resolveAiConfig({ env: { ...ENV, KHATA_AI_TIMEOUT_MS: "1" } });
    assert.equal(resolved.timeoutMs, config.MIN_TIMEOUT_MS);
  });

  console.log("\n— question reading");
  await test("a received question reads as received for this month", () => {
    const parsed = intents.parseLedgerQuestion("How much did I receive this month?");
    assert.equal(parsed.intent, "received");
    assert.equal(parsed.period, "month");
  });

  await test("a romanised Hindi question reads as received for last week", () => {
    const parsed = intents.parseLedgerQuestion("pichle hafte kitna paisa aaya");
    assert.equal(parsed.intent, "received");
    assert.equal(parsed.period, "last_week");
  });

  await test("an expense question reads as spent", () => {
    assert.equal(intents.parseLedgerQuestion("How much did I spend last week?").intent, "spent");
  });

  await test("a biggest-expense question reads as ranking", () => {
    assert.equal(
      intents.parseLedgerQuestion("what are my biggest expenses this month").intent,
      "biggest_expenses",
    );
  });

  await test("a comparison question reads as compare", () => {
    assert.equal(
      intents.parseLedgerQuestion("compare this month with last month").intent,
      "compare",
    );
  });

  await test("a write request is marked as record, not answered", () => {
    assert.equal(intents.parseLedgerQuestion("record 500 paid to Asha").intent, "record");
    assert.equal(intents.isWriteRequest("record 500 paid to Asha"), true);
    assert.equal(intents.isWriteRequest("who owes me"), false);
  });

  console.log("\n— periods");
  await test("this month starts on the first day and ends today", () => {
    const range = periods.rangeFor("month", "2026-12-13");
    assert.deepEqual(range, { from: "2026-12-01", to: "2026-12-13", kind: "month" });
  });

  await test("last month is the whole previous calendar month", () => {
    const range = periods.rangeFor("last_month", "2026-12-13");
    assert.deepEqual(range, { from: "2026-11-01", to: "2026-11-30", kind: "last_month" });
  });

  await test("the previous month of this month is last month", () => {
    const previous = periods.previousRange(periods.rangeFor("month", "2026-01-10"));
    assert.deepEqual(previous, { from: "2025-12-01", to: "2025-12-31", kind: "last_month" });
  });

  await test("a 7-day range compares with the 7 days before it", () => {
    const range = periods.rangeFor("week", "2026-12-13");
    assert.deepEqual(range, { from: "2026-12-07", to: "2026-12-13", kind: "week" });
    const previous = periods.previousRange(range);
    assert.deepEqual(previous, { from: "2026-11-30", to: "2026-12-06", kind: "last_week" });
  });

  console.log("\n— language detection");
  await test("Devanagari is read as Hindi", () => {
    const result = language.detectQuestionLanguage("इस महीने कितना पैसा आया");
    assert.equal(result.code, "hi");
    assert.equal(result.uncertain, false);
  });

  await test("romanised Hindi is noticed without Devanagari", () => {
    const result = language.detectQuestionLanguage("kitna paisa aaya is mahine");
    assert.equal(result.code, "hi-Latn");
    assert.equal(result.tag, "hi-IN");
  });

  await test("Hindi mixed with English keeps the Hindi hint", () => {
    const result = language.detectQuestionLanguage("customer se kitna paisa mila this month");
    assert.equal(result.code, "hi-Latn");
  });

  await test("Tamil text keeps its own tag", () => {
    const result = language.detectQuestionLanguage("இந்த மாதம் எவ்வளவு பணம் வந்தது");
    assert.equal(result.code, "ta");
    assert.equal(result.tag, "ta-IN");
  });

  await test("one unclear word is reported as uncertain", () => {
    assert.equal(language.detectQuestionLanguage("hmm").uncertain, true);
  });

  console.log("\n— voice language and playback");
  await test("the selector offers exactly the ten requested languages", () => {
    const codes = voice.VOICE_LANGUAGES.map((entry) => entry.code);
    assert.deepEqual(codes, ["hi", "bn", "ta", "te", "mr", "gu", "kn", "ml", "pa", "en"]);
  });

  await test("a saved language is restored", () => {
    assert.equal(voice.preferredVoiceLanguage("ta", "en").code, "ta");
  });

  await test("an unknown saved value falls back to the interface language", () => {
    assert.equal(voice.preferredVoiceLanguage("xx", "mr").code, "mr");
    assert.equal(voice.preferredVoiceLanguage(null, "fr").code, "en");
  });

  await test("Hinglish points at Hindi", () => {
    assert.equal(voice.voiceLanguage("hi-Latn").code, "hi");
  });

  await test("an exact regional voice wins", () => {
    const voices = [{ lang: "en-US" }, { lang: "hi-IN" }, { lang: "hi" }];
    assert.equal(voice.matchingVoice(voices, "hi-IN").lang, "hi-IN");
  });

  await test("a regional voice can read the same language", () => {
    const voices = [{ lang: "ta_LK" }, { lang: "en-IN" }];
    assert.equal(voice.matchingVoice(voices, "ta-IN").lang, "ta_LK");
  });

  await test("Hindi never falls back to an English voice", () => {
    const voices = [{ lang: "en-IN" }, { lang: "en-US" }];
    assert.equal(voice.matchingVoice(voices, "hi-IN"), null);
  });

  await test("no installed voice is reported as none", () => {
    assert.equal(voice.matchingVoice([], "hi-IN"), null);
  });

  console.log("\n— number grounding");
  await test("an allowed figure passes", () => {
    assert.equal(
      guard.replyIsGrounded("You received ₹12,500 this month.", answer.groundingFor(FACTS)),
      true,
    );
  });

  await test("a figure the ledger did not compute is refused", () => {
    assert.equal(
      guard.replyIsGrounded("You received ₹99,999 this month.", answer.groundingFor(FACTS)),
      false,
    );
  });

  await test("an invented count is refused", () => {
    assert.equal(guard.replyIsGrounded("You have 42 unpaid bills.", answer.groundingFor(FACTS)), false);
  });

  await test("a supplied count passes", () => {
    assert.equal(guard.replyIsGrounded("You have 1 unpaid bill.", answer.groundingFor(FACTS)), true);
  });

  await test("a reply with markup is refused", () => {
    assert.equal(guard.replyShapeOk("<script>alert(1)</script>"), false);
  });

  console.log("\n— deterministic answers");
  await test("an empty ledger says there are no entries", () => {
    const reply = answer.rulesAnswer({ ...FACTS, empty: true }, "received", "en", "en");
    assert.match(reply.text, /no posted entries/i);
  });

  await test("a received answer uses the computed figure", () => {
    const reply = answer.rulesAnswer(FACTS, "received", "en", "en");
    assert.match(reply.text, /12,500/);
    assert.match(reply.text, /4,000/);
  });

  await test("a reversal month shows the sign, not an invented receipt", () => {
    const reply = answer.rulesAnswer(
      { ...FACTS, received: -4825000, net: -4825000, paid: 0 },
      "received",
      "en",
      "en",
    );
    assert.match(reply.text, /−₹48,250/);
    assert.match(reply.text, /reversal is included/i);
    assert.doesNotMatch(reply.text, /you received ₹48,250/i);
  });

  await test("negative receipts skip the model", async () => {
    let called = false;
    const result = await answer.answerLedgerQuestion(
      {
        question: "How much did I receive this month?",
        businessId: "business-1",
        timeZone: "Asia/Kolkata",
        locale: "en",
        today: "2026-12-13",
      },
      {
        config: config.resolveAiConfig({ env: ENV }),
        fetchImpl: async () => {
          called = true;
          return response(replyBody("x"));
        },
        factsOverride: async () => ({ ...FACTS, received: -4825000, net: -4825000 }),
      },
    );
    assert.equal(called, false);
    assert.equal(result.meta.reason, "deterministic");
  });

  await test("a Hindi answer is written in Hindi", () => {
    const reply = answer.rulesAnswer(FACTS, "received", "hi", "hi");
    assert.match(reply.text, /नकद आय/);
  });

  await test("pending bills are counted, not guessed", () => {
    const reply = answer.rulesAnswer(FACTS, "pending", "en", "en");
    assert.match(reply.text, /1 bills are pending/);
    assert.match(reply.text, /2,500/);
  });

  console.log("\n— model path (mocked)");
  const rest = config.resolveAiConfig({ env: ENV });

  await test("a grounded model reply is used", async () => {
    const result = await answer.explainFacts(
      { question: "How much did I receive?", facts: FACTS, locale: "en", language: "en" },
      {
        config: rest,
        fetchImpl: async () => response(replyBody("You received ₹12,500 this month.")),
      },
    );
    assert.equal(result.ok, true);
    assert.match(result.text, /12,500/);
  });

  await test("the token is sent only in the Authorization header", async () => {
    let seen = null;
    await answer.explainFacts(
      { question: "How much did I receive?", facts: FACTS, locale: "en", language: "en" },
      {
        config: rest,
        fetchImpl: async (url, init) => {
          seen = { url, init };
          return response(replyBody("You received ₹12,500."));
        },
      },
    );
    assert.equal(seen.init.headers.authorization, `Bearer ${ENV.CLOUDFLARE_API_TOKEN}`);
    assert.equal(seen.init.headers["cf-aig-gateway-id"], "ledger-app");
    assert.ok(!seen.url.includes(ENV.CLOUDFLARE_API_TOKEN));
    assert.ok(!String(seen.init.body).includes(ENV.CLOUDFLARE_API_TOKEN));
  });

  await test("a model reply with a new figure is rejected", async () => {
    const result = await answer.explainFacts(
      { question: "How much did I receive?", facts: FACTS, locale: "en", language: "en" },
      { config: rest, fetchImpl: async () => response(replyBody("You received ₹77,777.")) },
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "ungrounded");
  });

  await test("an HTTP rate limit becomes a typed failure", async () => {
    const result = await answer.explainFacts(
      { question: "How much did I receive?", facts: FACTS, locale: "en", language: "en" },
      { config: rest, fetchImpl: async () => response({ errors: [{ code: 971 }] }, 429) },
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "http_error");
  });

  await test("a timeout becomes a typed failure", async () => {
    const short = { ...rest, timeoutMs: 20 };
    const result = await answer.explainFacts(
      { question: "How much did I receive?", facts: FACTS, locale: "en", language: "en" },
      {
        config: short,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => {
              const error = new Error("aborted");
              error.name = "AbortError";
              reject(error);
            });
          }),
      },
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "timeout");
  });

  await test("a network failure becomes a typed failure", async () => {
    const result = await answer.explainFacts(
      { question: "How much did I receive?", facts: FACTS, locale: "en", language: "en" },
      {
        config: rest,
        fetchImpl: async () => {
          throw new Error("connect ECONNREFUSED");
        },
      },
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "network_error");
  });

  await test("no credentials skips the call and says why", async () => {
    const result = await answer.explainFacts(
      { question: "How much did I receive?", facts: FACTS, locale: "en", language: "en" },
      {
        config: config.resolveAiConfig({ env: {} }),
        fetchImpl: async () => {
          throw new Error("must not be called");
        },
      },
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "missing_credentials");
  });

  console.log("\n— end-to-end service with supplied facts");
  await test("the service falls back to rules when the model is unreachable", async () => {
    const result = await answer.answerLedgerQuestion(
      {
        question: "How much did I receive this month?",
        businessId: "business-1",
        timeZone: "Asia/Kolkata",
        locale: "en",
        today: "2026-12-13",
      },
      {
        config: rest,
        fetchImpl: async () => {
          throw new Error("offline");
        },
        factsOverride: async () => FACTS,
      },
    );
    assert.equal(result.meta.source, "rules");
    assert.equal(result.meta.reason, "network_error");
    assert.match(result.reply.text, /12,500/);
  });

  await test("the service uses a grounded model answer", async () => {
    const result = await answer.answerLedgerQuestion(
      {
        question: "How much did I receive this month?",
        businessId: "business-1",
        timeZone: "Asia/Kolkata",
        locale: "en",
        today: "2026-12-13",
      },
      {
        config: rest,
        fetchImpl: async () => response(replyBody("You received ₹12,500 this month.")),
        factsOverride: async () => FACTS,
      },
    );
    assert.equal(result.meta.source, "model");
    assert.match(result.reply.text, /12,500/);
  });

  await test("a budget stop never calls the model", async () => {
    let called = false;
    const result = await answer.answerLedgerQuestion(
      {
        question: "How much did I receive this month?",
        businessId: "business-1",
        timeZone: "Asia/Kolkata",
        locale: "en",
        today: "2026-12-13",
        allowModel: false,
      },
      {
        config: rest,
        fetchImpl: async () => {
          called = true;
          return response(replyBody("x"));
        },
        factsOverride: async () => FACTS,
      },
    );
    assert.equal(called, false);
    assert.equal(result.meta.reason, "budget");
  });

  await test("a write request returns a review link and no model call", async () => {
    let called = false;
    const result = await answer.answerLedgerQuestion(
      {
        question: "record 500 paid to Asha",
        businessId: "business-1",
        timeZone: "Asia/Kolkata",
        locale: "en",
        today: "2026-12-13",
      },
      {
        config: rest,
        fetchImpl: async () => {
          called = true;
          return response(replyBody("done"));
        },
      },
    );
    assert.equal(called, false);
    assert.equal(result.meta.intent, "record");
    assert.match(result.reply.action.href, /^\/intake\?text=/);
  });

  await test("an empty ledger is never sent to the model", async () => {
    let called = false;
    const result = await answer.answerLedgerQuestion(
      {
        question: "How much did I receive this month?",
        businessId: "business-1",
        timeZone: "Asia/Kolkata",
        locale: "en",
        today: "2026-12-13",
      },
      {
        config: rest,
        fetchImpl: async () => {
          called = true;
          return response(replyBody("x"));
        },
        factsOverride: async () => ({ ...FACTS, empty: true, entries: 0 }),
      },
    );
    assert.equal(called, false);
    assert.equal(result.meta.reason, "deterministic");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
