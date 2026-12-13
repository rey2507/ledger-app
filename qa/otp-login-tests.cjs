#!/usr/bin/env node
/**
 * Mobile OTP sign-in — account eligibility, delivery and session harness.
 *
 * The rule under test: a sign-in code is sent only to a number that already
 * belongs to an account. Every number below is synthetic, the "SMS provider" is
 * the development sender writing to a temporary 0600 file, and no network call
 * is made.
 *
 * Covered:
 *   - existing account + configured provider: one SMS, one challenge
 *   - existing account + provider missing: refused, nothing sent, no row
 *   - unregistered number: same response, no SMS, no account, no usable code
 *   - invalid number: refused before anything is written
 *   - repeated requests and a concurrent burst: existing throttle holds
 *   - expired code and reused code: refused
 *   - enumeration: registered and unregistered answers are shaped the same
 *   - Truecaller availability and its fallback to OTP
 *   - session creation, hashed token, audit, and no account created
 *
 * Usage: node qa/otp-login-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-otp-"));
const deliveryFile = path.join(workDir, "otp-dev.txt");

process.env.KHATA_DB = "sqlite";
process.env.KHATA_DB_PATH = path.join(workDir, "ledger.db");
process.env.KHATA_DATA_DIR = workDir;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");
process.env.KHATA_BACKUP_DIR = path.join(workDir, "backups");
process.env.KHATA_OTP_DEV_FILE = deliveryFile;
process.env.KHATA_OTP_PEPPER = "otp-login-harness-pepper-0001";
process.env.KHATA_SMS_PROVIDER = "console";
process.env.NEXT_TELEMETRY_DISABLED = "1";
// Development mode selects the file-backed sender; nothing may reach a network.
delete process.env.NODE_ENV;
delete process.env.MSG91_AUTH_KEY;
delete process.env.MSG91_OTP_TEMPLATE_ID;
// No DLT name is read any more: the DLT values live on the MSG91 template.
process.env.KHATA_DLT_HEADER = "IGNOREDH";
process.env.KHATA_DLT_ENTITY_ID = "ignored-dlt-value";
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
delete process.env.TWILIO_FROM;
delete process.env.TRUECALLER_PARTNER_KEY;

require("./lib/ts-hook.cjs");
const { all, newId, nowIso, one, ping, run, scalar } = require("../src/lib/db/index.ts");
const service = require("../src/lib/auth/verification/service.ts");
const otp = require("../src/lib/auth/verification/otp.ts");
const { getTranslator } = require("../src/lib/i18n/index.ts");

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
/** Every line the development sender was asked to deliver. */
function delivered() {
  try {
    return fs
      .readFileSync(deliveryFile, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}
/** The ISO stamp, number, purpose and code of the last message written. */
function lastDelivery() {
  const lines = delivered();
  if (!lines.length) return null;
  const [at, phoneE164, purpose, code] = lines[lines.length - 1].split(" ");
  return { at, phoneE164, purpose, code };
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

(async () => {
  console.log(`Workspace: ${workDir}`);
  await ping();

  const asha = await seedAccount("+919876500001", "Asha");
  const bhavna = await seedAccount("+919876500002", "Bhavna");
  const chetan = await seedAccount("+919876500003", "Chetan");
  const divya = await seedAccount("+919876500004", "Divya");
  const esha = await seedAccount("+919876500005", "Esha");
  await seedAccount("+919876500006", "Farah");
  const noah = await seedAccount("+14155552671", "Noah");
  const olivia = await seedAccount("+447400123456", "Olivia");
  const sami = await seedAccount("+971501234567", "Sami");

  /* ---------------------------------------------------------------------- */
  section("Existing account, SMS provider configured");
  const beforeA = delivered().length;
  const started = await service.startOtp({ phone: "9876500001", ip: "203.0.113.10" });
  check("a registered number gets a challenge", started.ok === true);
  check("exactly one SMS is handed to the provider", delivered().length === beforeA + 1);
  check(
    "the challenge belongs to that number",
    started.ok && (await otp.challengeInfo(started.challengeId))?.phoneE164 === "+919876500001",
  );
  check("the message says sign-in", lastDelivery()?.purpose === "signin");

  /* ---------------------------------------------------------------------- */
  section("Existing account, SMS provider missing");
  process.env.KHATA_SMS_PROVIDER = "msg91";
  const beforeB = delivered().length;
  const challengesBeforeB = await countRows(`SELECT COUNT(*) FROM otp_challenges`);
  const unavailable = await service.startOtp({ phone: "9876500002", ip: "203.0.113.11" });
  check(
    "the request is refused with sms_unavailable",
    unavailable.ok === false && unavailable.reason === "sms_unavailable",
  );
  check(
    "it names the two missing MSG91 variables and no DLT name",
    unavailable.ok === false &&
      JSON.stringify([...unavailable.missing].sort()) ===
        JSON.stringify(["MSG91_AUTH_KEY", "MSG91_OTP_TEMPLATE_ID"]),
    unavailable.ok === false ? unavailable.missing.join(",") : "accepted",
  );
  check(
    "nothing is sent and no challenge is written",
    delivered().length === beforeB &&
      (await countRows(`SELECT COUNT(*) FROM otp_challenges`)) === challengesBeforeB,
  );
  process.env.KHATA_SMS_PROVIDER = "console";

  /* ---------------------------------------------------------------------- */
  section("Unregistered number");
  const beforeC = delivered().length;
  const usersBeforeC = await countRows(`SELECT COUNT(*) FROM users`);
  const businessesBeforeC = await countRows(`SELECT COUNT(*) FROM business`);
  const unregistered = await service.startOtp({ phone: "9000000001", ip: "203.0.113.12" });
  check("the response is accepted, so there is nothing to compare", unregistered.ok === true);
  check("no SMS is sent", delivered().length === beforeC);
  check(
    "the number never appears in the delivery log",
    !delivered().some((line) => line.includes("9000000001")),
  );
  check(
    "no account, business or identity is created",
    (await countRows(`SELECT COUNT(*) FROM users`)) === usersBeforeC &&
      (await countRows(`SELECT COUNT(*) FROM business`)) === businessesBeforeC &&
      (await countRows(`SELECT COUNT(*) FROM phone_identities WHERE phone_e164 = ?`, [
        "+919000000001",
      ])) === 0,
  );
  const placeholderInfo = await otp.challengeInfo(unregistered.challengeId);
  check(
    "the code screen opens exactly as it does for a registered number",
    placeholderInfo?.phoneE164 === "+919000000001",
  );
  check(
    "the challenge records that nothing was handed to a provider",
    (await one(`SELECT delivery_ref FROM otp_challenges WHERE id = ?`, [unregistered.challengeId]))
      ?.delivery_ref === null,
  );
  const guessed = await service.completeOtp({
    challengeId: unregistered.challengeId,
    code: "000000",
    meta: { ip: "203.0.113.12" },
  });
  check("no code can complete it", guessed.ok === false);
  check("the failure answer is the neutral one", guessed.ok === false && guessed.reason === "invalid");
  check(
    "still no session for that number",
    (await countRows(`SELECT COUNT(*) FROM sessions WHERE user_id NOT IN (?, ?, ?, ?, ?)`, [
      asha.userId,
      bhavna.userId,
      chetan.userId,
      divya.userId,
      esha.userId,
    ])) === 0,
  );

  /* ---------------------------------------------------------------------- */
  section("Invalid number");
  const beforeD = delivered().length;
  const empty = await service.startOtp({ phone: "", country: "IN", ip: "203.0.113.13" });
  check(
    "an empty number is refused by the server",
    empty.ok === false && empty.reason === "invalid_phone",
  );
  const wrongCountry = await service.startOtp({
    phone: "9876543210",
    country: "US",
    ip: "203.0.113.13",
  });
  check(
    "a number invalid for the selected country is refused",
    wrongCountry.ok === false && wrongCountry.reason === "invalid_phone",
  );
  const invalid = await service.startOtp({ phone: "12345", ip: "203.0.113.13" });
  check("it is refused as an invalid phone", invalid.ok === false && invalid.reason === "invalid_phone");
  check("nothing is sent for it", delivered().length === beforeD);

  /* ---------------------------------------------------------------------- */
  section("Repeated requests");
  const beforeE = delivered().length;
  const firstChetan = await service.startOtp({ phone: "9876500003", ip: "203.0.113.14" });
  const firstCode = lastDelivery()?.code ?? "";
  const repeat = await service.startOtp({ phone: "9876500003", ip: "203.0.113.14" });
  check("the first request is accepted", firstChetan.ok === true);
  check(
    "the immediate repeat is throttled with a wait",
    repeat.ok === false && repeat.reason === "throttled" && repeat.retryAfterSeconds > 0,
  );
  check("the repeat sends nothing extra", delivered().length === beforeE + 1);

  /* ---------------------------------------------------------------------- */
  section("Expired code");
  // A fresh number: the refused request above still spent Bhavna's cooldown.
  const expiredStart = await service.startOtp({ phone: "9876500006", ip: "203.0.113.15" });
  check("the challenge is issued before it is aged", expiredStart.ok === true);
  await run(`UPDATE otp_challenges SET expires_at = ? WHERE id = ?`, [
    new Date(Date.now() - 60_000).toISOString(),
    expiredStart.challengeId,
  ]);
  const expired = await service.completeOtp({
    challengeId: expiredStart.challengeId,
    code: lastDelivery()?.code ?? "",
    meta: { ip: "203.0.113.15" },
  });
  check("an expired code is refused as expired", expired.ok === false && expired.reason === "expired");

  /* ---------------------------------------------------------------------- */
  section("Session creation and single use");
  const liveStart = await service.startOtp({ phone: "9876500004", ip: "203.0.113.16" });
  const liveCode = lastDelivery()?.code ?? "";
  const usersBeforeG = await countRows(`SELECT COUNT(*) FROM users`);
  const signedIn = await service.completeOtp({
    challengeId: liveStart.challengeId,
    code: liveCode,
    meta: { ip: "203.0.113.16", userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)" },
  });
  check("a correct code signs the existing account in", signedIn.ok === true);
  check(
    "the account is the one that owns the number",
    signedIn.ok && signedIn.userId === divya.userId && signedIn.isNewAccount === false,
  );
  check("no account was created", (await countRows(`SELECT COUNT(*) FROM users`)) === usersBeforeG);
  const sessionRow = await one(
    `SELECT user_id, active_business_id, token_hash, user_agent FROM sessions WHERE id = ?`,
    [signedIn.ok ? signedIn.sessionId : "missing"],
  );
  check(
    "a server-side session is bound to the account and its business",
    sessionRow?.user_id === divya.userId && sessionRow?.active_business_id === divya.businessId,
  );
  check(
    "only the hash of the cookie token is stored",
    sessionRow?.token_hash === createHash("sha256").update(signedIn.ok ? signedIn.token : "").digest("hex"),
  );
  check(
    "the session keeps the mobile browser agent",
    String(sessionRow?.user_agent ?? "").includes("Android"),
  );
  const auditText = JSON.stringify(await all(`SELECT * FROM audit_events WHERE business_id = ?`, [divya.businessId]));
  check(
    "the sign-in is audited as an OTP sign-in",
    auditText.includes("signed_in") && auditText.includes("otp"),
  );
  const replayed = await service.completeOtp({
    challengeId: liveStart.challengeId,
    code: liveCode,
    meta: { ip: "203.0.113.16" },
  });
  check("the same code cannot be used again", replayed.ok === false && replayed.reason === "invalid");

  /* ---------------------------------------------------------------------- */
  section("Concurrent requests");
  const beforeH = delivered().length;
  const race = await Promise.all([
    service.startOtp({ phone: "9876500005", ip: "203.0.113.17" }),
    service.startOtp({ phone: "9876500005", ip: "203.0.113.17" }),
  ]);
  check("exactly one of the two is accepted", race.filter((result) => result.ok).length === 1);
  check("exactly one SMS is handed to the provider", delivered().length === beforeH + 1);

  /* ---------------------------------------------------------------------- */
  section("Account enumeration");
  check(
    "registered and unregistered answers have the same shape",
    Object.keys(started).sort().join(",") === Object.keys(unregistered).sort().join(","),
  );
  check(
    "the same provider name and expiry are reported",
    started.ok && unregistered.ok && started.provider === unregistered.provider &&
      started.ttlMinutes === unregistered.ttlMinutes,
  );
  check(
    "the challenge ids are opaque and different",
    started.challengeId !== unregistered.challengeId &&
      /^[0-9a-f-]{36}$/.test(unregistered.challengeId),
  );
  const wrongCode = firstCode === "000000" ? "000001" : "000000";
  const wrongRegistered = await service.completeOtp({
    challengeId: firstChetan.challengeId,
    code: wrongCode,
    meta: { ip: "203.0.113.14" },
  });
  check(
    "a wrong code on a registered number fails exactly as on an unregistered one",
    wrongRegistered.ok === false &&
      guessed.ok === false &&
      wrongRegistered.reason === guessed.reason,
  );
  const registeredNumbers = (
    await all(`SELECT phone_e164 FROM phone_identities`)
  ).map((row) => row.phone_e164);
  check(
    "every delivered code went to a number that has an account",
    delivered()
      .map((line) => line.split(" ")[1])
      .every((phoneE164) => registeredNumbers.includes(phoneE164)),
  );

  /* ---------------------------------------------------------------------- */
  section("Customer-facing delivery message");
  const en = getTranslator("en");
  const hi = getTranslator("hi");
  const friendly = "We couldn't send your verification code right now. Please try again shortly.";
  check("every OTP screen shows the one agreed sentence", en("auth.smsUnavailable") === friendly);
  check(
    "the OTP copy never names a provider, deployment or variable",
    !/MSG91|Twilio|DLT|environment|env var|deployment|configured/i.test(
      [en("auth.smsUnavailable"), en("auth.phoneSubtitle"), en("auth.codeSubtitle")].join(" "),
    ),
  );
  check(
    "Hindi carries its own sentence rather than falling back to English",
    hi("auth.smsUnavailable") !== friendly && hi("auth.smsUnavailable").length > 10,
  );

  /* ---------------------------------------------------------------------- */
  section("Truecaller and OTP fallback");
  const methods = await service.verificationMethods();
  check(
    "without a partner key Truecaller is hidden and OTP is the path",
    methods.truecaller.available === false && methods.otp.ready === true,
  );
  process.env.TRUECALLER_PARTNER_KEY = "harness-partner-key";
  process.env.KHATA_SMS_PROVIDER = "msg91";
  const fallback = await service.verificationMethods();
  check(
    "with SMS misconfigured, Truecaller stays available as the fallback",
    fallback.otp.ready === false && fallback.otp.missing.length === 2 && fallback.truecaller.available === true,
  );
  process.env.KHATA_SMS_PROVIDER = "console";
  delete process.env.TRUECALLER_PARTNER_KEY;

  /* ---------------------------------------------------------------------- */
  section("International OTP request and verification");
  const internationalCases = [
    { phone: "(415) 555-2671", country: "US", e164: "+14155552671", user: noah, ip: "203.0.113.21" },
    { phone: "07400 123456", country: "GB", e164: "+447400123456", user: olivia, ip: "203.0.113.22" },
    { phone: "50 123 4567", country: "AE", e164: "+971501234567", user: sami, ip: "203.0.113.23" },
  ];
  for (const entry of internationalCases) {
    const startedIntl = await service.startOtp({
      phone: entry.phone,
      country: entry.country,
      ip: entry.ip,
    });
    check(`${entry.country}: the OTP request is accepted`, startedIntl.ok === true);
    const info = startedIntl.ok ? await otp.challengeInfo(startedIntl.challengeId) : null;
    check(
      `${entry.country}: the challenge stores ${entry.e164}`,
      info?.phoneE164 === entry.e164,
      info?.phoneE164 ?? "no challenge",
    );
    check(
      `${entry.country}: the delivery uses the full international number`,
      lastDelivery()?.phoneE164 === entry.e164,
      lastDelivery()?.phoneE164 ?? "no delivery",
    );
    const code = lastDelivery()?.code ?? "";
    const signed = startedIntl.ok
      ? await service.completeOtp({
          challengeId: startedIntl.challengeId,
          code,
          meta: { ip: entry.ip },
        })
      : { ok: false };
    check(`${entry.country}: the code verifies`, signed.ok === true);
    check(
      `${entry.country}: the existing account signs in without a duplicate`,
      signed.ok === true && signed.userId === entry.user.userId && signed.isNewAccount === false,
    );
  }
  const internationalIdentityCount = await countRows(
    `SELECT COUNT(*) FROM phone_identities WHERE phone_e164 IN (?, ?, ?)`,
    ["+14155552671", "+447400123456", "+971501234567"],
  );
  check("each international number has exactly one account identity", internationalIdentityCount === 3);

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
