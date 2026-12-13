#!/usr/bin/env node
/**
 * MSG91 SendOTP — response handling harness.
 *
 * The rule under test: an SMS counts as delivered only when MSG91 says so in the
 * body. MSG91 answers most refusals with HTTP 200 and `{"type":"error",...}`, so
 * a status check alone reports a send that never happened and leaves the
 * challenge open.
 *
 * Every number, key and body below is synthetic. `fetch` is replaced with a
 * stub, so no network call is made and no message is sent.
 *
 * Covered:
 *   - HTTP 200 with a success body and a request_id
 *   - HTTP 200 with `type: "error"`
 *   - non-2xx status
 *   - unreadable or malformed body
 *   - delivery reference extraction onto the challenge
 *   - a failed send burning the challenge and reporting sms_unavailable
 *
 * Usage: node qa/msg91-response-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-msg91-"));
process.env.KHATA_DB = "sqlite";
process.env.KHATA_DB_PATH = path.join(workDir, "ledger.db");
process.env.KHATA_DATA_DIR = workDir;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");
process.env.KHATA_BACKUP_DIR = path.join(workDir, "backups");
process.env.KHATA_OTP_PEPPER = "msg91-response-harness-pepper-01";
process.env.NEXT_TELEMETRY_DISABLED = "1";
// A configured MSG91 route: only the auth key and the template id are read, so
// `send` runs. The old DLT variables are set to decoys that must never appear.
process.env.KHATA_SMS_PROVIDER = "msg91";
process.env.MSG91_AUTH_KEY = "harness-auth-key-not-real";
process.env.MSG91_OTP_TEMPLATE_ID = "harness-template-not-real";
process.env.KHATA_DLT_HEADER = "DECOYH";
process.env.KHATA_DLT_ENTITY_ID = "decoy-dlt-entity";
delete process.env.NODE_ENV;
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
delete process.env.TWILIO_FROM;

require("./lib/ts-hook.cjs");
const { newId, nowIso, one, ping, run, scalar } = require("../src/lib/db/index.ts");
const sms = require("../src/lib/auth/verification/sms.ts");
const service = require("../src/lib/auth/verification/service.ts");

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition) });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail && !condition ? ` — ${detail}` : ""}`);
}
function section(name) {
  console.log(`\n— ${name}`);
}
async function countRows(sql, params = []) {
  return Number((await scalar(sql, params)) ?? 0);
}
/** Runs a call and reports whether it resolved or threw, without swallowing either. */
async function outcome(promise) {
  try {
    return { ok: true, value: await promise, error: null };
  } catch (error) {
    return { ok: false, value: null, error };
  }
}

/** The stub that stands in for MSG91. No socket is opened. */
const calls = [];
let reply = () => new Response("{}", { status: 200 });
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), init });
  return reply(String(url), init);
};
function answerWith(status, body, contentType = "application/json") {
  reply = () =>
    typeof body === "string"
      ? new Response(body, { status, headers: { "content-type": contentType } })
      : new Response(JSON.stringify(body), { status, headers: { "content-type": contentType } });
}
function answerWithBrokenBody() {
  reply = () => {
    const response = new Response(null, { status: 200 });
    response.json = async () => {
      throw new SyntaxError("Unexpected token");
    };
    return response;
  };
}

async function seedAccount(phoneE164, name) {
  const at = nowIso();
  const businessId = newId();
  const userId = newId();
  await run(
    `INSERT INTO business (id, name, legal_name, currency, locale, timezone, created_at, updated_at)
     VALUES (?, ?, NULL, 'INR', 'en', 'Asia/Kolkata', ?, ?)`,
    [businessId, `${name} Traders`, at, at],
  );
  await run(`INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, NULL, 'owner', ?)`, [
    userId,
    name,
    at,
  ]);
  await run(
    `INSERT INTO business_members (id, business_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)`,
    [newId(), businessId, userId, at],
  );
  await run(
    `INSERT INTO phone_identities (id, user_id, phone_e164, verified_at, created_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [newId(), userId, phoneE164, at, at, at],
  );
  return { businessId, userId };
}

const MESSAGE = {
  phoneE164: "+919876510001",
  code: "123456",
  ttlMinutes: 5,
  purpose: "signin",
};

(async () => {
  console.log(`Workspace: ${workDir}`);
  await ping();
  const sender = sms.getSmsSender();
  check("the harness selects the MSG91 sender", sender.id === "msg91");
  check("it is fully configured, so only the response decides", sender.configured === true);

  /* ---------------------------------------------------------------------- */
  section("HTTP 200 with a success body");
  answerWith(200, { type: "success", request_id: "req-harness-0001", message: "accepted" });
  const before = calls.length;
  const delivered = await outcome(sender.send(MESSAGE));
  check(
    "the send resolves",
    delivered.ok === true,
  );
  check("exactly one provider call is made", calls.length === before + 1);
  check(
    "the successful body yields its request_id as the reference",
    delivered.ok && delivered.value.ref === "req-harness-0001",
    delivered.ok ? JSON.stringify(delivered.value) : String(delivered.error?.message),
  );
  check(
    "the request still carries the template and the generated code",
    calls[calls.length - 1].url.includes("template_id=harness-template-not-real") &&
      calls[calls.length - 1].url.includes("otp=123456") &&
      calls[calls.length - 1].url.includes("mobile=919876510001") &&
      calls[calls.length - 1].url.includes("otp_expiry=5") &&
      calls[calls.length - 1].init.method === "POST" &&
      String(calls[calls.length - 1].url).startsWith("https://control.msg91.com/api/v5/otp?"),
    calls[calls.length - 1].url,
  );
  const request = calls[calls.length - 1];
  const sentUrl = new URL(String(request.url));
  check(
    "the request has no sender or DLT_TE_ID parameter",
    !sentUrl.searchParams.has("sender") &&
      !sentUrl.searchParams.has("DLT_TE_ID") &&
      !/sender=|DLT_TE_ID/i.test(String(request.url)),
    String(request.url),
  );
  check(
    "the decoy DLT variables are not sent",
    !String(request.url).includes("DECOYH") && !String(request.url).includes("decoy-dlt-entity"),
    String(request.url),
  );
  check(
    "realTimeResponse=1 is sent",
    sentUrl.searchParams.get("realTimeResponse") === "1",
    String(request.url),
  );
  const headers = request.init?.headers ?? {};
  check(
    "the documented JSON content-type header is sent",
    String(headers["content-type"] ?? "").toLowerCase() === "application/json",
    JSON.stringify(headers),
  );
  check(
    "the authkey header still carries the key",
    headers.authkey === "harness-auth-key-not-real",
    JSON.stringify(headers),
  );
  answerWith(200, { type: "success" });
  const noId = await outcome(sender.send(MESSAGE));
  check(
    "a success without a request_id still delivers, with no reference",
    noId.ok === true && noId.value.ref === null,
  );

  /* ---------------------------------------------------------------------- */
  section("International number is sent with its own country code");
  answerWith(200, { type: "success", request_id: "req-harness-intl" });
  const beforeInternational = calls.length;
  const international = await outcome(
    sender.send({ ...MESSAGE, phoneE164: "+14155552671" }),
  );
  check("the international send resolves", international.ok === true);
  check("one provider call is made", calls.length === beforeInternational + 1);
  const internationalUrl = new URL(String(calls[calls.length - 1].url));
  check(
    "MSG91 receives 14155552671, not an Indian prefix or the last ten digits alone",
    internationalUrl.searchParams.get("mobile") === "14155552671",
    internationalUrl.searchParams.get("mobile") || "missing",
  );
  check(
    "the international request keeps the template and code",
    internationalUrl.searchParams.get("template_id") === "harness-template-not-real" &&
      internationalUrl.searchParams.get("otp") === "123456",
  );

  /* ---------------------------------------------------------------------- */
  section("HTTP 200 with an error body");
  answerWith(200, { type: "error", message: "harness-error-detail 9876510001" });
  const refused = await outcome(sender.send(MESSAGE));
  check("an explicit error body is a failed delivery", refused.ok === false);
  const refusedText = refused.ok ? "" : String(refused.error?.message ?? "");
  check(
    "the failure does not repeat the provider text, the number or the key",
    !refusedText.includes("harness-error-detail") &&
      !refusedText.includes("9876510001") &&
      !refusedText.includes("harness-auth-key-not-real"),
    refusedText,
  );

  /* ---------------------------------------------------------------------- */
  section("Non-2xx response");
  answerWith(502, { type: "error", message: "upstream" });
  const down = await outcome(sender.send(MESSAGE));
  check("a 502 is a failed delivery", down.ok === false);
  check(
    "the failure names only the status",
    down.ok === false && String(down.error?.message).includes("502"),
    down.ok ? "" : String(down.error?.message),
  );
  answerWith(401, "unauthorised", "text/plain");
  const unauthorised = await outcome(sender.send(MESSAGE));
  check("a 401 is a failed delivery", unauthorised.ok === false);

  /* ---------------------------------------------------------------------- */
  section("Unreadable response body");
  answerWith(200, "not json at all", "application/json");
  const malformed = await outcome(sender.send(MESSAGE));
  check("a 200 with a non-JSON body is a failed delivery", malformed.ok === false);
  answerWithBrokenBody();
  const broken = await outcome(sender.send(MESSAGE));
  check("a body that cannot be read is a failed delivery", broken.ok === false);
  answerWith(200, "null");
  const notAnObject = await outcome(sender.send(MESSAGE));
  check("a 200 body that is not an object is a failed delivery", notAnObject.ok === false);

  /* ---------------------------------------------------------------------- */
  section("Delivery reference reaches the challenge");
  await seedAccount("+919876510002", "Asha");
  answerWith(200, { type: "success", request_id: "req-harness-0002" });
  const started = await service.startOtp({ phone: "9876510002", ip: "203.0.113.40" });
  check("a successful send starts the challenge", started.ok === true);
  const storedRef = await one(
    `SELECT delivery_ref, provider, consumed_at FROM otp_challenges WHERE id = ?`,
    [started.ok ? started.challengeId : "missing"],
  );
  check("the request_id is stored on the challenge", storedRef?.delivery_ref === "req-harness-0002");
  check(
    "the challenge records the provider and stays open",
    storedRef?.provider === "msg91" && storedRef?.consumed_at === null,
  );

  /* ---------------------------------------------------------------------- */
  section("A failed send propagates through the OTP service");
  await seedAccount("+919876510003", "Bhavna");
  const challengesBefore = await countRows(`SELECT COUNT(*) FROM otp_challenges`);
  const sessionsBefore = await countRows(`SELECT COUNT(*) FROM sessions`);
  const usersBefore = await countRows(`SELECT COUNT(*) FROM users`);
  answerWith(200, { type: "error", message: "harness-refused 9876510003" });
  const failedStart = await service.startOtp({ phone: "9876510003", ip: "203.0.113.41" });
  check(
    "the request reports the neutral delivery failure",
    failedStart.ok === false &&
      failedStart.reason === "sms_unavailable" &&
      JSON.stringify(failedStart.missing) === JSON.stringify(["delivery"]),
    failedStart.ok ? "accepted" : JSON.stringify(failedStart),
  );
  check(
    "the answer repeats no provider text, key or number",
    failedStart.ok === false &&
      !/harness|9876510003|authkey|DLT_/i.test(JSON.stringify(failedStart)),
    JSON.stringify(failedStart),
  );
  check(
    "one refused challenge is written",
    (await countRows(`SELECT COUNT(*) FROM otp_challenges`)) === challengesBefore + 1,
  );
  const failedRow = await one(
    `SELECT id, consumed_at, delivery_ref FROM otp_challenges WHERE phone_e164 = ? ORDER BY created_at DESC LIMIT 1`,
    ["+919876510003"],
  );
  check(
    "the refused challenge is burned at once",
    Boolean(failedRow?.consumed_at),
    JSON.stringify(failedRow),
  );
  check("no delivery reference is recorded for it", failedRow?.delivery_ref === null);
  const guessed = await service.completeOtp({
    challengeId: failedRow?.id ?? "missing",
    code: "000000",
    meta: { ip: "203.0.113.41" },
  });
  check("no code can complete a burned challenge", guessed.ok === false && guessed.reason === "invalid");
  check("no session is created", (await countRows(`SELECT COUNT(*) FROM sessions`)) === sessionsBefore);
  check("no account is created", (await countRows(`SELECT COUNT(*) FROM users`)) === usersBefore);

  /* ---------------------------------------------------------------------- */
  section("Configuration needs only the auth key and the template id");
  process.env.KHATA_SMS_PROVIDER = "msg91";
  delete process.env.KHATA_DLT_HEADER;
  delete process.env.KHATA_DLT_ENTITY_ID;
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_FROM;
  const twoVars = sms.getSmsSender();
  check(
    "with the two variables present and no DLT variable, MSG91 is ready",
    twoVars.id === "msg91" && twoVars.configured === true && twoVars.missing.length === 0,
    JSON.stringify({ id: twoVars.id, missing: twoVars.missing }),
  );

  const authKey = process.env.MSG91_AUTH_KEY;
  const templateId = process.env.MSG91_OTP_TEMPLATE_ID;
  delete process.env.MSG91_AUTH_KEY;
  const noKey = sms.getSmsSender();
  check(
    "a missing auth key stops delivery",
    noKey.id === "msg91" && noKey.configured === false &&
      JSON.stringify(noKey.missing) === JSON.stringify(["MSG91_AUTH_KEY"]),
    JSON.stringify({ id: noKey.id, missing: noKey.missing }),
  );
  const beforeKeyless = calls.length;
  const keyless = await outcome(noKey.send(MESSAGE));
  check("a keyless send makes no provider call", keyless.ok === false && calls.length === beforeKeyless);
  check("a keyless send reports the missing name", keyless.ok === false && keyless.error?.name === "SmsUnavailableError");
  process.env.MSG91_AUTH_KEY = authKey;

  delete process.env.MSG91_OTP_TEMPLATE_ID;
  const noTemplate = sms.getSmsSender();
  check(
    "a missing template id stops delivery",
    noTemplate.id === "msg91" && noTemplate.configured === false &&
      JSON.stringify(noTemplate.missing) === JSON.stringify(["MSG91_OTP_TEMPLATE_ID"]),
    JSON.stringify({ id: noTemplate.id, missing: noTemplate.missing }),
  );
  const beforeTemplateless = calls.length;
  const templateless = await outcome(noTemplate.send(MESSAGE));
  check(
    "a templateless send makes no provider call",
    templateless.ok === false && calls.length === beforeTemplateless,
  );
  process.env.MSG91_OTP_TEMPLATE_ID = templateId;

  const restored = sms.getSmsSender();
  check("restoring both variables makes MSG91 ready again", restored.configured === true);

  /* ---------------------------------------------------------------------- */
  section("Failed sends still fail closed after the configuration change");
  answerWith(200, { type: "error", message: "harness-refused-again" });
  const stillRefused = await outcome(restored.send(MESSAGE));
  check("an HTTP 200 error body still fails", stillRefused.ok === false);
  answerWithBrokenBody();
  const stillBroken = await outcome(restored.send(MESSAGE));
  check("an unreadable body still fails", stillBroken.ok === false);
  answerWith(200, { type: "success", request_id: "req-harness-0003" });
  const stillWorks = await outcome(restored.send(MESSAGE));
  check(
    "a success body still returns its request_id",
    stillWorks.ok === true && stillWorks.value.ref === "req-harness-0003",
  );

  /* ---------------------------------------------------------------------- */
  section("Other providers are untouched");
  process.env.KHATA_SMS_PROVIDER = "console";
  const consoleSender = sms.getSmsSender();
  check("the console sender is still selected in development", consoleSender.id === "console");
  check("the console sender is always configured", consoleSender.configured === true);

  process.env.KHATA_SMS_PROVIDER = "twilio";
  const twilioSender = sms.getSmsSender();
  check(
    "Twilio still needs its three variables",
    twilioSender.id === "twilio" && twilioSender.configured === false &&
      JSON.stringify([...twilioSender.missing].sort()) ===
        JSON.stringify(["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM"]),
    JSON.stringify(twilioSender.missing),
  );
  const beforeTwilio = calls.length;
  const twilioUnconfigured = await outcome(twilioSender.send(MESSAGE));
  check(
    "an unconfigured Twilio send makes no provider call",
    twilioUnconfigured.ok === false && calls.length === beforeTwilio,
  );
  process.env.KHATA_SMS_PROVIDER = "msg91";

  /* ---------------------------------------------------------------------- */
  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log(`\n${passed}/${results.length} checks passed${failed ? `, ${failed} FAILED` : ""}`);
  console.log(`Database left at: ${process.env.KHATA_DB_PATH}`);
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
