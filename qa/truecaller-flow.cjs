#!/usr/bin/env node
/**
 * Truecaller mobile-web flow — route-level regression harness.
 *
 * What this proves: Khata's side of the protocol. The deep link it builds, the
 * callback state machine, browser binding, replay refusal, SSRF refusal, expiry,
 * single-use claim, session issuance and duplicate-account prevention.
 *
 * What this does NOT prove: that Truecaller's production service accepts the app.
 * That needs a partner key and a real Android device; there is no key here, so
 * the "verified" precondition is seeded directly in the database instead of
 * being produced by a Truecaller exchange. Nothing in this file pretends a
 * network verification happened.
 */
const { DatabaseSync } = require("node:sqlite");
const { createHash, randomBytes } = require("node:crypto");

const BASE = process.env.KHATA_BASE_URL || "http://localhost:3000";
const DB_PATH = process.env.KHATA_DB_PATH || "data/ledger.db";

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function begin(next = "/", lang = "hi") {
  // Each simulated client gets its own address, as separate phones would.
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const response = await fetch(`${BASE}/login/truecaller/start`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": ip },
    body: JSON.stringify({ next, lang }),
  });
  const body = await response.json().catch(() => null);
  const setCookie = response.headers.get("set-cookie") || "";
  const binding = /khata_tc=([^;]+)/.exec(setCookie)?.[1] || "";
  return { response, body, setCookie, binding };
}

async function callback(payload) {
  const response = await fetch(`${BASE}/login/truecaller/callback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function poll(nonce, binding) {
  const cookie = binding ? `khata_tc=${binding}` : "";
  const response = await fetch(
    `${BASE}/login/truecaller/status?nonce=${encodeURIComponent(nonce)}`,
    { headers: cookie ? { cookie } : {} },
  );
  const setCookie = response.headers.get("set-cookie") || "";
  return { status: response.status, body: await response.json().catch(() => null), setCookie };
}

function db() {
  return new DatabaseSync(DB_PATH, { timeout: 5000 });
}

function row(nonce) {
  if (typeof nonce !== "string" || !nonce) return null;
  const database = db();
  try {
    return database
      .prepare("SELECT nonce, status, phone_e164, next_path, flow_invoked_at, failure_reason, access_token_hash FROM truecaller_requests WHERE nonce = ?")
      .get(nonce);
  } finally {
    database.close();
  }
}

/**
 * Seeds the state a real ambiguous profile would leave behind: the request in
 * `exchanging`, plus one salted digest and one mask per verified number — the
 * exact shape `sealCandidates` writes. It exists because the exchange itself
 * cannot be faked against truecaller.com from a test.
 */
function seedAmbiguous(nonce, binding, numbers) {
  const database = db();
  try {
    const salt = randomBytes(16).toString("hex");
    const candidates = numbers.map((phoneE164) => ({
      h: sha256(`${salt}:${phoneE164}`),
      mask: `+91 ••••• ${phoneE164.slice(-5)}`,
    }));
    database
      .prepare(
        `UPDATE truecaller_requests SET status = 'exchanging', access_token_hash = ?, browser_hash = ?
         WHERE nonce = ?`,
      )
      .run(sha256(`seed-${randomBytes(16).toString("hex")}`), sha256(binding), nonce);
    database
      .prepare(
        `UPDATE truecaller_request_state SET candidate_salt = ?, candidate_hashes = ? WHERE nonce = ?`,
      )
      .run(salt, JSON.stringify(candidates), nonce);
    return candidates;
  } finally {
    database.close();
  }
}

function stateRow(nonce) {
  const database = db();
  try {
    return database
      .prepare("SELECT request_ref, candidate_salt, candidate_hashes FROM truecaller_request_state WHERE nonce = ?")
      .get(nonce);
  } finally {
    database.close();
  }
}

async function choose(nonce, binding, index, phone, { origin = BASE, ip } = {}) {
  const headers = { "content-type": "application/json", origin };
  if (binding) headers.cookie = `khata_tc=${binding}`;
  if (ip) headers["x-forwarded-for"] = ip;
  const response = await fetch(`${BASE}/login/truecaller/choose`, {
    method: "POST",
    headers,
    body: JSON.stringify({ nonce, index, phone }),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

function seedVerified(nonce, binding, phoneE164, nextPath = "/") {
  if (typeof nonce !== "string" || !nonce) throw new Error("seedVerified needs a real nonce");
  const database = db();
  try {
    const now = new Date();
    database
      .prepare(
        `INSERT INTO truecaller_requests
           (nonce, browser_hash, next_path, status, phone_e164, created_at, expires_at, completed_at)
         VALUES (?, ?, ?, 'verified', ?, ?, ?, ?)
         ON CONFLICT (nonce) DO UPDATE SET
           status = 'verified',
           phone_e164 = excluded.phone_e164,
           browser_hash = excluded.browser_hash,
           next_path = excluded.next_path,
           completed_at = excluded.completed_at`,
      )
      .run(
        nonce,
        sha256(binding),
        nextPath,
        phoneE164,
        now.toISOString(),
        new Date(now.getTime() + 600000).toISOString(),
        now.toISOString(),
      );
  } finally {
    database.close();
  }
}

function seedExpired(nonce, binding) {
  const database = db();
  try {
    const past = new Date(Date.now() - 60_000).toISOString();
    database
      .prepare(
        `INSERT INTO truecaller_requests
           (nonce, browser_hash, next_path, status, created_at, expires_at)
         VALUES (?, ?, '/', 'pending', ?, ?)`,
      )
      .run(nonce, sha256(binding), past, past);
  } finally {
    database.close();
  }
}

async function main() {
  const health = await fetch(`${BASE}/api/health`);
  const healthBody = await health.json().catch(() => null);
  check("server is up and the schema is current", health.ok && Number(healthBody?.schemaVersion) >= 5, JSON.stringify(healthBody?.schemaVersion));

  // ── 1. Start: documented deep link, HttpOnly browser binding ─────────────
  const first = await begin("/reports", "hi");
  check("start returns 200", first.response.status === 200, String(first.response.status));
  const nonce = first.body?.nonce || "";
  const deepLink = first.body?.deepLink || "";
  check("requestNonce is 8–64 url-safe chars", /^[A-Za-z0-9_-]{8,64}$/.test(nonce), `${nonce.length} chars`);
  check("deep link uses the documented scheme", deepLink.startsWith("truecallersdk://truesdk/web_verify?"));
  const params = deepLink
    ? new URL(deepLink.replace("truecallersdk://", "https://")).searchParams
    : new URLSearchParams();
  check("deep link carries requestNonce", params.get("requestNonce") === nonce);
  check("deep link carries partnerKey and partnerName", params.get("partnerKey") === "local-test-key" && params.get("partnerName") === "KhataTest");
  check("deep link carries supported locale", params.get("lang") === "hi", params.get("lang") || "");
  check("deep link caps the consent sheet TTL", params.get("ttl") === "60000", params.get("ttl") || "");
  check("deep link offers the OTP escape hatch", params.get("skipOption") === "useanothermethod");
  check("binding cookie is HttpOnly, path-scoped and short-lived",
    /HttpOnly/i.test(first.setCookie) && /Path=\/login/.test(first.setCookie) && /Max-Age=600/.test(first.setCookie),
    first.setCookie.replace(/khata_tc=[^;]+/, "khata_tc=<redacted>"));

  // ── 2. Origin check ─────────────────────────────────────────────────────
  const crossOrigin = await fetch(`${BASE}/login/truecaller/start`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ next: "/" }),
  });
  check("a foreign Origin cannot start a flow", crossOrigin.status === 403, String(crossOrigin.status));

  // ── 2b. `next` cannot become an off-site redirect ──────────────────────
  // A URL parser strips tab/CR/LF before parsing, so "/\t/evil.com" is
  // "//evil.com" — the reason startsWith("//") alone is not enough.
  for (const hostile of ["/\t/evil.com", "/\n/evil.com", "/\r/evil.com", "//evil.com", "/\\evil.com", "https://evil.example/x"]) {
    const attempt = await begin(hostile);
    const stored = row(attempt.body?.nonce)?.next_path;
    check(`next=${JSON.stringify(hostile)} is reduced to an internal path`, stored === "/", `stored ${JSON.stringify(stored)}`);
  }

  // ── 3. Handshake, rejection, expiry ─────────────────────────────────────
  await callback({ requestId: nonce, status: "flow_invoked" });
  check("flow_invoked marks the request as opened", Boolean(row(nonce)?.flow_invoked_at));
  // The browser has no way to know whether the sheet opened unless the handshake
  // is forwarded. Guessing with document.hasFocus() is what made the page give up
  // before the sheet appeared; this is the signal that replaces it.
  const handshakePoll = await poll(nonce, first.binding);
  check("the handshake is visible to the browser that started the flow",
    handshakePoll.body?.flowInvoked === true && handshakePoll.body?.status === "pending",
    JSON.stringify(handshakePoll.body));
  check("a pending request reports no failure",
    handshakePoll.body?.failure == null, JSON.stringify(handshakePoll.body?.failure));

  const rejected = await begin();
  await callback({ requestId: rejected.body.nonce, status: "user_rejected" });
  const rejectedPoll = await poll(rejected.body.nonce, rejected.binding);
  check("user_rejected is reported to the browser", rejectedPoll.body?.status === "rejected", JSON.stringify(rejectedPoll.body));
  check("a cancellation is named as a cancellation, not a generic failure",
    rejectedPoll.body?.failure === "cancelled", JSON.stringify(rejectedPoll.body?.failure));

  const expiredNonce = randomBytes(24).toString("base64url");
  const expiredBinding = randomBytes(32).toString("base64url");
  seedExpired(expiredNonce, expiredBinding);
  const expiredPoll = await poll(expiredNonce, expiredBinding);
  check("an expired request cannot become a session", expiredPoll.body?.status === "expired", JSON.stringify(expiredPoll.body));
  check("an expired request says so", expiredPoll.body?.failure === "expired", JSON.stringify(expiredPoll.body?.failure));

  // ── 4. Callback validation: SSRF, token replay, bad shapes ──────────────
  const ssrf = await begin();
  await callback({
    requestId: ssrf.body.nonce,
    accessToken: "a".repeat(40),
    endpoint: "https://evil.example.com/v1/default",
  });
  check("a non-Truecaller profile endpoint is refused", row(ssrf.body.nonce)?.status === "failed");

  const plain = await begin();
  await callback({
    requestId: plain.body.nonce,
    accessToken: "b".repeat(40),
    endpoint: "http://profile4-noneu.truecaller.com/v1/default",
  });
  check("a non-HTTPS profile endpoint is refused", row(plain.body.nonce)?.status === "failed");

  const malformed = await begin();
  await callback({ requestId: malformed.body.nonce });
  check("a callback with no token fails closed", row(malformed.body.nonce)?.status === "failed");

  // ── 4a. The documented payload shape, verbatim ─────────────────────────
  // Truecaller posts `endpoint` WITHOUT a scheme. Rejecting that shape is what
  // made every real approval report "could not confirm the number", so this is
  // the regression that matters most: the exchange must actually be attempted.
  const documented = await begin();
  await callback({
    requestId: documented.body.nonce,
    accessToken: `invalid-${randomBytes(16).toString("hex")}`,
    endpoint: "profile4-noneu.truecaller.com/v1/default",
  });
  const documentedState = row(documented.body.nonce);
  check("a scheme-less endpoint reaches the profile exchange",
    documentedState?.status === "failed" && /^profile\./.test(documentedState?.failure_reason || ""),
    `${documentedState?.status} / ${documentedState?.failure_reason}`);

  const documentedPoll = await poll(documented.body.nonce, documented.binding);
  check("a failed exchange names its stage class to the bound browser",
    documentedPoll.body?.status === "failed" && documentedPoll.body?.failure === "verification",
    JSON.stringify(documentedPoll.body));
  check("the failure carries a correlation reference",
    /^[0-9a-f]{12}$/.test(String(documentedPoll.body?.ref || "")), String(documentedPoll.body?.ref));
  // The reference is 12 hex characters, so one in a few hundred is all digits —
  // that is not a phone number. Scan everything except the reference itself.
  const diagnosticText = JSON.stringify(documentedPoll.body).replace(
    String(documentedPoll.body?.ref || ""),
    "",
  );
  check("the diagnostic leaks no phone number and no token",
    !/\+?\d{10,}/.test(diagnosticText) && !/Bearer/i.test(diagnosticText),
    JSON.stringify(documentedPoll.body));

  // ── 4b. Normalising the scheme must not widen the allowlist ─────────────
  const schemeLessSsrf = await begin();
  await callback({ requestId: schemeLessSsrf.body.nonce, accessToken: "c".repeat(40), endpoint: "evil.example.com/v1/default" });
  check("a scheme-less non-Truecaller host is still refused",
    row(schemeLessSsrf.body.nonce)?.failure_reason === "callback.endpoint_untrusted",
    String(row(schemeLessSsrf.body.nonce)?.failure_reason));
  const configPoll = await poll(schemeLessSsrf.body.nonce, schemeLessSsrf.binding);
  check("a rejected endpoint is reported as a configuration problem",
    configPoll.body?.failure === "configuration", JSON.stringify(configPoll.body?.failure));

  const userinfo = await begin();
  await callback({ requestId: userinfo.body.nonce, accessToken: "d".repeat(40), endpoint: "truecaller.com@evil.example/v1/default" });
  check("userinfo cannot smuggle a foreign host past the allowlist",
    row(userinfo.body.nonce)?.failure_reason === "callback.endpoint_untrusted",
    String(row(userinfo.body.nonce)?.failure_reason));

  const authoritySmuggle = await begin();
  await callback({ requestId: authoritySmuggle.body.nonce, accessToken: "e".repeat(40), endpoint: "profile4-noneu.truecaller.com.evil.example/v1/default" });
  check("a lookalike suffix host is refused",
    row(authoritySmuggle.body.nonce)?.failure_reason === "callback.endpoint_untrusted",
    String(row(authoritySmuggle.body.nonce)?.failure_reason));

  const tokenless = await begin();
  await callback({ requestId: tokenless.body.nonce, endpoint: "profile4-noneu.truecaller.com/v1/default" });
  check("a missing token is reported as its own stage",
    row(tokenless.body.nonce)?.failure_reason === "callback.missing_token",
    String(row(tokenless.body.nonce)?.failure_reason));
  const tokenlessPoll = await poll(tokenless.body.nonce, tokenless.binding);
  check("a token-less callback is a configuration problem, not a user error",
    tokenlessPoll.body?.failure === "configuration", JSON.stringify(tokenlessPoll.body?.failure));

  // ── 4c. Failure codes stay within the documented vocabulary ─────────────
  const allowed = /^(callback\.(payload_invalid|unknown_request|expired|missing_token|endpoint_untrusted|token_replayed|not_pending)|profile\.(http_\d{3}|unreachable|malformed|phones_missing|phones_not_strings|phones_non_indian|phones_ambiguous))$/;
  const codes = [documentedState, row(schemeLessSsrf.body.nonce), row(userinfo.body.nonce), row(tokenless.body.nonce)]
    .map((state) => state?.failure_reason)
    .filter(Boolean);
  check("every failure carries a structured stage code",
    codes.length === 4 && codes.every((code) => allowed.test(code)),
    codes.join(", "));

  const unknown = await callback({ requestId: randomBytes(20).toString("base64url"), status: "flow_invoked" });
  check("an unknown requestId is accepted without leaking existence", unknown.status === 200, String(unknown.status));

  // ── 4b. Body size is capped, not trusted ────────────────────────────────
  // A declared content-length can be absent or false, so the cap must hold
  // while streaming. Nothing may be parsed from an oversized body.
  const huge = await begin();
  const oversized = await fetch(`${BASE}/login/truecaller/callback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      requestId: huge.body.nonce,
      accessToken: "a".repeat(70_000),
      endpoint: "https://profile4-noneu.truecaller.com/v1/default",
    }),
  });
  check("an oversized callback body is answered without being parsed",
    oversized.status === 200 && row(huge.body.nonce)?.status === "pending",
    `${oversized.status} / ${row(huge.body.nonce)?.status}`);

  const chunked = await begin();
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`{"requestId":"${chunked.body.nonce}","accessToken":"aaaa`));
      controller.enqueue(encoder.encode("a".repeat(70_000)));
      controller.enqueue(encoder.encode(`","endpoint":"https://profile4-noneu.truecaller.com/v1/default"}`));
      controller.close();
    },
  });
  let chunkedStatus = "error";
  try {
    const response = await fetch(`${BASE}/login/truecaller/callback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    });
    chunkedStatus = String(response.status);
  } catch {
    // A dropped connection is an acceptable outcome; the state check below is
    // what proves the payload was never used.
    chunkedStatus = "connection-closed";
  }
  check("a chunked body with no content-length is capped while reading",
    row(chunked.body.nonce)?.status === "pending",
    `http ${chunkedStatus} / ${row(chunked.body.nonce)?.status}`);

  // ── 5. Browser binding ──────────────────────────────────────────────────
  const bound = await begin();
  const noCookie = await poll(bound.body.nonce, "");
  check("polling without the binding cookie is refused", noCookie.status === 403, String(noCookie.status));
  const wrongCookie = await poll(bound.body.nonce, randomBytes(32).toString("base64url"));
  check("a different browser cannot claim the request", wrongCookie.status === 403, String(wrongCookie.status));
  const otherFlow = await begin();
  const mismatchedNonce = await poll(bound.body.nonce, otherFlow.binding);
  check("a binding from another flow cannot read this request", mismatchedNonce.status === 403, String(mismatchedNonce.status));

  // ── 6. Real exchange attempt with a token Truecaller never issued ───────
  const realEndpoint = await begin();
  const exchangeStartedAt = Date.now();
  await callback({
    requestId: realEndpoint.body.nonce,
    accessToken: `invalid-${randomBytes(16).toString("hex")}`,
    endpoint: "https://profile4-noneu.truecaller.com/v1/default",
  });
  const exchangeMs = Date.now() - exchangeStartedAt;
  const realState = row(realEndpoint.body.nonce);
  check("the callback answers inside Truecaller's 3 s budget",
    exchangeMs < 3000, `${exchangeMs} ms (node awaits the exchange inline)`);
  check("an invalid token never becomes verified", realState?.status === "failed", `${realState?.status} / ${realState?.failure_reason}`);
  const realPoll = await poll(realEndpoint.body.nonce, realEndpoint.binding);
  check("the browser is told to fall back to OTP", realPoll.body?.status === "failed", JSON.stringify(realPoll.body));

  // Replay: same token on a second request must be ignored.
  const replayA = await begin();
  const replayB = await begin();
  const sharedToken = `replay-${randomBytes(16).toString("hex")}`;
  await callback({ requestId: replayA.body.nonce, accessToken: sharedToken, endpoint: "https://profile4-noneu.truecaller.com/v1/default" });
  await callback({ requestId: replayB.body.nonce, accessToken: sharedToken, endpoint: "https://profile4-noneu.truecaller.com/v1/default" });
  check("a token cannot be replayed onto another request", row(replayB.body.nonce)?.access_token_hash === null);
  const replayBPoll = await poll(replayB.body.nonce, replayB.binding);
  check("a replayed token fails its target instead of leaving it pending forever",
    replayBPoll.body?.status === "failed" && replayBPoll.body?.failure === "replayed",
    JSON.stringify(replayBPoll.body));

  // ── 7. Verified state → single-use session (seeded precondition) ────────
  const phone = `+9198${String(Math.floor(Math.random() * 100000000)).padStart(8, "0")}`;
  const success = await begin("/reports");
  const successBinding = success.binding;
  seedVerified(success.body.nonce, successBinding, phone, "/reports");

  const usersBefore = new DatabaseSync(DB_PATH);
  const userCountBefore = usersBefore.prepare("SELECT COUNT(*) AS n FROM users").get().n;
  usersBefore.close();

  const signedIn = await poll(success.body.nonce, successBinding);
  check("a verified request signs the bound browser in", signedIn.body?.status === "verified", JSON.stringify(signedIn.body));
  check("a new account enters the same onboarding as OTP", signedIn.body?.redirect === "/welcome", String(signedIn.body?.redirect));
  check("the session cookie is HttpOnly and SameSite=Lax",
    /khata_session=/.test(signedIn.setCookie) && /HttpOnly/i.test(signedIn.setCookie) && /SameSite=lax/i.test(signedIn.setCookie),
    signedIn.setCookie.replace(/khata_session=[^;]+/, "khata_session=<redacted>"));

  const database = new DatabaseSync(DB_PATH);
  const identity = database.prepare("SELECT user_id FROM phone_identities WHERE phone_e164 = ?").get(phone);
  const membership = identity
    ? database.prepare("SELECT business_id, role FROM business_members WHERE user_id = ?").get(identity.user_id)
    : null;
  const audit = identity
    ? database.prepare("SELECT detail_json FROM audit_events WHERE actor = ? AND action = 'signed_in' ORDER BY created_at DESC LIMIT 1").get(identity.user_id)
    : null;
  const userCountAfter = database.prepare("SELECT COUNT(*) AS n FROM users").get().n;
  database.close();

  check("a new verified number creates exactly one account", Number(userCountAfter) === Number(userCountBefore) + 1, `${userCountBefore} → ${userCountAfter}`);
  check("the new account gets an owner membership and a workspace", membership?.role === "owner" && Boolean(membership?.business_id));
  check("the audit trail records the truecaller method", /"method":"truecaller"/.test(audit?.detail_json || ""), audit?.detail_json || "no audit row");

  const replayPoll = await poll(success.body.nonce, successBinding);
  check("the same approval cannot mint a second session", replayPoll.body?.status === "failed", JSON.stringify(replayPoll.body));

  // Same number through a second verified request: must reuse the account and
  // return to the page the user originally asked for.
  const again = await begin("/reports");
  seedVerified(again.body.nonce, again.binding, phone, "/reports");
  const secondSignIn = await poll(again.body.nonce, again.binding);
  check("an existing account returns to its intended page", secondSignIn.body?.redirect === "/reports", JSON.stringify(secondSignIn.body));
  const database2 = new DatabaseSync(DB_PATH);
  const identities = database2.prepare("SELECT COUNT(*) AS n FROM phone_identities WHERE phone_e164 = ?").get(phone).n;
  const usersAfterSecond = database2.prepare("SELECT COUNT(*) AS n FROM users").get().n;
  database2.close();
  check("the same number resolves to the same account", secondSignIn.body?.status === "verified" && Number(identities) === 1 && Number(usersAfterSecond) === Number(userCountAfter), `identities=${identities} users=${usersAfterSecond}`);

  // The callback endpoint must never mint a session itself: the only Set-Cookie
  // it may send is none at all.
  const callbackHeaders = await fetch(`${BASE}/login/truecaller/callback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId: randomBytes(20).toString("base64url"), status: "flow_invoked" }),
  });
  check("the callback never sets a session or binding cookie",
    !/set-cookie/i.test([...callbackHeaders.headers.keys()].join(",")),
    [...callbackHeaders.headers.keys()].join(",") || "no headers");

  // ── 9. Ambiguous profile: the person chooses, and nothing leaks ────────
  // Two verified numbers must never be auto-chosen, and the browser must never
  // be handed a full number. The state below is what a real ambiguous exchange
  // leaves behind (see seedAmbiguous).
  const ambiguous = await begin("/reports");
  const firstNumber = `+9197${String(Math.floor(Math.random() * 100000000)).padStart(8, "0")}`;
  const secondNumber = `+9196${String(Math.floor(Math.random() * 100000000)).padStart(8, "0")}`;
  seedAmbiguous(ambiguous.body.nonce, ambiguous.binding, [firstNumber, secondNumber]);

  const choosingPoll = await poll(ambiguous.body.nonce, ambiguous.binding);
  const choosingText = JSON.stringify(choosingPoll.body);
  check("two verified numbers become a question, not a sign-in",
    choosingPoll.body?.status === "choosing", choosingText);
  check("both numbers are offered as masks",
    choosingPoll.body?.choices?.length === 2 &&
      choosingPoll.body.choices.every((choice) => /^\+91 ••••• \d{5}$/.test(choice.mask)),
    choosingText);
  check("the browser is never sent a full number",
    !choosingText.includes(firstNumber.slice(2)) && !choosingText.includes(secondNumber.slice(2)),
    choosingText);
  check("nothing signs in while the choice is open", row(ambiguous.body.nonce)?.status === "exchanging" &&
    row(ambiguous.body.nonce)?.phone_e164 === null);

  const anonymousChoice = await choose(ambiguous.body.nonce, "", 0, firstNumber);
  check("a choice without the binding cookie is refused", anonymousChoice.status === 403, String(anonymousChoice.status));
  const foreignChoice = await choose(ambiguous.body.nonce, ambiguous.binding, 0, firstNumber, { origin: "https://evil.example" });
  check("a cross-origin choice is refused", foreignChoice.status === 403, String(foreignChoice.status));

  const wrongChoice = await choose(ambiguous.body.nonce, ambiguous.binding, 0, secondNumber);
  check("the wrong number for the picked option is refused",
    wrongChoice.status === 400 && wrongChoice.body?.error === "mismatch", JSON.stringify(wrongChoice.body));
  check("a refused choice changes nothing", row(ambiguous.body.nonce)?.status === "exchanging");

  const outOfRange = await choose(ambiguous.body.nonce, ambiguous.binding, 9, firstNumber);
  check("an index the server never offered is refused", outOfRange.status === 400, String(outOfRange.status));

  const goodChoice = await choose(ambiguous.body.nonce, ambiguous.binding, 0, firstNumber);
  check("the matching number promotes the request to verified",
    goodChoice.status === 200, JSON.stringify(goodChoice.body));
  const chosenRow = row(ambiguous.body.nonce);
  check("the chosen number is the one recorded",
    chosenRow?.status === "verified" && chosenRow?.phone_e164 === firstNumber,
    `${chosenRow?.status} / ${chosenRow?.phone_e164 === firstNumber ? "chosen" : "other"}`);
  check("the candidate digests are cleared once answered",
    stateRow(ambiguous.body.nonce)?.candidate_hashes === null &&
      stateRow(ambiguous.body.nonce)?.candidate_salt === null);
  check("the request reference was written at creation",
    /^[0-9a-f]{12}$/.test(stateRow(ambiguous.body.nonce)?.request_ref || ""),
    String(stateRow(ambiguous.body.nonce)?.request_ref));

  const chosenPoll = await poll(ambiguous.body.nonce, ambiguous.binding);
  check("the confirmed choice signs the bound browser in",
    chosenPoll.body?.status === "verified" && chosenPoll.body?.redirect === "/welcome",
    JSON.stringify(chosenPoll.body));
  const secondChoice = await choose(ambiguous.body.nonce, ambiguous.binding, 0, firstNumber);
  check("a second choice on the same request is refused", secondChoice.status === 409, String(secondChoice.status));

  // ── 10. A quoted reference resolves to metadata, and nothing else ──────
  // This is how "reference f17b9287d69a" was diagnosed on 5 December 2026: one
  // indexed read, no nonce hashing, and no number, token or digest in the answer.
  // The route is armed only when the deployment has a diagnostic token.
  const diagToken = process.env.KHATA_DIAG_TOKEN || "";
  const lookup = async (ref, headers = { authorization: `Bearer ${diagToken}` }) => {
    const response = await fetch(
      `${BASE}/api/support/truecaller?ref=${encodeURIComponent(ref)}`,
      { headers },
    );
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  if (diagToken) {
    const fresh = await begin("/");
    check("the lookup is closed without a token", (await lookup(fresh.body.ref, {})).status === 404);
    check("the lookup is closed with a wrong token",
      (await lookup(fresh.body.ref, { authorization: "Bearer wrong" })).status === 404);
    check("a malformed reference is refused", (await lookup("not-a-ref")).status === 400);
    const unknown = await lookup("000000000000");
    check("an unissued reference is simply not found",
      unknown.status === 200 && unknown.body?.found === false, JSON.stringify(unknown.body));
    const live = await lookup(fresh.body.ref);
    check("a live reference resolves to its state",
      live.body?.found === true && live.body?.status === "pending" &&
        live.body?.callbackReceived === false && live.body?.sessionIssued === false,
      JSON.stringify(live.body));

    // The row a refused profile writes, seeded exactly as recordProfileShape
    // writes it — including a field name the sanitizer must drop.
    const diagDb = db();
    diagDb
      .prepare(
        `INSERT INTO truecaller_diagnostics (nonce, detail_json, created_at) VALUES (?, ?, ?)
         ON CONFLICT (nonce) DO UPDATE SET detail_json = excluded.detail_json, created_at = excluded.created_at`,
      )
      .run(
        fresh.body.nonce,
        JSON.stringify({
          entries: 1,
          strings: 0,
          indian: 0,
          types: ["object"],
          keys: ["phoneNumber", "bad<script>"],
        }),
        new Date().toISOString(),
      );
    diagDb.close();
    const shaped = await lookup(fresh.body.ref);
    check("a refused profile's shape is returned, and only its shape",
      JSON.stringify(shaped.body?.profileShape) ===
        '{"entries":1,"strings":0,"indian":0,"types":["object"],"keys":["phoneNumber"]}',
      JSON.stringify(shaped.body?.profileShape));
    const shapedText = JSON.stringify(shaped.body);
    check("the answer carries no nonce and no ten-digit run",
      !shapedText.includes(fresh.body.nonce) && !/\d{10}/.test(shapedText), shapedText);
  }

  // ── 8. Polling is rate limited per address ─────────────────────────────
  const throttleIp = "203.0.113.250";
  let sawThrottle = false;
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const response = await fetch(
      `${BASE}/login/truecaller/status?nonce=${randomBytes(12).toString("base64url")}`,
      { headers: { "x-forwarded-for": throttleIp } },
    );
    if (response.status === 429) {
      sawThrottle = true;
      break;
    }
  }
  check("a polling burst from one address is rate limited", sawThrottle, "expected 429 within 300 polls");

  const failed = results.filter((entry) => !entry.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error("harness error:", error);
  process.exitCode = 1;
});
