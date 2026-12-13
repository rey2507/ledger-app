/**
 * Khata — email and password validation tests.
 *
 *   1. Policy tests: every required email and password case, run directly
 *      against the shared module the form and the server both use.
 *   2. HTTP tests: the production server on a disposable database. Every
 *      form post carries the real server-action fields, so the checks that
 *      pass here are the checks the server runs when a client skips the
 *      browser — the direct-API case.
 *   3. Compatibility: accounts whose passwords predate the policy still sign
 *      in, and the new policy applies only when a password is created.
 *
 * Usage: node qa/credential-validation-tests.cjs   (requires `npm run build`)
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const { ROOT } = require("./lib/ts-hook.cjs");

const PORT = 3102;
const BASE = `http://127.0.0.1:${PORT}`;
const SOURCE_DB = path.join(ROOT, "data", "ledger.db");

const results = [];
function pass(name, detail) {
  results.push({ name, status: "pass", detail });
  console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name, detail) {
  results.push({ name, status: "fail", detail });
  console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}
function skip(name, detail) {
  results.push({ name, status: "skip", detail });
  console.log(`  SKIP  ${name}${detail ? ` — ${detail}` : ""}`);
}
function check(name, condition, detail) {
  if (condition) pass(name, detail);
  else fail(name, detail);
  return condition;
}

/* ------------------------------------------------------------------ */
/* Disposable workspace                                                */
/* ------------------------------------------------------------------ */

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-credential-"));
const testDbPath = path.join(workDir, "ledger.db");

if (fs.existsSync(SOURCE_DB)) {
  fs.copyFileSync(SOURCE_DB, testDbPath);
} else {
  console.log("No existing ledger found; a fresh one is built.");
}

process.env.KHATA_DB_PATH = testDbPath;
process.env.KHATA_COOKIE_SECURE = "0";
process.env.NEXT_TELEMETRY_DISABLED = "1";

const { newId, ping, one, run } = require("../src/lib/db/index.ts");
const { hashPassword, verifyPassword } = require("../src/lib/auth/password.ts");
const {
  validateEmail,
  normalizeEmail,
  validatePassword,
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
} = require("../src/lib/auth/credential-policy.ts");

const LEGACY_PASSWORD = "OldPassw0d"; // 10 characters, no symbol: pre-policy
const LONG_PASSWORD = `Aa1!${"x".repeat(196)}`; // 200 characters: pre-policy
const ROTATED_WITH_SPACES = "Correct Horse 9!";
const MANAGER_PASSWORD = "gK7#mQ2$vX9!pL4@";
const MINIMUM_PASSWORD = "Abcdef1!";
const MAXIMUM_PASSWORD = `Aa1!${"x".repeat(124)}`; // exactly 128

/* ------------------------------------------------------------------ */
/* Policy tests                                                        */
/* ------------------------------------------------------------------ */

function emailPolicyTests() {
  console.log("\n— Email policy");

  const valid = validateEmail("meera@example.com");
  check("a standard email is accepted", valid.ok && valid.email === "meera@example.com");

  const subdomain = validateEmail("accounts@mail.example.co.in");
  check("an email with a subdomain is accepted", subdomain.ok, subdomain.reason);

  const noAt = validateEmail("meeraexample.com");
  check("an email with no @ is refused", !noAt.ok && noAt.reason === "email_invalid");

  const noDomain = validateEmail("meera@");
  check("an email with no domain is refused", !noDomain.ok && noDomain.reason === "email_invalid");

  const noLocal = validateEmail("@example.com");
  check("an email with no local part is refused", !noLocal.ok && noLocal.reason === "email_invalid");

  const random = validateEmail("this is random text");
  check("random text is refused", !random.ok && random.reason === "email_invalid");

  const singleWord = validateEmail("notanemail");
  check("a single word is refused", !singleWord.ok && singleWord.reason === "email_invalid");

  const spaced = validateEmail("  Meera@Example.COM  ");
  check(
    "surrounding whitespace is trimmed and case is normalized",
    spaced.ok && spaced.email === "meera@example.com",
    spaced.ok ? spaced.email : spaced.reason,
  );
  check("normalizeEmail returns the same form", normalizeEmail("  Meera@Example.COM ") === "meera@example.com");

  const empty = validateEmail("");
  check("an empty email is refused as required", !empty.ok && empty.reason === "email_required");
  const blank = validateEmail("   ");
  check("a whitespace-only email is refused as required", !blank.ok && blank.reason === "email_required");

  const tooLong = validateEmail(`${"a".repeat(245)}@example.com`);
  check("an excessively long email is refused", !tooLong.ok && tooLong.reason === "email_too_long");

  const longLocal = validateEmail(`${"a".repeat(65)}@example.com`);
  check("an over-long local part is refused", !longLocal.ok && longLocal.reason === "email_invalid");

  const doubleAt = validateEmail("a@@example.com");
  check("a second @ is refused", !doubleAt.ok && doubleAt.reason === "email_invalid");

  const dots = validateEmail("a..b@example.com");
  check("consecutive dots in the local part are refused", !dots.ok && dots.reason === "email_invalid");

  const shortTld = validateEmail("a@example.c");
  check("a one-letter top-level domain is refused", !shortTld.ok && shortTld.reason === "email_invalid");

  const trailingDot = validateEmail("a@example.com.");
  check("a trailing dot in the domain is refused", !trailingDot.ok && trailingDot.reason === "email_invalid");

  const badLabel = validateEmail("a@-example.com");
  check("a domain label starting with a hyphen is refused", !badLabel.ok && badLabel.reason === "email_invalid");

  const idn = validateEmail("üser@example.com");
  check("a non-ASCII address is refused while IDN mail is unsupported", !idn.ok && idn.reason === "email_invalid");
}

function passwordPolicyTests() {
  console.log("\n— Password policy");

  check("a compliant password is accepted", validatePassword("CorrectHorse1!").ok);
  check("exactly the minimum length is accepted", validatePassword(MINIMUM_PASSWORD).ok, `${MINIMUM_PASSWORD.length}`);
  check("exactly the maximum length is accepted", validatePassword(MAXIMUM_PASSWORD).ok, `${MAXIMUM_PASSWORD.length}`);

  const short = validatePassword("Sh0rt!a");
  check(
    `a password under ${PASSWORD_MIN_LENGTH} characters is refused`,
    !short.ok && short.reason === "password_too_short",
    `${"Sh0rt!a".length} characters`,
  );

  const long = validatePassword(`${MAXIMUM_PASSWORD}x`);
  check(
    `a password over ${PASSWORD_MAX_LENGTH} characters is refused`,
    !long.ok && long.reason === "password_too_long",
    `${MAXIMUM_PASSWORD.length + 1} characters`,
  );

  const noUpper = validatePassword("lowercase1!aa");
  check("a password with no uppercase letter is refused", !noUpper.ok && noUpper.reason === "password_missing_uppercase");

  const noLower = validatePassword("UPPERCASE1!AA");
  check("a password with no lowercase letter is refused", !noLower.ok && noLower.reason === "password_missing_lowercase");

  const noDigit = validatePassword("NoDigitsHere!");
  check("a password with no number is refused", !noDigit.ok && noDigit.reason === "password_missing_digit");

  const noSymbol = validatePassword("NoSymbols1234");
  check("a password with no symbol is refused", !noSymbol.ok && noSymbol.reason === "password_missing_special");

  const spaceOnlySymbol = validatePassword("NoSymbols 1234");
  check("a space alone does not count as the required symbol", !spaceOnlySymbol.ok && spaceOnlySymbol.reason === "password_missing_special");

  check("a password with spaces and a symbol is accepted", validatePassword(ROTATED_WITH_SPACES).ok);
  check("a password-manager-generated password is accepted", validatePassword(MANAGER_PASSWORD).ok);

  const empty = validatePassword("");
  check("an empty password is refused", !empty.ok && empty.reason === "password_required");
}

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

async function seedFixtures() {
  await ping();
  const at = new Date().toISOString();
  const businessId = "biz-cred";

  await run(
    `INSERT OR IGNORE INTO business (id, name, legal_name, currency, locale, timezone, address, phone, email, gstin, created_at, updated_at)
     VALUES (?, 'Credential Traders', NULL, 'INR', 'en', 'Asia/Kolkata', NULL, NULL, NULL, NULL, ?, ?)`,
    [businessId, at, at],
  );

  const users = [
    ["usr-legacy", "Legacy User", "legacy@kaveri.test", LEGACY_PASSWORD],
    ["usr-long", "Long Password", "long@kaveri.test", LONG_PASSWORD],
    ["usr-sub", "Subdomain User", "sub@mail.kaveri.test", "Subdomain1!Pass"],
    ["usr-rotate", "Rotation User", "rotate@kaveri.test", LEGACY_PASSWORD],
    ["usr-boundary", "Boundary User", "boundary@kaveri.test", LEGACY_PASSWORD],
    ["usr-min", "Minimum User", "min@kaveri.test", LEGACY_PASSWORD],
    ["usr-manager", "Manager User", "manager@kaveri.test", LEGACY_PASSWORD],
  ];

  for (const [id, name, email, password] of users) {
    await run(
      `INSERT OR REPLACE INTO users (id, name, email, role, password_hash, created_at) VALUES (?, ?, ?, 'owner', ?, ?)`,
      [id, name, email, hashPassword(password), at],
    );
    await run(
      `INSERT OR IGNORE INTO business_members (id, business_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)`,
      [newId(), businessId, id, at],
    );
  }
}

/* ------------------------------------------------------------------ */
/* HTTP client                                                         */
/* ------------------------------------------------------------------ */

function makeClient() {
  const jar = new Map();
  return {
    jar,
    cookieHeader() {
      return [...jar.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
    },
    store(response) {
      const setCookies =
        typeof response.headers.getSetCookie === "function"
          ? response.headers.getSetCookie()
          : [response.headers.get("set-cookie")].filter(Boolean);
      for (const cookie of setCookies) {
        const pair = cookie.split(";")[0];
        const index = pair.indexOf("=");
        if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1));
      }
    },
    async request(urlPath, init = {}) {
      const headers = { ...(init.headers || {}) };
      const cookie = this.cookieHeader();
      if (cookie) headers["Cookie"] = cookie;
      const response = await fetch(`${BASE}${urlPath}`, { ...init, headers, redirect: "manual" });
      this.store(response);
      const body = await response.text();
      return {
        status: response.status,
        location: response.headers.get("location"),
        body,
      };
    },
  };
}

function decodeEntities(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseAttributes(tag) {
  const attrs = {};
  const pattern = /([A-Za-z_:$][\w:.$-]*)\s*=\s*"([^"]*)"/g;
  let match;
  while ((match = pattern.exec(tag))) attrs[match[1]] = decodeEntities(match[2]);
  return attrs;
}

function findForm(html, marker) {
  const chunks = html.split(/<form\b/i).slice(1);
  for (const chunk of chunks) {
    const end = chunk.indexOf("</form>");
    const body = end >= 0 ? chunk.slice(0, end) : chunk;
    if (body.includes(marker)) return body;
  }
  return null;
}

function hiddenFields(formChunk) {
  const fields = {};
  const pattern = /<input\b[^>]*>/gi;
  let match;
  while ((match = pattern.exec(formChunk))) {
    const attrs = parseAttributes(match[0]);
    if ((attrs.type || "").toLowerCase() === "hidden" && attrs.name) {
      fields[attrs.name] = attrs.value ?? "";
    }
  }
  return fields;
}

async function postForm(client, urlPath, fields) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, String(value));
  return client.request(urlPath, { method: "POST", headers: { Origin: BASE }, body });
}

async function login(client, form, email, password) {
  const response = await postForm(client, "/login/password", {
    ...hiddenFields(form),
    email,
    password,
    next: "/",
  });
  return response;
}

function signedIn(client) {
  return !!client.jar.get("khata_session");
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

let serverProcess = null;

async function startServer() {
  const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
  if (!fs.existsSync(nextBin)) throw new Error("Next.js is not installed");

  const logPath = path.join(workDir, "server.log");
  const log = fs.openSync(logPath, "w");
  serverProcess = spawn(process.execPath, [nextBin, "start", "-p", String(PORT)], {
    cwd: ROOT,
    env: {
      ...process.env,
      KHATA_DB_PATH: testDbPath,
      KHATA_COOKIE_SECURE: "0",
      NEXT_TELEMETRY_DISABLED: "1",
      NODE_ENV: "production",
    },
    stdio: ["ignore", log, log],
  });

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}/login`);
      if (response.status === 200) return logPath;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const output = fs.readFileSync(logPath, "utf8");
  throw new Error(`server did not start within 60s:\n${output.slice(-3000)}`);
}

function stopServer() {
  if (!serverProcess) return;
  try {
    serverProcess.kill("SIGTERM");
  } catch {
    // already gone
  }
  serverProcess = null;
}

/* ------------------------------------------------------------------ */
/* HTTP tests                                                          */
/* ------------------------------------------------------------------ */

async function loginPolicyTests(form) {
  console.log("\n— Sign-in: direct requests with invalid email");

  const invalidCases = [
    ["empty", "", "Enter your email address."],
    ["no @", "meeraexample.com", "Enter a valid email address"],
    ["no domain", "meera@", "Enter a valid email address"],
    ["no local part", "@example.com", "Enter a valid email address"],
    ["random text", "this is random text", "Enter a valid email address"],
    ["double @", "a@@example.com", "Enter a valid email address"],
    ["short top-level domain", "meera@example.c", "Enter a valid email address"],
    ["excessively long", `${"a".repeat(245)}@example.com`, "That email address is too long."],
  ];

  for (const [label, email, expected] of invalidCases) {
    const client = makeClient();
    const response = await login(client, form, email, LEGACY_PASSWORD);
    check(
      `sign-in refuses ${label} without a session`,
      !signedIn(client) && response.body.includes(expected),
      `status ${response.status}`,
    );
  }

  console.log("\n— Sign-in: normalization and existing accounts");

  const uppercase = makeClient();
  await login(uppercase, form, "LEGACY@Kaveri.Test", LEGACY_PASSWORD);
  check("an uppercase address signs in (normalized)", signedIn(uppercase));

  const spaced = makeClient();
  await login(spaced, form, "  legacy@kaveri.test  ", LEGACY_PASSWORD);
  check("surrounding whitespace is trimmed on sign-in", signedIn(spaced));

  const subdomain = makeClient();
  await login(subdomain, form, "sub@mail.kaveri.test", "Subdomain1!Pass");
  check("a subdomain address signs in", signedIn(subdomain));

  console.log("\n— Sign-in: pre-policy passwords still work");

  const legacy = makeClient();
  await login(legacy, form, "legacy@kaveri.test", LEGACY_PASSWORD);
  check(
    "a 10-character password with no symbol still signs in",
    signedIn(legacy),
    `${LEGACY_PASSWORD.length} characters`,
  );
  check("the pre-policy account opens the workspace", (await legacy.request("/")).status === 200);

  const longPassword = makeClient();
  await login(longPassword, form, "long@kaveri.test", LONG_PASSWORD);
  check(
    "a 200-character password still signs in",
    signedIn(longPassword),
    `${LONG_PASSWORD.length} characters`,
  );

  console.log("\n— Sign-in: malformed and hostile requests");

  const hugePassword = makeClient();
  const hugeResponse = await login(hugePassword, form, "legacy@kaveri.test", "a".repeat(2000));
  check(
    "a 2,000-character password is refused safely",
    !signedIn(hugePassword) && hugeResponse.status < 500,
    `status ${hugeResponse.status}`,
  );

  const injected = makeClient();
  const injectedResponse = await login(
    injected,
    form,
    "legacy@kaveri.test",
    `' OR 1=1 -- ${"x".repeat(20)}`,
  );
  check(
    "SQL-looking input is treated as a wrong password",
    !signedIn(injected) && injectedResponse.status < 500,
    `status ${injectedResponse.status}`,
  );

  const wrongExisting = makeClient();
  const wrongExistingResponse = await login(wrongExisting, form, "legacy@kaveri.test", "WrongPassw0rd!");
  const wrongUnknown = makeClient();
  const wrongUnknownResponse = await login(wrongUnknown, form, "nobody@kaveri.test", "WrongPassw0rd!");
  const sameMessage =
    wrongExistingResponse.body.includes("That email and password do not match an account.") &&
    wrongUnknownResponse.body.includes("That email and password do not match an account.");
  check(
    "a wrong password and an unknown account give the same error",
    sameMessage && wrongExistingResponse.status === wrongUnknownResponse.status,
    `${wrongExistingResponse.status} / ${wrongUnknownResponse.status}`,
  );
  check("no session is issued for a wrong password", !signedIn(wrongExisting) && !signedIn(wrongUnknown));

  return legacy;
}

async function passwordChangeTests() {
  console.log("\n— Password change: policy enforcement on the server");

  const formPage = await makeClient().request("/login/password");
  const loginForm = findForm(formPage.body, 'name="password"');
  if (!loginForm) {
    skip("password-change tests", "sign-in form not found");
    return;
  }

  const rotate = makeClient();
  await login(rotate, loginForm, "rotate@kaveri.test", LEGACY_PASSWORD);
  if (!signedIn(rotate)) {
    skip("password-change tests", "could not sign in as the rotation fixture");
    return;
  }

  const settings = await rotate.request("/settings");
  const changeForm = findForm(settings.body, 'name="currentPassword"');
  if (!changeForm) {
    skip("password-change tests", "change-password form not rendered");
    return;
  }
  check(
    "the password requirements are shown before submission",
    settings.body.includes("Use 8 to 128 characters") &&
      settings.body.includes("uppercase letter") &&
      settings.body.includes("Spaces are allowed"),
  );
  check(
    "the change form has an accessible show/hide control",
    /<button[^>]*aria-pressed="false"[^>]*>Show<\/button>/s.test(changeForm),
  );

  const originalHash = (await one(`SELECT password_hash FROM users WHERE id = 'usr-rotate'`))?.password_hash;
  check("the fixture starts with an old scrypt record", /^scrypt\$/.test(originalHash ?? ""));

  const cases = [
    ["too short", "Sh0rt!a", "Use at least 8 characters."],
    ["over 128 characters", `${MAXIMUM_PASSWORD}x`, "Use no more than 128 characters."],
    ["no uppercase letter", "lowercase1!aa", "Add an uppercase letter."],
    ["no lowercase letter", "UPPERCASE1!AA", "Add a lowercase letter."],
    ["no number", "NoDigitsHere!", "Add a number."],
    ["no symbol", "NoSymbols1234", "Add a symbol"],
    ["a space but no symbol", "NoSymbols 1234", "Add a symbol"],
  ];

  for (const [label, password, expected] of cases) {
    const response = await postForm(rotate, "/settings", {
      ...hiddenFields(changeForm),
      currentPassword: LEGACY_PASSWORD,
      newPassword: password,
      confirmPassword: password,
    });
    const hash = (await one(`SELECT password_hash FROM users WHERE id = 'usr-rotate'`))?.password_hash;
    check(
      `a password with ${label} is refused and the stored hash is unchanged`,
      response.status === 200 && response.body.includes(expected) && hash === originalHash,
      `status ${response.status}`,
    );
  }

  const mismatch = await postForm(rotate, "/settings", {
    ...hiddenFields(changeForm),
    currentPassword: LEGACY_PASSWORD,
    newPassword: MINIMUM_PASSWORD,
    confirmPassword: `${MINIMUM_PASSWORD}x`,
  });
  check(
    "mismatched confirmation is refused",
    mismatch.status === 200 && mismatch.body.includes("The two new passwords do not match."),
  );

  const wrongCurrent = await postForm(rotate, "/settings", {
    ...hiddenFields(changeForm),
    currentPassword: "NotTheCurrent1!",
    newPassword: MINIMUM_PASSWORD,
    confirmPassword: MINIMUM_PASSWORD,
  });
  const wrongCurrentHash = (await one(`SELECT password_hash FROM users WHERE id = 'usr-rotate'`))?.password_hash;
  check(
    "a wrong current password is refused",
    wrongCurrent.status === 200 && wrongCurrentHash === originalHash,
  );

  // Exactly 128 characters is accepted; the password is not truncated.
  const boundaryPage = await makeClient().request("/login/password");
  const boundaryForm = findForm(boundaryPage.body, 'name="password"');
  const boundary = makeClient();
  await login(boundary, boundaryForm, "boundary@kaveri.test", LEGACY_PASSWORD);
  const boundarySettings = await boundary.request("/settings");
  const boundaryChange = findForm(boundarySettings.body, 'name="currentPassword"');
  const boundaryResponse = await postForm(boundary, "/settings", {
    ...hiddenFields(boundaryChange),
    currentPassword: LEGACY_PASSWORD,
    newPassword: MAXIMUM_PASSWORD,
    confirmPassword: MAXIMUM_PASSWORD,
  });
  const boundaryLoginPage = await makeClient().request("/login/password");
  const boundaryLoginForm = findForm(boundaryLoginPage.body, 'name="password"');
  const boundaryAgain = makeClient();
  await login(boundaryAgain, boundaryLoginForm, "boundary@kaveri.test", MAXIMUM_PASSWORD);
  check(
    "a 128-character password is accepted and works in full",
    boundaryResponse.status === 200 && signedIn(boundaryAgain),
    `${MAXIMUM_PASSWORD.length} characters`,
  );

  // Spaces are allowed, and a successful change rotates the session.
  const beforeToken = rotate.jar.get("khata_session");
  const rotated = await postForm(rotate, "/settings", {
    ...hiddenFields(changeForm),
    currentPassword: LEGACY_PASSWORD,
    newPassword: ROTATED_WITH_SPACES,
    confirmPassword: ROTATED_WITH_SPACES,
  });
  const afterToken = rotate.jar.get("khata_session");
  check("a password containing spaces is accepted", rotated.status === 200 && !!afterToken);
  check("a successful change replaces this browser's session", !!afterToken && afterToken !== beforeToken);
  check(
    "the response never echoes the password or a hash",
    !rotated.body.includes(ROTATED_WITH_SPACES) && !rotated.body.includes("scrypt$"),
  );

  const rotatedHash = (await one(`SELECT password_hash FROM users WHERE id = 'usr-rotate'`))?.password_hash;
  check("only a salted scrypt record is stored", /^scrypt\$16384\$8\$1\$/.test(rotatedHash ?? ""));
  check("the stored record is not the password", !rotatedHash.includes(ROTATED_WITH_SPACES) && !rotatedHash.includes(LEGACY_PASSWORD));
  check("the stored record verifies the new password", verifyPassword(ROTATED_WITH_SPACES, rotatedHash));

  const oldLoginPage = await makeClient().request("/login/password");
  const oldLoginForm = findForm(oldLoginPage.body, 'name="password"');
  const oldLogin = makeClient();
  await login(oldLogin, oldLoginForm, "rotate@kaveri.test", LEGACY_PASSWORD);
  check("the old password stops working after a change", !signedIn(oldLogin));

  const newLogin = makeClient();
  await login(newLogin, oldLoginForm, "rotate@kaveri.test", ROTATED_WITH_SPACES);
  check("the new password works after a change", signedIn(newLogin));

  // A password-manager-generated value passes the same server path.
  const managerPage = await makeClient().request("/login/password");
  const managerLoginForm = findForm(managerPage.body, 'name="password"');
  const manager = makeClient();
  await login(manager, managerLoginForm, "manager@kaveri.test", LEGACY_PASSWORD);
  const managerSettings = await manager.request("/settings");
  const managerChange = findForm(managerSettings.body, 'name="currentPassword"');
  const managerResponse = await postForm(manager, "/settings", {
    ...hiddenFields(managerChange),
    currentPassword: LEGACY_PASSWORD,
    newPassword: MANAGER_PASSWORD,
    confirmPassword: MANAGER_PASSWORD,
  });
  const managerCheckPage = await makeClient().request("/login/password");
  const managerCheckForm = findForm(managerCheckPage.body, 'name="password"');
  const managerAgain = makeClient();
  await login(managerAgain, managerCheckForm, "manager@kaveri.test", MANAGER_PASSWORD);
  check(
    "a password-manager-generated password is accepted",
    managerResponse.status === 200 && signedIn(managerAgain),
  );
}

async function settingsEmailTests() {
  console.log("\n— Business email field");

  const page = await makeClient().request("/login/password");
  const loginForm = findForm(page.body, 'name="password"');
  const client = makeClient();
  await login(client, loginForm, "legacy@kaveri.test", LEGACY_PASSWORD);
  if (!signedIn(client)) {
    skip("business email validation", "could not sign in");
    return;
  }

  const settings = await client.request("/settings");
  const form = findForm(settings.body, 'id="business-name"');
  if (!form) {
    skip("business email validation", "settings form not found");
    return;
  }

  const invalid = await postForm(client, "/settings", {
    ...hiddenFields(form),
    name: "Credential Traders",
    legalName: "",
    phone: "",
    email: "not-an-email",
    gstin: "",
    address: "",
  });
  const stored = await one(`SELECT email FROM business WHERE id = 'biz-cred'`);
  check(
    "a malformed business email is refused and nothing is stored",
    invalid.status === 200 && invalid.body.includes("Enter a valid email address") && !stored?.email,
    `status ${invalid.status}`,
  );

  const valid = await postForm(client, "/settings", {
    ...hiddenFields(form),
    name: "Credential Traders",
    legalName: "",
    phone: "",
    email: "office@credential.test",
    gstin: "",
    address: "",
  });
  const saved = await one(`SELECT email FROM business WHERE id = 'biz-cred'`);
  check(
    "a valid business email is saved",
    valid.status === 200 && saved?.email === "office@credential.test",
    String(saved?.email),
  );
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  emailPolicyTests();
  passwordPolicyTests();

  await seedFixtures();

  let logPath = null;
  try {
    logPath = await startServer();
    pass("the production server started", "next start");
  } catch (error) {
    fail("the production server started", String(error.message).slice(0, 400));
  }

  if (serverProcess) {
    try {
      const page = await makeClient().request("/login/password");
      const form = findForm(page.body, 'name="password"');
      if (form) {
        check("the sign-in form is reachable", page.status === 200);
        await loginPolicyTests(form);
        await passwordChangeTests();
        await settingsEmailTests();
      } else {
        fail("the sign-in form is reachable", "no password form in HTML");
      }
    } catch (error) {
      fail("HTTP test run completed", String(error && error.stack ? error.stack : error).slice(0, 800));
    }
  }
  stopServer();

  const failures = results.filter((result) => result.status === "fail");
  const skipped = results.filter((result) => result.status === "skip");
  console.log("\n" + "=".repeat(64));
  console.log(
    `${results.length - failures.length - skipped.length} passed · ${failures.length} failed · ${skipped.length} skipped`,
  );
  console.log(`Test database: ${testDbPath}`);
  if (logPath) console.log(`Server log:    ${logPath}`);
  if (failures.length) {
    console.log("\nFailures:");
    for (const failure of failures) console.log(`  - ${failure.name}: ${failure.detail ?? ""}`);
  }
  process.exit(failures.length ? 1 : 0);
}

process.on("exit", stopServer);
process.on("SIGINT", () => {
  stopServer();
  process.exit(130);
});

main().catch((error) => {
  console.error(error);
  stopServer();
  process.exit(2);
});
