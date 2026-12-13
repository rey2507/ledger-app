#!/usr/bin/env node
/**
 * Cloudflare AI connectivity test.
 *
 * Two modes:
 *
 *   node qa/ai-connectivity.cjs           offline self-check, no network call
 *   node qa/ai-connectivity.cjs --live    one real inference through "ledger-app"
 *
 * The live mode is deliberately opt-in. It refuses to run without credentials,
 * prints no secret, and sends exactly one short sentence:
 *
 *   "Reply with exactly: LEDGER_AI_CONNECTED"
 *
 * It proves authentication, gateway routing, model availability and response
 * parsing in one call. Nothing is written to the ledger and no business data is
 * sent.
 */
require("./lib/ts-hook.cjs");
const config = require("../src/lib/ai/config.ts");
const client = require("../src/lib/ai/client.ts");
const service = require("../src/lib/ai/service.ts");

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail && !condition ? ` — ${detail}` : ""}`);
}
function section(name) {
  console.log(`\n— ${name}`);
}

const BASE_ENV = {
  CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  CLOUDFLARE_API_TOKEN: "test-token-not-a-real-secret",
  CLOUDFLARE_AI_GATEWAY_ID: "ledger-app",
};
const MODEL = config.DEFAULT_MODEL;

function okResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function offline() {
  section("configuration");
  const empty = config.resolveAiConfig({ env: {} });
  check("no credentials leaves AI unconfigured", empty.mode === "unconfigured");
  check(
    "the reason is a missing credential, not a crash",
    empty.reason === "missing_credentials",
    empty.reason,
  );
  check("the default gateway is ledger-app", empty.gatewayId === "ledger-app", empty.gatewayId);
  check("the default model is a @cf id", empty.model.startsWith("@cf/"), empty.model);

  const rest = config.resolveAiConfig({ env: BASE_ENV });
  check("account id plus token selects the REST path", rest.mode === "rest", rest.mode);
  check(
    "the configured gateway is kept",
    rest.mode === "rest" && rest.gatewayId === "ledger-app",
    rest.mode === "rest" ? rest.gatewayId : rest.mode,
  );

  const binding = config.resolveAiConfig({
    env: {},
    binding: { run: async () => ({ response: "x" }) },
  });
  check("an AI binding is preferred and needs no token", binding.mode === "binding", binding.mode);

  check(
    "a gateway id with a slash is refused",
    config.resolveAiConfig({ env: { ...BASE_ENV, CLOUDFLARE_AI_GATEWAY_ID: "../bad" } }).reason ===
      "invalid_gateway_id",
  );
  check(
    "a model id with a URL is refused",
    config.resolveAiConfig({ env: { ...BASE_ENV, KHATA_AI_MODEL: "http://evil/model" } }).reason ===
      "invalid_model",
  );
  check(
    "a short account id is refused",
    config.resolveAiConfig({ env: { ...BASE_ENV, CLOUDFLARE_ACCOUNT_ID: "abc" } }).reason ===
      "invalid_account_id",
  );
  check(
    "the timeout is clamped to a sane range",
    config.resolveAiConfig({ env: { ...BASE_ENV, KHATA_AI_TIMEOUT_MS: "999999" } }).timeoutMs ===
      config.MAX_TIMEOUT_MS,
  );

  section("REST request shape");
  let seen = null;
  const fakeFetch = async (url, init) => {
    seen = { url, init };
    return okResponse({ result: { response: "  LEDGER_AI_CONNECTED " } });
  };
  const restConfig = config.resolveAiConfig({ env: BASE_ENV });
  const outcome = await service.checkConnectivity({ config: restConfig, fetchImpl: fakeFetch });

  check("the call succeeds", outcome.ok === true, outcome.reason);
  check(
    "the request goes to the account-scoped AI run endpoint",
    seen?.url ===
      `https://api.cloudflare.com/client/v4/accounts/${BASE_ENV.CLOUDFLARE_ACCOUNT_ID}/ai/run/${MODEL}`,
    seen?.url,
  );
  check(
    "the gateway travels in the cf-aig-gateway-id header",
    seen?.init?.headers?.["cf-aig-gateway-id"] === "ledger-app",
  );
  check(
    "the token travels only in the Authorization header",
    seen?.init?.headers?.authorization === `Bearer ${BASE_ENV.CLOUDFLARE_API_TOKEN}`,
  );
  const body = JSON.parse(seen?.init?.body ?? "{}");
  check("the body names no model in the URL path twice", !("model" in body));
  check("the request is not streamed", body.stream === false);
  check(
    "the prompt is the harmless sentence",
    body.messages?.[1]?.content === "Reply with exactly: LEDGER_AI_CONNECTED",
    body.messages?.[1]?.content,
  );
  check("the reply is trimmed", outcome.text === "LEDGER_AI_CONNECTED", outcome.text);
  check("the result names the model", outcome.model === MODEL);
  check("the result names the gateway", outcome.gateway === "ledger-app");
  check(
    "the result carries no credential",
    !JSON.stringify(outcome).includes(BASE_ENV.CLOUDFLARE_API_TOKEN),
  );

  section("binding request shape");
  let bindingCall = null;
  const bindingConfig = config.resolveAiConfig({
    env: {},
    binding: { run: async () => ({}) },
  });
  const bindingOutcome = await service.checkConnectivity({
    config: bindingConfig,
    binding: {
      run: async (model, inputs, options) => {
        bindingCall = { model, inputs, options };
        return { response: "LEDGER_AI_CONNECTED" };
      },
    },
  });
  check("the binding path succeeds", bindingOutcome.ok === true, bindingOutcome.reason);
  check("the binding receives the model id", bindingCall?.model === MODEL);
  check("the binding receives the gateway id", bindingCall?.options?.gateway?.id === "ledger-app");
  check("the binding request is not cached", bindingCall?.options?.gateway?.skipCache === true);
  check("no Authorization header exists on the binding path", !bindingCall?.options?.headers);

  section("failure handling");
  const noFetch = async () => {
    throw new Error("fetch must not be called");
  };
  const unconfigured = await client.callAi(
    config.resolveAiConfig({ env: {} }),
    { messages: [{ role: "user", content: "ping" }] },
    { fetchImpl: noFetch },
  );
  check("an unconfigured service fails closed", unconfigured.reason === "not_configured");

  const emptyInput = await client.callAi(
    restConfig,
    { messages: [{ role: "user", content: "   " }] },
    { fetchImpl: noFetch },
  );
  check("an empty message is refused before the network", emptyInput.reason === "invalid_input");

  const longInput = await client.callAi(
    restConfig,
    { messages: [{ role: "user", content: "x".repeat(config.MAX_INPUT_CHARS + 1) }] },
    { fetchImpl: noFetch },
  );
  check("an oversized prompt is refused", longInput.reason === "invalid_input");

  const unauthorized = await client.callAi(
    restConfig,
    { messages: [{ role: "user", content: "ping" }] },
    { fetchImpl: async () => okResponse({ success: false }, 401) },
  );
  check("HTTP 401 becomes http_error", unauthorized.reason === "http_error", unauthorized.reason);
  check("the status is reported", unauthorized.status === 401, String(unauthorized.status));
  check("no provider body leaks into the detail", unauthorized.detail === "http_401");

  const diagnosed = await client.callAi(
    restConfig,
    { messages: [{ role: "user", content: "ping" }] },
    {
      includeProviderError: true,
      fetchImpl: async () =>
        okResponse(
          {
            success: false,
            errors: [{ code: 10000, message: `Authentication error ${BASE_ENV.CLOUDFLARE_API_TOKEN}` }],
          },
          401,
        ),
    },
  );
  check("an operator call keeps the provider code", diagnosed.detail?.includes("code=10000"), diagnosed.detail);
  check(
    "the provider message is redacted",
    !diagnosed.detail?.includes(BASE_ENV.CLOUDFLARE_API_TOKEN) &&
      diagnosed.detail?.includes("[redacted]"),
    diagnosed.detail,
  );

  const routed = await client.callAi(
    restConfig,
    { messages: [{ role: "user", content: "ping" }] },
    {
      fetchImpl: async () =>
        new Response(JSON.stringify({ result: { response: "LEDGER_AI_CONNECTED" } }), {
          status: 200,
          headers: { "content-type": "application/json", "cf-aig-request-id": "req-123" },
        }),
    },
  );
  check("a gateway request id is reported", routed.requestId === "req-123", routed.requestId);

  const broken = await client.callAi(
    restConfig,
    { messages: [{ role: "user", content: "ping" }] },
    { fetchImpl: async () => okResponse({ result: { unexpected: true } }) },
  );
  check("a reply without text becomes bad_response", broken.reason === "bad_response");

  const network = await client.callAi(
    restConfig,
    { messages: [{ role: "user", content: "ping" }] },
    {
      fetchImpl: async () => {
        throw new TypeError("network down");
      },
    },
  );
  check("a thrown fetch becomes network_error", network.reason === "network_error");
  check("the error message is reduced to a code", network.detail === "TypeError", network.detail);

  const shortConfig = { ...restConfig, timeoutMs: config.MIN_TIMEOUT_MS };
  const started = Date.now();
  const timedOut = await client.callAi(
    shortConfig,
    { messages: [{ role: "user", content: "ping" }] },
    {
      fetchImpl: (_url, init) =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    },
  );
  const elapsed = Date.now() - started;
  check("a slow provider becomes timeout", timedOut.reason === "timeout", timedOut.reason);
  check(
    "the timeout fires near the configured limit",
    elapsed >= config.MIN_TIMEOUT_MS - 50 && elapsed < 4_000,
    `${elapsed} ms`,
  );

  section("suggestion guards");
  const input = {
    narration: "UPI/DR/412345678901/SWIGGY LTD/Payment",
    categories: ["Office supplies", "Meals"],
    parties: ["Swiggy Ltd"],
    direction: "debit",
  };
  const kept = service.sanitiseSuggestion(
    { category: "meals", party: "Swiggy Ltd", note: "Food delivery" },
    input,
  );
  check("a real category is accepted", kept?.category === "Meals", kept?.category);
  check("a real party is accepted", kept?.party === "Swiggy Ltd", kept?.party);
  check("the note is kept", kept?.note === "Food delivery");

  const invented = service.sanitiseSuggestion(
    { category: "Advertising", party: "Zomato", note: "Looks like marketing" },
    input,
  );
  check("an invented category is dropped", invented?.category === null, String(invented?.category));
  check("an invented party is dropped", invented?.party === null, String(invented?.party));
  check("the note survives a dropped field", invented?.note === "Looks like marketing");

  const printed = service.sanitiseSuggestion(
    { category: null, party: "SWIGGY LTD", note: "" },
    input,
  );
  check(
    "a name printed in the narration is allowed",
    typeof printed?.party === "string" && printed.party.toLowerCase() === "swiggy ltd",
    String(printed?.party),
  );

  const emptyReply = service.sanitiseSuggestion({ category: null, party: null, note: "" }, input);
  check("a reply with no usable field is rejected", emptyReply === null);

  const noJson = service.sanitiseSuggestion(client.parseJsonReply("not json"), input);
  check("non-JSON output is rejected", noJson === null);

  const fenced = client.parseJsonReply('```json\n{"category":"Meals"}\n```');
  check("a fenced code block is parsed", fenced?.category === "Meals");

  const suggestion = await service.suggestForNarration(input, {
    config: restConfig,
    fetchImpl: async () =>
      okResponse({
        result: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  category: "Meals",
                  party: "Swiggy Ltd",
                  note: "Food delivery",
                  amount: 50000,
                }),
              },
            },
          ],
        },
      }),
  });
  check("a suggestion is returned", suggestion.ok === true, suggestion.reason);
  check(
    "an amount in the reply is ignored",
    suggestion.ok && !JSON.stringify(suggestion.suggestion).includes("50000"),
  );

  const unavailable = await service.suggestForNarration(input, {
    config: restConfig,
    fetchImpl: async () => okResponse({ success: false }, 503),
  });
  check(
    "a provider outage is a typed failure, not a throw",
    unavailable.ok === false && unavailable.reason === "unavailable",
    unavailable.reason,
  );

  section("environment");
  console.log(`  framework     Next.js in a Cloudflare Worker (@opennextjs/cloudflare)`);
  console.log(`  REST base     ${client.AI_API_BASE}`);
  console.log(`  default model ${MODEL}`);
  console.log(`  gateway       ledger-app`);
  const liveConfig = config.resolveAiConfig({
    env: {
      CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
      CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
      CLOUDFLARE_AI_GATEWAY_ID: process.env.CLOUDFLARE_AI_GATEWAY_ID,
      KHATA_AI_MODEL: process.env.KHATA_AI_MODEL,
    },
  });
  console.log(
    `  credentials   ${
      liveConfig.mode === "unconfigured"
        ? `not configured (${liveConfig.reason})`
        : `configured for the ${liveConfig.mode} path`
    }`,
  );
}

async function live() {
  section("live inference");
  const outcome = await service.checkConnectivity();
  const safe = { ...outcome, text: outcome.text };
  console.log(`  mode    ${safe.mode}`);
  console.log(`  model   ${safe.model}`);
  console.log(`  gateway ${safe.gateway}`);
  if (!safe.ok) {
    console.log(`  result  FAIL (${safe.reason}${safe.status ? ` ${safe.status}` : ""})`);
    return false;
  }
  console.log(`  reply   ${JSON.stringify(safe.text)}`);
  return safe.text === service.CONNECTIVITY_ANSWER;
}

(async () => {
  const wantLive = process.argv.includes("--live");
  if (wantLive) {
    const passed = await live();
    console.log(`\n${passed ? "Cloudflare AI is connected." : "Cloudflare AI check failed."}`);
    process.exit(passed ? 0 : 1);
  }

  await offline();
  const failed = results.filter((entry) => !entry.pass);
  console.log(
    `\n${failed.length === 0 ? `${results.length} offline checks passed.` : `${failed.length} of ${results.length} offline checks failed.`}`,
  );
  console.log("No network call was made. Run with --live to send one request.");
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((error) => {
  console.error("connectivity test crashed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
