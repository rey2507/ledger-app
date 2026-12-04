/**
 * Post-deploy verification against the live preview.
 *
 * The definitive check: a documented Truecaller approval payload (scheme-less
 * `endpoint`) must now spend real time in the profile exchange. Before the fix
 * the same payload answered in ~250 ms because it was rejected at validation.
 */
const BASE = process.env.BASE || "https://payment-ledger-app-ndyeiw-preview.freebuff.site";

const results = [];
function check(name, ok, detail = "") {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function begin() {
  const response = await fetch(`${BASE}/login/truecaller/start`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ next: "/reports", lang: "en" }),
  });
  const body = await response.json().catch(() => null);
  const binding = /khata_tc=([^;]+)/.exec((response.headers.getSetCookie?.() ?? []).join("; "))?.[1] || "";
  return { status: response.status, body, binding };
}

async function callback(payload) {
  const t0 = Date.now();
  const response = await fetch(`${BASE}/login/truecaller/callback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, ms: Date.now() - t0, body: await response.json().catch(() => null) };
}

async function poll(nonce, binding) {
  const response = await fetch(`${BASE}/login/truecaller/status?nonce=${encodeURIComponent(nonce)}`, {
    headers: binding ? { cookie: `khata_tc=${binding}` } : {},
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

// ── 1. Documented approval payload reaches the exchange ──────────────────
const documented = await begin();
const shaped = await callback({
  requestId: documented.body?.nonce,
  accessToken: `not-a-real-token-${Date.now()}`,
  endpoint: "profile4-noneu.truecaller.com/v1/default",
});
check("callback answers 2xx", shaped.status === 200, String(shaped.status));
check("callback answers inside the 3-second budget", shaped.ms < 3000, `${shaped.ms} ms`);
check("documented scheme-less payload performs the profile exchange", shaped.ms > 700, `${shaped.ms} ms (a validation short-circuit is ~250 ms)`);
const documentedPoll = await poll(documented.body?.nonce, documented.binding);
check("a token Truecaller never issued never becomes verified", documentedPoll.body?.status === "failed", JSON.stringify(documentedPoll.body));

// ── 2. Handshake then dismissal ─────────────────────────────────────────
const lifecycle = await begin();
const invoked = await callback({ requestId: lifecycle.body?.nonce, status: "flow_invoked" });
check("flow_invoked is acknowledged 2xx", invoked.status === 200, String(invoked.status));
check("a started request polls as pending before any callback",
  (await poll(lifecycle.body?.nonce, lifecycle.binding)).body?.status === "pending");
const dismissed = await callback({ requestId: lifecycle.body?.nonce, status: "user_rejected" });
check("user_rejected is acknowledged 2xx", dismissed.status === 200, String(dismissed.status));
const dismissedPoll = await poll(lifecycle.body?.nonce, lifecycle.binding);
check("a dismissal is reported as rejected, not as a failure", dismissedPoll.body?.status === "rejected", JSON.stringify(dismissedPoll.body));

// ── 3. Binding and unknown-request handling ─────────────────────────────
const bound = await begin();
const foreign = await poll(bound.body?.nonce, "");
check("another client cannot read the request", foreign.status === 403, String(foreign.status));
const unknownPoll = await poll("aaaaaaaaaaaaaaaaaaaaaaaa", "");
check("an unknown request is refused", unknownPoll.status === 403, String(unknownPoll.status));
const unknownCallback = await callback({ requestId: "bbbbbbbbbbbbbbbbbbbbbbbb", status: "flow_invoked" });
check("an unknown requestId is accepted without leaking existence",
  unknownCallback.status === 200 && unknownCallback.ms < 3000, `${unknownCallback.status} in ${unknownCallback.ms} ms`);

// ── 4. Form-encoded callbacks are still accepted ────────────────────────
const form = await begin();
const formResponse = await fetch(`${BASE}/login/truecaller/callback`, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ requestId: form.body?.nonce ?? "", status: "user_rejected" }).toString(),
});
check("a form-encoded callback is answered 2xx", formResponse.status === 200, String(formResponse.status));
check("a form-encoded dismissal is recorded",
  (await poll(form.body?.nonce, form.binding)).body?.status === "rejected");

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} live checks passed`);
if (failed) process.exitCode = 1;
