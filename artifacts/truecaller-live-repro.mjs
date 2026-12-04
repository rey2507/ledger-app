/**
 * Reproduces a real Truecaller approval against a deployed origin.
 *
 * The payload below is copied verbatim in shape from Truecaller's own docs
 * (fetch-user-profile / testing-your-verification-flow): `endpoint` arrives
 * WITHOUT a scheme. The access token is deliberately bogus, so a correct
 * integration must reach Truecaller's profile API and be refused there (401),
 * not short-circuit before the exchange.
 */
const BASE = process.env.BASE || "https://payment-ledger-app-ndyeiw-preview.freebuff.site";
const DOCUMENTED_ENDPOINT = "profile4-noneu.truecaller.com/v1/default";

const started = await fetch(`${BASE}/login/truecaller/start`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: BASE },
  body: JSON.stringify({ next: "/", lang: "en" }),
});
const startBody = await started.json().catch(() => null);
const cookies = started.headers.getSetCookie?.() ?? [];
const binding = /khata_tc=([^;]+)/.exec(cookies.join("; "))?.[1] || "";
console.log("start:", started.status, "nonce:", startBody?.nonce?.length, "chars, binding cookie:", Boolean(binding));
if (!startBody?.nonce) process.exit(1);

const t0 = Date.now();
const cb = await fetch(`${BASE}/login/truecaller/callback`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    requestId: startBody.nonce,
    accessToken: `not-a-real-token-${Date.now()}`,
    endpoint: DOCUMENTED_ENDPOINT,
  }),
});
const callbackMs = Date.now() - t0;
console.log("callback:", cb.status, `in ${callbackMs} ms`, JSON.stringify(await cb.json().catch(() => null)));

const poll = await fetch(`${BASE}/login/truecaller/status?nonce=${encodeURIComponent(startBody.nonce)}`, {
  headers: { cookie: `khata_tc=${binding}` },
});
console.log("poll:", poll.status, JSON.stringify(await poll.json().catch(() => null)));

// A scheme-less endpoint only short-circuits at validation if the parser rejects
// it; measure the same request with a scheme for comparison.
const direct = await fetch(`https://${DOCUMENTED_ENDPOINT}`, {
  headers: { authorization: `Bearer not-a-real-token`, "cache-control": "no-cache" },
});
console.log("direct profile fetch reachability:", direct.status);
