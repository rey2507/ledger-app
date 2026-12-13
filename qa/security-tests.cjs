/**
 * Khata — P0 security and tenant-isolation tests.
 *
 * Runs against a disposable copy of the ledger, never the working database.
 *
 *   1. Fixtures: two independent businesses plus a third the test user cannot
 *      reach, five users with different roles.
 *   2. Module tests: credential verification, session lifecycle, the role
 *      matrix, cross-tenant writes through the real posting engine, timezone
 *      boundaries.
 *   3. HTTP tests: the built app on port 3100 — unauthenticated access, forged
 *      ids, tampered server-action forms, expired sessions, switching.
 *   4. Integrity: double-entry invariants and the seeded ledger's counts are
 *      compared before and after.
 *
 * Usage:  node qa/security-tests.cjs        (requires `npm run build` first)
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const { ROOT } = require("./lib/ts-hook.cjs");

const PORT = 3100;
const BASE = `http://127.0.0.1:${PORT}`;
const SOURCE_DB = path.join(ROOT, "data", "ledger.db");

const results = [];
function record(name, status, detail) {
  results.push({ name, status, detail });
  const mark = status === "pass" ? "PASS" : status === "fail" ? "FAIL" : "SKIP";
  console.log(`  ${mark}  ${name}${detail ? ` — ${detail}` : ""}`);
}
function pass(name, detail) {
  record(name, "pass", detail);
}
function fail(name, detail) {
  record(name, "fail", detail);
}
function skip(name, detail) {
  record(name, "skip", detail);
}
function check(name, condition, detail) {
  if (condition) pass(name, detail);
  else fail(name, detail);
  return condition;
}

/* ------------------------------------------------------------------ */
/* Disposable workspace                                                */
/* ------------------------------------------------------------------ */

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-security-"));
const testDbPath = path.join(workDir, "ledger.db");

if (fs.existsSync(SOURCE_DB)) {
  fs.copyFileSync(SOURCE_DB, testDbPath);
  console.log(`Copied ledger to ${testDbPath}`);
} else {
  console.log("No existing ledger found; the test builds a fresh one.");
}

process.env.KHATA_DB_PATH = testDbPath;
process.env.KHATA_COOKIE_SECURE = "0";
process.env.NEXT_TELEMETRY_DISABLED = "1";

const { all, ping, newId, one, run } = require("../src/lib/db/index.ts");
const {
  createTransaction,
  reverseTransaction,
  setVerification,
  updateTransaction,
} = require("../src/lib/ledger.ts");
const { getAttachments, getAuditTrail, getLines, getTransaction } = require(
  "../src/lib/queries/transactions.ts",
);
const { can } = require("../src/lib/auth/permissions.ts");
const { hashPassword, verifyPassword } = require("../src/lib/auth/password.ts");
const {
  createSession,
  deleteSessionById,
  findSession,
} = require("../src/lib/auth/session-store.ts");
const {
  businessDate,
  businessTime,
  zonedToUtc,
  toBusinessDate,
  toBusinessTime,
} = require("../src/lib/timezone.ts");

const TZ = "Asia/Kolkata";
const PASSWORD = "CorrectHorseBattery1";

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

async function seedFixtures() {
  await ping(); // creates the schema and runs the v1 migration

  const at = new Date().toISOString();
  const today = businessDate(new Date(), TZ);
  const hash = hashPassword(PASSWORD);

  const insertBusiness = async (id, name) =>
    await run(
      `INSERT INTO business (id, name, legal_name, currency, locale, timezone, address, phone, email, gstin, created_at, updated_at)
       VALUES (?, ?, NULL, 'INR', 'en', 'Asia/Kolkata', NULL, NULL, NULL, NULL, ?, ?)`,
      [id, name, at, at],
    );

  await insertBusiness("biz-second", "Second Traders");
  await insertBusiness("biz-foreign", "Foreign Books");

  const insertUser = async (id, name, email) =>
    await run(
      `INSERT INTO users (id, name, email, role, password_hash, created_at) VALUES (?, ?, ?, 'member', ?, ?)`,
      [id, name, email, hash, at],
    );

  await insertUser("usr-second", "Sana Iqbal", "sana@second.test");
  await insertUser("usr-accountant", "Arun Rao", "arun@kaveri.test");
  await insertUser("usr-viewer", "Vidya Menon", "vidya@kaveri.test");
  await insertUser("usr-dual", "Dev Kapoor", "dev@dual.test");
  await insertUser("usr-orphan", "No Books", "orphan@test.test");

  const member = async (businessId, userId, role) =>
    await run(
      `INSERT INTO business_members (id, business_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)`,
      [newId(), businessId, userId, role, at],
    );

  await member("biz-second", "usr-second", "owner");
  await member("biz-kaveri", "usr-accountant", "accountant");
  await member("biz-kaveri", "usr-viewer", "viewer");
  await member("biz-kaveri", "usr-dual", "accountant");
  await member("biz-second", "usr-dual", "viewer");

  // Meera predates authentication; give her a known password for the login test.
  await run(`UPDATE users SET password_hash = ? WHERE id = 'usr-meera'`, [hash]);

  const ledger = async (id, code, name, kind) =>
    await run(
      `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
       VALUES (?, 'biz-second', ?, ?, ?, 0, ?)`,
      [id, code, name, kind, at],
    );

  await ledger("b-la-cash", "B-ASSET-CASH", "Second cash", "asset");
  await ledger("b-la-ar", "B-AR-CUS", "Second customer", "receivable");
  await ledger("b-la-inc", "B-INC-SALES", "Second sales", "income");

  await run(
    `INSERT INTO financial_accounts (id, business_id, ledger_account_id, name, kind, institution,
       masked_number, opening_balance_minor, opening_date, notes, is_archived, sort_order, created_at, updated_at)
     VALUES ('b-acc-cash', 'biz-second', 'b-la-cash', 'Cash box', 'cash', NULL, NULL, 0, NULL, NULL, 0, 1, ?, ?)`,
    [at, at],
  );

  await run(
    `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, contact_person, phone, email, gstin, address, notes, is_archived, created_at, updated_at)
     VALUES ('b-cus-1', 'biz-second', 'b-la-ar', 'customer', 'Second Customer', NULL, '+91 90000 00001', NULL, NULL, NULL, NULL, 0, ?, ?)`,
    [at, at],
  );

  const created = await createTransaction(
    {
      type: "money_in",
      amount: "5000.00",
      date: today,
      time: "10:00",
      description: "Second business receipt",
      notes: "",
      partyId: "b-cus-1",
      categoryId: "",
      accountId: "b-acc-cash",
      counterAccountId: "",
      method: "cash",
      referenceNo: "",
      verificationStatus: "unverified",
      verificationSource: "manual_entry",
      evidenceRef: "",
    },
    { businessId: "biz-second", actor: "usr-second", timeZone: TZ },
  );

  if (!created.ok) {
    throw new Error(`fixture transaction failed: ${JSON.stringify(created.errors)}`);
  }

  return { today, secondTxId: created.id };
}

/* ------------------------------------------------------------------ */
/* Module-level tests                                                  */
/* ------------------------------------------------------------------ */

function roleMatrixTests() {
  check("viewer cannot write transactions", can("viewer", "transaction:write") === false);
  check("viewer cannot reverse", can("viewer", "transaction:reverse") === false);
  check("accountant can write transactions", can("accountant", "transaction:write") === true);
  check("accountant cannot edit the business profile", can("accountant", "business:write") === false);
  check("accountant cannot manage members", can("accountant", "member:manage") === false);
  check("admin can edit the business profile", can("admin", "business:write") === true);
  check("only the owner manages members", can("owner", "member:manage") === true);
  check("every role can read", ["owner", "admin", "accountant", "viewer"].every((role) => can(role, "financial:read")));
}

function credentialTests() {
  check("correct password verifies", verifyPassword(PASSWORD, hashPassword(PASSWORD)) === true);
  check("wrong password is rejected", verifyPassword("wrong-password-1", hashPassword(PASSWORD)) === false);
  check("absent hash is rejected", verifyPassword(PASSWORD, null) === false);
  check("malformed hash is rejected", verifyPassword(PASSWORD, "scrypt$oops") === false);
  check("two hashes of the same password differ (salted)", hashPassword(PASSWORD) !== hashPassword(PASSWORD));
}

async function sessionTests() {
  const session = await createSession("usr-second", "biz-second", { ip: "127.0.0.1" });
  const found = await findSession(session.token);
  check("a new session resolves", !!found && found.user_id === "usr-second");
  check("session expiry is in the future", new Date(session.expiresAt).getTime() > Date.now());
  check("an unknown token resolves to nothing", await findSession("not-a-real-token") === null);

  // The store keeps only the SHA-256 of a token, so write the hash it will look up.
  const expiredToken = "expired-token-hash";
  const expiredHash = require("node:crypto").createHash("sha256").update(expiredToken).digest("hex");
  await run(
    `INSERT INTO sessions (id, user_id, active_business_id, token_hash, created_at, last_seen_at, expires_at)
     VALUES (?, 'usr-viewer', 'biz-kaveri', ?, ?, ?, ?)`,
    [newId(), expiredHash, new Date().toISOString(), new Date().toISOString(), "2020-01-01T00:00:00.000Z"],
  );
  check("expired sessions do not resolve", await findSession(expiredToken) === null);
  const leftover = await one(`SELECT id FROM sessions WHERE token_hash = ?`, [expiredHash]);
  check("expired sessions are deleted on use", leftover === null);
}

function timezoneTests() {
  check(
    "IST midnight maps to the previous UTC evening",
    zonedToUtc("2026-12-02", "00:30", TZ) === "2026-12-01T19:00:00.000Z",
    zonedToUtc("2026-12-02", "00:30", TZ),
  );
  check(
    "just before IST midnight is the previous local day",
    businessDate(new Date("2026-12-01T18:29:59.000Z"), TZ) === "2026-12-01",
  );
  check(
    "just after IST midnight is the next local day",
    businessDate(new Date("2026-12-01T18:30:00.000Z"), TZ) === "2026-12-02",
    businessDate(new Date("2026-12-01T18:30:00.000Z"), TZ),
  );
  check(
    "UTC 23:30 is already tomorrow in IST",
    businessDate(new Date("2026-12-01T23:30:00.000Z"), TZ) === "2026-12-02",
  );
  check(
    "midnight IST renders as 00:00 local",
    businessTime(new Date("2026-12-01T18:30:00.000Z"), TZ) === "00:00",
    businessTime(new Date("2026-12-01T18:30:00.000Z"), TZ),
  );
  check(
    "legacy naive timestamps are read as local",
    toBusinessDate("2026-11-30T15:05", TZ) === "2026-11-30" && toBusinessTime("2026-11-30T15:05", TZ) === "15:05",
  );
  check(
    "UTC timestamps are converted for display",
    toBusinessTime("2026-12-01T19:00:00.000Z", TZ) === "00:30",
    toBusinessTime("2026-12-01T19:00:00.000Z", TZ),
  );
}

async function crossTenantWriteTests(context) {
  const { secondTxId } = context;
  const before = await one(
    `SELECT amount_minor, status, verification_status, description FROM transactions WHERE id = ?`,
    [secondTxId],
  );
  const linesBefore = (await getLines("biz-second", secondTxId)).length;
  const auditBefore = (await one(`SELECT COUNT(*) AS n FROM audit_events WHERE business_id = 'biz-second'`))?.n;

  const form = {
    type: "money_in",
    amount: "1.00",
    date: "2026-12-02",
    time: "09:00",
    description: "tampered by another tenant",
    notes: "",
    partyId: "b-cus-1",
    categoryId: "",
    accountId: "b-acc-cash",
    counterAccountId: "",
    method: "cash",
    referenceNo: "",
    verificationStatus: "successful",
    verificationSource: "manual_entry",
    evidenceRef: "",
  };

  const updated = await updateTransaction(secondTxId, form, {
    businessId: "biz-kaveri",
    actor: "usr-meera",
    timeZone: TZ,
  });
  check(
    "another business cannot edit a transaction",
    updated.ok === false && updated.errors.some((error) => error.code === "notFound"),
  );

  const reversed = await reverseTransaction(secondTxId, "cross-tenant attempt", {
    businessId: "biz-kaveri",
    actor: "usr-meera",
    timeZone: TZ,
  });
  check(
    "another business cannot reverse a transaction",
    reversed.ok === false && reversed.errors.some((error) => error.code === "notFound"),
  );

  const verified = await setVerification(
    secondTxId,
    "successful",
    "manual_entry",
    "forged",
    "cross-tenant",
    "usr-meera",
    "biz-kaveri",
  );
  check("another business cannot change verification", verified.ok === false);

  const after = await one(
    `SELECT amount_minor, status, verification_status, description FROM transactions WHERE id = ?`,
    [secondTxId],
  );
  check(
    "the foreign transaction is byte-for-byte unchanged",
    JSON.stringify(before) === JSON.stringify(after),
    JSON.stringify(after),
  );
  check(
    "the foreign journal lines are unchanged",
    (await getLines("biz-second", secondTxId)).length === linesBefore,
  );
  const auditAfter = (await one(`SELECT COUNT(*) AS n FROM audit_events WHERE business_id = 'biz-second'`))?.n;
  check("no audit entry leaked into the foreign business", auditAfter === auditBefore, `${auditBefore} → ${auditAfter}`);

  check(
    "reading another business's journal lines returns nothing",
    (await getLines("biz-kaveri", secondTxId)).length === 0,
  );
  check(
    "reading another business's attachments returns nothing",
    (await getAttachments("biz-kaveri", secondTxId)).length === 0,
  );
  check(
    "reading another business's audit trail returns nothing",
    (await getAuditTrail("biz-kaveri", secondTxId)).length === 0,
  );
  check(
    "transaction lookup is tenant-scoped",
    await getTransaction("biz-kaveri", secondTxId) === null,
  );
}

async function ownedWorkflowTests(context) {
  const today = context.today;
  const created = await createTransaction(
    {
      type: "money_in",
      amount: "250.00",
      date: today,
      time: "00:30",
      description: "Owned workflow entry",
      notes: "",
      partyId: "b-cus-1",
      categoryId: "",
      accountId: "b-acc-cash",
      counterAccountId: "",
      method: "cash",
      referenceNo: "",
      verificationStatus: "unverified",
      verificationSource: "manual_entry",
      evidenceRef: "",
    },
    { businessId: "biz-second", actor: "usr-second", timeZone: TZ },
  );
  check("a business can still create its own entry", created.ok === true, created.ok ? created.ref : JSON.stringify(created.errors));
  if (!created.ok) return;

  const row = await one(`SELECT occurred_at, business_date FROM transactions WHERE id = ?`, [created.id]);
  check(
    "a 00:30 IST entry is stored as the previous UTC day",
    row.occurred_at === zonedToUtc(today, "00:30", TZ),
    row.occurred_at,
  );
  check("the business date stays the local date", row.business_date === today);

  const edited = await updateTransaction(
    created.id,
    {
      type: "money_in",
      amount: "275.00",
      date: today,
      time: "00:30",
      description: "Owned workflow entry, corrected",
      notes: "",
      partyId: "b-cus-1",
      categoryId: "",
      accountId: "b-acc-cash",
      counterAccountId: "",
      method: "cash",
      referenceNo: "",
      verificationStatus: "unverified",
      verificationSource: "manual_entry",
      evidenceRef: "",
    },
    { businessId: "biz-second", actor: "usr-second", timeZone: TZ },
  );
  check("a business can edit its own entry", edited.ok === true);

  const reversed = await reverseTransaction(created.id, "test reversal", {
    businessId: "biz-second",
    actor: "usr-second",
    timeZone: TZ,
  });
  check("a business can reverse its own entry", reversed.ok === true);
  const reversal = await one(`SELECT business_date, occurred_at, type FROM transactions WHERE id = ?`, [
    reversed.ok ? reversed.id : "",
  ]);
  check(
    "the reversal is dated today on the business clock",
    !!reversal && reversal.business_date === businessDate(new Date(), TZ) && reversal.type === "reversal",
    reversal ? `${reversal.business_date} ${reversal.occurred_at}` : "missing",
  );
}

async function integritySnapshot(label) {
  const totals = await one(
    `SELECT COUNT(*) AS entries, COALESCE(SUM(debit_minor),0) AS debit, COALESCE(SUM(credit_minor),0) AS credit
     FROM journal_lines WHERE business_id = 'biz-kaveri'`,
  );
  const unbalanced = await all(
    `SELECT t.id, SUM(jl.debit_minor) AS d, SUM(jl.credit_minor) AS c
     FROM transactions t JOIN journal_lines jl ON jl.transaction_id = t.id
     WHERE t.business_id = 'biz-kaveri'
     GROUP BY t.id HAVING d <> c`,
  );
  const orphans = await all(
    `SELECT jl.id FROM journal_lines jl
     LEFT JOIN transactions t ON t.id = jl.transaction_id
     WHERE t.id IS NULL`,
  );
  const crossBusinessLines = await all(
    `SELECT jl.id FROM journal_lines jl JOIN transactions t ON t.id = jl.transaction_id
     WHERE jl.business_id <> t.business_id`,
  );
  const snapshot = {
    entries: Number(totals.entries),
    debit: Number(totals.debit),
    credit: Number(totals.credit),
    unbalanced: unbalanced.length,
    orphans: orphans.length,
    crossBusinessLines: crossBusinessLines.length,
  };
  console.log(
    `  [${label}] biz-kaveri: ${snapshot.entries} lines, Σdebit ${snapshot.debit}, Σcredit ${snapshot.credit}, ` +
      `unbalanced ${snapshot.unbalanced}, orphans ${snapshot.orphans}, cross-business ${snapshot.crossBusinessLines}`,
  );
  return snapshot;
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
      const response = await fetch(`${BASE}${urlPath}`, {
        ...init,
        headers,
        redirect: "manual",
      });
      this.store(response);
      const body = await response.text();
      return { status: response.status, location: response.headers.get("location"), body };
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

/**
 * Submit a form the way a browser without JavaScript does: as multipart form
 * data, including the hidden `$ACTION_*` fields React emits for progressive
 * enhancement. This is the real server-action entry point.
 */
async function postForm(client, urlPath, fields) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, String(value));
  return client.request(urlPath, {
    method: "POST",
    headers: { Origin: BASE },
    body,
  });
}

/** A session cookie minted with the app's own session store. */
async function cookieFor(userId, businessId) {
  const session = await createSession(userId, businessId, { ip: "127.0.0.1" });
  return `khata_session=${session.token}`;
}

async function clientWithSession(userId, businessId) {
  const client = makeClient();
  client.jar.set("khata_session", (await cookieFor(userId, businessId)).split("=")[1]);
  return client;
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

async function unauthenticatedTests() {
  const anonymous = makeClient();

  const protectedPages = [
    "/transactions",
    "/customers",
    "/suppliers",
    "/accounts",
    "/reports",
    "/settings",
    "/transactions/new",
    "/support/report",
  ];

  for (const page of protectedPages) {
    const response = await anonymous.request(page);
    check(
      `anonymous ${page} is redirected to /login`,
      [302, 303, 307, 308].includes(response.status) &&
        (response.location || "").includes("/login"),
      `${response.status} → ${response.location}`,
    );
  }

  // `/` is the public front door: a signed-out visitor sees the landing page,
  // not a redirect and not a workspace. Signing in stays a separate choice.
  const landing = await anonymous.request("/");
  check(
    "anonymous / shows the public landing page, not the workspace",
    landing.status === 200 &&
      landing.body.includes("Your books, in order.") &&
      landing.body.includes('href="/login"') &&
      !landing.body.includes("Kaveri"),
    `status ${landing.status}`,
  );

  const summary = await anonymous.request("/api/assistant/summary");
  check("anonymous assistant snapshot is 401", summary.status === 401, `status ${summary.status}`);

  const attachment = await anonymous.request("/api/attachments/does-not-exist");
  check(
    "anonymous attachment download is 401, not 404",
    attachment.status === 401,
    `status ${attachment.status}`,
  );

  const login = await anonymous.request("/login");
  check("the sign-in page is reachable", login.status === 200, `status ${login.status}`);
}

async function loginTests() {
  const client = makeClient();
  const page = await client.request("/login/password");
  const form = findForm(page.body, 'name="password"');
  if (!form) {
    skip("sign-in form submits through the server action", "form not found in HTML");
    return client;
  }

  const fields = hiddenFields(form);
  const response = await postForm(client, "/login/password", {
    ...fields,
    email: "meera@kaverielectricals.in",
    password: PASSWORD,
    next: "/",
  });

  const cookie = client.jar.get("khata_session");
  check(
    "a valid sign-in issues a session cookie and redirects",
    !!cookie && [302, 303].includes(response.status),
    `status ${response.status}, cookie ${cookie ? "set" : "missing"}`,
  );

  if (cookie) {
    const home = await client.request("/");
    check("the signed-in workspace renders", home.status === 200, `status ${home.status}`);
    check("the workspace shows its own business", home.body.includes("Kaveri"), "Kaveri Electricals");
    check(
      "the workspace does not leak the other business",
      !home.body.includes("Second Traders"),
    );
  }

  const wrong = makeClient();
  const wrongPage = await wrong.request("/login/password");
  const wrongForm = findForm(wrongPage.body, 'name="password"');
  if (wrongForm) {
    const wrongFields = hiddenFields(wrongForm);
    const wrongResponse = await postForm(wrong, "/login/password", {
      ...wrongFields,
      email: "meera@kaverielectricals.in",
      password: "definitely-not-the-password",
      next: "/",
    });
    check(
      "a wrong password does not issue a session",
      !wrong.jar.get("khata_session"),
      `status ${wrongResponse.status}`,
    );
  }

  return client;
}

async function crossTenantHttpTests(client, context) {
  const { secondTxId } = context;

  /*
   * A not-found page is streamed under this app's loading boundaries: Next.js
   * sends 200 and places NEXT_HTTP_ERROR_FALLBACK;404 in the streamed body. A
   * build without that boundary still answers with a plain 404. Both mean the
   * same thing, and neither may carry another business's data.
   */
  const noForeignPage = async (path, label, foreignMarkers) => {
    const response = await client.request(path);
    const streamedNotFound =
      response.status === 200 && response.body.includes("NEXT_HTTP_ERROR_FALLBACK;404");
    check(
      `${label} is a not-found page`,
      response.status === 404 || streamedNotFound,
      `status ${response.status}${streamedNotFound ? ", streamed 404" : ""}`,
    );
    const leaked = foreignMarkers.filter((marker) => response.body.includes(marker));
    check(
      `${label} shows no other business's data`,
      leaked.length === 0,
      leaked.length ? `found ${leaked.join(", ")}` : "no foreign markers",
    );
  };

  await noForeignPage(`/transactions/${secondTxId}`, "another business's transaction page", [
    "Second Traders",
    "Second Customer",
    "Second business receipt",
  ]);
  await noForeignPage("/customers/b-cus-1", "another business's customer page", [
    "Second Traders",
    "Second Customer",
    "90000 00001",
  ]);
  await noForeignPage("/accounts/b-acc-cash", "another business's account page", [
    "Second Traders",
    "Cash box",
    "Second cash",
  ]);
  await noForeignPage(`/transactions/${newId()}`, "a guessed transaction id", [
    "Second Traders",
    "Second Customer",
  ]);

  // The same urls without a session must go to the sign-in page, not show a
  // not-found page. This keeps a stranger from learning which ids exist.
  const anonymous = makeClient();
  for (const path of [
    `/transactions/${secondTxId}`,
    "/customers/b-cus-1",
    "/accounts/b-acc-cash",
    `/transactions/${newId()}`,
  ]) {
    const response = await anonymous.request(path);
    check(
      `anonymous ${path} is redirected to /login`,
      [302, 303, 307, 308].includes(response.status) &&
        (response.location || "").includes("/login"),
      `${response.status} → ${response.location}`,
    );
  }

  const summary = await client.request("/api/assistant/summary");
  check(
    "the authenticated snapshot is served",
    summary.status === 200 && summary.body.includes("snapshot"),
    `status ${summary.status}`,
  );

  // Tampered edit form: a real, valid payload aimed at the other business.
  const ownMoneyIn = await one(
    `SELECT id FROM transactions
     WHERE business_id = 'biz-kaveri' AND type = 'money_in' AND status = 'posted' LIMIT 1`,
  );
  if (!ownMoneyIn) {
    skip("tampered edit form against another tenant", "no money_in entry to copy");
    return;
  }

  const editPage = await client.request(`/transactions/${ownMoneyIn.id}/edit`);
  const editForm = findForm(editPage.body, 'name="amount"');
  if (!editForm) {
    skip("tampered edit form against another tenant", "edit form not found in HTML");
    return;
  }

  const before = await one(
    `SELECT amount_minor, description, updated_at FROM transactions WHERE id = ?`,
    [secondTxId],
  );

  const tampered = hiddenFields(editForm);
  const payload = {
    ...tampered,
    id: secondTxId,
    type: "money_in",
    amount: "1.00",
    date: context.today,
    time: "09:00",
    description: "cross-tenant edit from the web form",
    partyId: "b-cus-1",
    accountId: "b-acc-cash",
    categoryId: "",
    counterAccountId: "",
    method: "cash",
  };
  const response = await postForm(client, `/transactions/${ownMoneyIn.id}/edit`, payload);

  const after = await one(
    `SELECT amount_minor, description, updated_at FROM transactions WHERE id = ?`,
    [secondTxId],
  );
  check(
    "a tampered edit form cannot modify another business's transaction",
    JSON.stringify(before) === JSON.stringify(after) &&
      !String(response.location || "").includes(secondTxId),
    `status ${response.status}, ${JSON.stringify(after)}`,
  );

  // Control: the same submission aimed at the caller's own entry must save. This
  // proves the action really ran, so the refusal above is a decision, not a
  // form that never submitted.
  const ownRow = await one(
    `SELECT id, amount_minor, description, party_id, account_id FROM transactions WHERE id = ?`,
    [ownMoneyIn.id],
  );
  if (ownRow && ownRow.party_id && ownRow.account_id) {
    const control = await postForm(client, `/transactions/${ownMoneyIn.id}/edit`, {
      ...tampered,
      id: ownRow.id,
      type: "money_in",
      amount: (Number(ownRow.amount_minor) / 100).toFixed(2),
      date: context.today,
      time: "09:00",
      description: ownRow.description,
      partyId: ownRow.party_id,
      accountId: ownRow.account_id,
      categoryId: "",
      method: "cash",
    });
    check(
      "the same form saves when the entry belongs to the caller",
      [302, 303].includes(control.status) &&
        String(control.location || "").includes(`/transactions/${ownMoneyIn.id}`),
      `${control.status} → ${control.location}`,
    );
  }

  // Tampered verification form.
  const ownTxPage = await client.request(`/transactions/${ownMoneyIn.id}`);
  const verifyForm = findForm(ownTxPage.body, 'name="verificationStatus"');
  if (!verifyForm) {
    skip("tampered verification form against another tenant", "form not found in HTML");
    return;
  }
  const verifyBefore = await one(`SELECT verification_status FROM transactions WHERE id = ?`, [secondTxId]);
  const verifyResponse = await postForm(client, `/transactions/${ownMoneyIn.id}`, {
    ...hiddenFields(verifyForm),
    id: secondTxId,
    verificationStatus: "successful",
    verificationSource: "manual_entry",
    evidenceRef: "forged",
    note: "cross-tenant",
  });
  const verifyAfter = await one(`SELECT verification_status FROM transactions WHERE id = ?`, [secondTxId]);
  check(
    "a tampered verification form cannot verify another business's entry",
    JSON.stringify(verifyBefore) === JSON.stringify(verifyAfter),
    `status ${verifyResponse.status}, ${verifyAfter.verification_status}`,
  );
}

async function expiredSessionTest() {
  const client = makeClient();
  const session = await createSession("usr-accountant", "biz-kaveri", {});
  await run(`UPDATE sessions SET expires_at = ? WHERE id = ?`, ["2020-01-01T00:00:00.000Z", session.sessionId]);
  client.jar.set("khata_session", session.token);

  const home = await client.request("/");
  check(
    "an expired session lands on the public page, not the workspace",
    home.status === 200 &&
      home.body.includes("Your books, in order.") &&
      !home.body.includes("Kaveri"),
    `${home.status}`,
  );

  const workspace = await client.request("/settings");
  check(
    "an expired session cannot open a workspace page",
    [302, 303, 307, 308].includes(workspace.status) &&
      (workspace.location || "").includes("/login"),
    `${workspace.status} → ${workspace.location}`,
  );

  const api = await client.request("/api/assistant/summary");
  check("an expired session cannot read the assistant API", api.status === 401, `status ${api.status}`);
}

async function switchingTests() {
  const dual = await clientWithSession("usr-dual", "biz-kaveri");
  const settings = await dual.request("/settings");
  check(
    "a member of two businesses sees both workspaces",
    settings.status === 200 &&
      settings.body.includes("Kaveri") &&
      settings.body.includes("Second Traders"),
    `status ${settings.status}`,
  );

  const switchForm = findForm(settings.body, 'name="businessId"');
  if (!switchForm) {
    skip("switching to an authorised business", "switch form not rendered");
    return;
  }

  const switched = await postForm(dual, "/settings", {
    ...hiddenFields(switchForm),
    businessId: "biz-second",
  });
  const afterSwitch = await dual.request("/");
  check(
    "switching to an authorised business changes the context",
    [302, 303].includes(switched.status) &&
      afterSwitch.status === 200 &&
      afterSwitch.body.includes("Second Traders") &&
      !afterSwitch.body.includes("Kaveri Electricals"),
    `${switched.status} → ${afterSwitch.status}`,
  );

  const settingsAgain = await dual.request("/settings");
  const deniedForm = findForm(settingsAgain.body, 'name="businessId"');
  const beforeForeign = await dual.request("/");
  const denied = await postForm(dual, "/settings", {
    ...(deniedForm ? hiddenFields(deniedForm) : {}),
    businessId: "biz-foreign",
  });
  const afterForeign = await dual.request("/");
  check(
    "switching to a business with no membership is refused",
    [302, 303].includes(denied.status) &&
      (denied.location || "").includes("switch=denied") &&
      afterForeign.body.includes("Second Traders"),
    `${denied.status} → ${denied.location}`,
  );
  const activeSession = await one(
    `SELECT active_business_id FROM sessions WHERE user_id = 'usr-dual' ORDER BY last_seen_at DESC, created_at DESC LIMIT 1`,
  );
  check(
    "the refused switch did not change the active business",
    activeSession?.active_business_id === "biz-second",
    String(activeSession?.active_business_id),
  );
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  console.log("\nKhata security and tenant-isolation tests");
  console.log("=".repeat(64));

  let context;
  try {
    context = await seedFixtures();
  } catch (error) {
    console.error("Fixture setup failed:", error);
    process.exit(2);
  }

  console.log("\n— Ledger integrity");
  const before = await integritySnapshot("before");
  check("the seeded ledger balances before any change", before.debit === before.credit && before.unbalanced === 0);
  check("no journal line points at a missing transaction", before.orphans === 0);
  check("no journal line belongs to another business than its entry", before.crossBusinessLines === 0);

  console.log("\n— Roles and permissions");
  roleMatrixTests();

  console.log("\n— Credentials and sessions");
  credentialTests();
  await sessionTests();

  console.log("\n— Timezone");
  timezoneTests();

  console.log("\n— Cross-tenant writes (module level)");
  await crossTenantWriteTests(context);

  console.log("\n— Owned write workflow");
  await ownedWorkflowTests(context);

  console.log("\n— HTTP");
  let logPath = null;
  try {
    logPath = await startServer();
    pass("the production server started", "next start");
  } catch (error) {
    fail("the production server started", String(error.message).slice(0, 400));
  }

  if (serverProcess) {
    try {
      await unauthenticatedTests();
      const client = await loginTests();
      if (!client.jar.get("khata_session")) {
        client.jar.set("khata_session", (await cookieFor("usr-meera", "biz-kaveri")).split("=")[1]);
        skip(
          "isolation tests run with a server-minted session",
          "the form sign-in did not set a cookie",
        );
      }
      await crossTenantHttpTests(client, context);
      await expiredSessionTest();
      await switchingTests();
    } catch (error) {
      fail("HTTP test run completed", String(error && error.stack ? error.stack : error).slice(0, 800));
    }
  }
  stopServer();

  console.log("\n— Ledger integrity after");
  const after = await integritySnapshot("after");
  check("the seeded ledger still balances", after.debit === after.credit && after.unbalanced === 0);
  check("the seeded entry count is unchanged", after.entries === before.entries, `${before.entries} → ${after.entries}`);
  check("seeded debit/credit totals are unchanged", after.debit === before.debit && after.credit === before.credit);
  check("no cross-business journal line was created", after.crossBusinessLines === 0);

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
