/**
 * A/B on one deployed build: identical bogus token, the only difference being
 * whether `endpoint` carries a scheme. If the scheme-less payload is rejected at
 * validation it answers with a single DB write and never touches the network,
 * so it must be materially faster than the one that performs a real profile
 * request to Truecaller (which answers 401).
 */
const BASE = process.env.BASE || "https://payment-ledger-app-ndyeiw-preview.freebuff.site";

async function attempt(endpoint, label) {
  const started = await fetch(`${BASE}/login/truecaller/start`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ next: "/", lang: "en" }),
  });
  const body = await started.json().catch(() => null);
  const binding = /khata_tc=([^;]+)/.exec((started.headers.getSetCookie?.() ?? []).join("; "))?.[1] || "";
  if (!body?.nonce) throw new Error(`start failed: ${started.status}`);

  const t0 = Date.now();
  const cb = await fetch(`${BASE}/login/truecaller/callback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      requestId: body.nonce,
      accessToken: `not-a-real-token-${label}-${Date.now()}`,
      endpoint,
    }),
  });
  const ms = Date.now() - t0;
  const poll = await fetch(`${BASE}/login/truecaller/status?nonce=${encodeURIComponent(body.nonce)}`, {
    headers: { cookie: `khata_tc=${binding}` },
  });
  const polled = await poll.json().catch(() => null);
  console.log(`${label.padEnd(18)} callback ${cb.status} in ${String(ms).padStart(4)} ms -> poll ${JSON.stringify(polled)}`);
  return ms;
}

await attempt("profile4-noneu.truecaller.com/v1/default", "scheme-less");
await attempt("https://profile4-noneu.truecaller.com/v1/default", "with-scheme");
await attempt("profile4-noneu.truecaller.com/v1/default", "scheme-less");
await attempt("https://profile4-noneu.truecaller.com/v1/default", "with-scheme");
