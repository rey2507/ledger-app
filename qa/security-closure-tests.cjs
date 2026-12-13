/**
 * Khata — P0 security closure.
 *
 * The first suite (qa/security-tests.cjs) proved the original gap: unauthenticated
 * access, cross-tenant writes and forged ids. This suite closes the remaining
 * items and re-checks them independently:
 *
 *   1. Credential safety — the bootstrap file is git-ignored, unreachable over
 *      HTTP, rotatable, and no hash or session token leaves the server.
 *   2. Trusted origins — the policy, the production wildcard refusal, and real
 *      requests from trusted / untrusted origins.
 *   3. Session security — revocation, expiry, fixation, logout, cookie flags,
 *      concurrent requests, and password rotation behaviour.
 *   4. Read isolation — every major read path and API with two businesses.
 *   5. Upload isolation — sniffing, size, traversal, and per-business files.
 *
 * Runs on a disposable copy of the ledger and a temporary upload directory.
 *
 *   node qa/security-closure-tests.cjs     (requires `npm run build` first)
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");

const { ROOT } = require("./lib/ts-hook.cjs");

const PORT = 3102;
const BASE = `http://127.0.0.1:${PORT}`;
const SOURCE_DB = path.join(ROOT, "data", "ledger.db");
const TZ = "Asia/Kolkata";
const PASSWORD = "CorrectHorseBattery1";
const ROTATED = "RotatedPassword456!";

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-closure-"));
const testDbPath = path.join(workDir, "ledger.db");
const uploadDir = path.join(workDir, "uploads");

if (!fs.existsSync(SOURCE_DB)) {
  console.error(`No ledger at ${SOURCE_DB}; start the app once to seed it.`);
  process.exit(2);
}
fs.copyFileSync(SOURCE_DB, testDbPath);
fs.mkdirSync(uploadDir, { recursive: true });

process.env.KHATA_DB_PATH = testDbPath;
process.env.KHATA_UPLOAD_DIR = uploadDir;
process.env.KHATA_COOKIE_SECURE = "0";
process.env.NEXT_TELEMETRY_DISABLED = "1";

const { all, ping, newId, one, run } = require(path.join(ROOT, "src/lib/db/index.ts"));
const { hashPassword } = require(path.join(ROOT, "src/lib/auth/password.ts"));
const {
  createSession,
  deleteSessionById,
  findSession,
} = require(path.join(ROOT, "src/lib/auth/session-store.ts"));
const { sessionCookieSettings } = require(path.join(ROOT, "src/lib/auth/cookie.ts"));
const {
  parseOriginList,
  resolveOriginPolicy,
  wildcardViolations,
  assertProductionOriginPolicy,
} = require(path.join(ROOT, "src/lib/security/origins.ts"));
const {
  validateUpload,
  sniffMime,
  resolveStoredFile,
  businessUploadDir,
  uploadRoot,
} = require(path.join(ROOT, "src/lib/storage.ts"));
const { getDashboard } = require(path.join(ROOT, "src/lib/queries/dashboard.ts"));
const { getReport, resolveRange } = require(path.join(ROOT, "src/lib/queries/reports.ts"));
const { listParties, getParty, getPartyTotals } = require(path.join(ROOT, "src/lib/queries/parties.ts"));
const { listAccounts, getAccount } = require(path.join(ROOT, "src/lib/queries/accounts.ts"));
const {
  listTransactions,
  getLines,
  getAttachments,
  getAuditTrail,
  getTransaction,
} = require(path.join(ROOT, "src/lib/queries/transactions.ts"));
const { createTransaction } = require(path.join(ROOT, "src/lib/ledger.ts"));
const { businessDate } = require(path.join(ROOT, "src/lib/timezone.ts"));

/* ------------------------------------------------------------------ */
/* Harness                                                             */
/* ------------------------------------------------------------------ */

const results = [];
const issuedTokens = [];

function record(name, status, detail) {
  results.push({ name, status, detail });
  const mark = status === "pass" ? "PASS" : status === "fail" ? "FAIL" : "SKIP";
  console.log(`  ${mark}  ${name}${detail ? ` — ${detail}` : ""}`);
}
function check(name, condition, detail) {
  record(name, condition ? "pass" : "fail", detail);
  return !!condition;
}
function skip(name, detail) {
  record(name, "skip", detail);
}

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function pngBytes(extra = 64) {
  return Buffer.concat([PNG_HEADER, Buffer.alloc(extra, 0x08)]);
}

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const today = businessDate(new Date(), TZ);
const at = new Date().toISOString();

async function seedFixtures() {
  await ping();
  const hash = hashPassword(PASSWORD);

  const business = async (id, name) =>
    await run(
      `INSERT INTO business (id, name, legal_name, currency, locale, timezone, address, phone, email, gstin, created_at, updated_at)
       VALUES (?, ?, NULL, 'INR', 'en', 'Asia/Kolkata', NULL, NULL, NULL, NULL, ?, ?)`,
      [id, name, at, at],
    );

  await business("biz-second", "Second Traders");
  await business("biz-foreign", "Foreign Books");

  const user = async (id, name, email) =>
    await run(
      `INSERT INTO users (id, name, email, role, password_hash, created_at) VALUES (?, ?, ?, 'member', ?, ?)`,
      [id, name, email, hash, at],
    );

  await user("usr-second", "Sana Iqbal", "sana@second.test");
  await user("usr-accountant", "Arun Rao", "arun@kaveri.test");
  await user("usr-viewer", "Vidya Menon", "vidya@kaveri.test");
  await user("usr-dual", "Dev Kapoor", "dev@dual.test");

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

  await run(`UPDATE users SET password_hash = ? WHERE id = 'usr-meera'`, [hash]);

  const ledger = async (id, code, name, kind) =>
    await run(
      `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
       VALUES (?, 'biz-second', ?, ?, ?, 0, ?)`,
      [id, code, name, kind, at],
    );

  await ledger("b-la-cash", "B-ASSET-CASH", "Second cash", "asset");
  await ledger("b-la-bank", "B-ASSET-BANK", "Second bank", "asset");
  await ledger("b-la-ar", "B-AR-CUS", "Second customer", "receivable");
  await ledger("b-la-ap", "B-AP-SUP", "Second supplier", "payable");
  await ledger("b-la-inc", "B-INC-SALES", "Second sales", "income");
  await ledger("b-la-exp", "B-EXP-STOCK", "Second purchases", "expense");

  const account = async (id, ledgerId, name, kind, sort) =>
    await run(
      `INSERT INTO financial_accounts (id, business_id, ledger_account_id, name, kind, institution,
         masked_number, opening_balance_minor, opening_date, notes, is_archived, sort_order, created_at, updated_at)
       VALUES (?, 'biz-second', ?, ?, ?, NULL, NULL, 0, NULL, NULL, 0, ?, ?, ?)`,
      [id, ledgerId, name, kind, sort, at, at],
    );

  await account("b-acc-cash", "b-la-cash", "Second cash box", "cash", 1);
  await account("b-acc-bank", "b-la-bank", "Second bank", "bank", 2);

  const party = async (id, ledgerId, kind, name) =>
    await run(
      `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, contact_person, phone, email, gstin, address, notes, is_archived, created_at, updated_at)
       VALUES (?, 'biz-second', ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, 0, ?, ?)`,
      [id, ledgerId, kind, name, at, at],
    );

  await party("b-cus-1", "b-la-ar", "customer", "Second Customer");
  await party("b-sup-1", "b-la-ap", "supplier", "Second Supplier");

  await run(
    `INSERT INTO categories (id, business_id, ledger_account_id, kind, name, is_archived, created_at)
     VALUES ('b-cat-inc', 'biz-second', 'b-la-inc', 'income', 'Second sales', 0, ?)`,
    [at],
  );
  await run(
    `INSERT INTO categories (id, business_id, ledger_account_id, kind, name, is_archived, created_at)
     VALUES ('b-cat-exp', 'biz-second', 'b-la-exp', 'expense', 'Second purchases', 0, ?)`,
    [at],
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
  if (!created.ok) throw new Error(`fixture posting failed: ${JSON.stringify(created.errors)}`);

  // A real file in the second business's directory, plus one attachment whose
  // stored name is a traversal attempt against the Kaveri business.
  const secondStored = `${newId()}.png`;
  fs.mkdirSync(path.join(uploadDir, "biz-second"), { recursive: true });
  fs.writeFileSync(path.join(uploadDir, "biz-second", secondStored), pngBytes());
  await run(
    `INSERT INTO attachments (id, business_id, transaction_id, party_id, filename, mime, size_bytes, stored_name, created_at, created_by)
     VALUES ('b-attach-1', 'biz-second', ?, NULL, 'second-proof.png', 'image/png', 72, ?, ?, 'usr-second')`,
    [created.id, secondStored, at],
  );

  const kaveriTx = await one(
    `SELECT id FROM transactions WHERE business_id = 'biz-kaveri' AND status = 'posted'
     ORDER BY business_date DESC, occurred_at DESC LIMIT 1`,
  );
  await run(
    `INSERT INTO attachments (id, business_id, transaction_id, party_id, filename, mime, size_bytes, stored_name, created_at, created_by)
     VALUES ('k-attach-bad', 'biz-kaveri', ?, NULL, 'trap.png', 'image/png', 72, '../../ledger.db', ?, 'usr-meera')`,
    [kaveriTx.id, at],
  );

  return {
    secondTxId: created.id,
    secondAttachmentId: "b-attach-1",
    secondStored,
    badAttachmentId: "k-attach-bad",
    kaveriTxId: kaveriTx.id,
  };
}

/* ------------------------------------------------------------------ */
/* 1. Origin policy                                                    */
/* ------------------------------------------------------------------ */

function originPolicyTests() {
  check(
    "origin entries are normalised to host names",
    JSON.stringify(parseOriginList(" https://Khata.Example.com/ , b.test ")) ===
      JSON.stringify(["khata.example.com", "b.test"]),
    JSON.stringify(parseOriginList(" https://Khata.Example.com/ , b.test ")),
  );

  const production = resolveOriginPolicy("khata.example.com, *.preview.test", "production");
  check(
    "production keeps exact origins only",
    production.allowed.includes("khata.example.com") &&
      !production.allowed.some((origin) => origin.includes("*")),
    production.allowed.join(","),
  );
  check("production strips configured wildcards", production.stripped.length === 1);
  check(
    "a production build does not bake in loopback origins",
    !production.allowed.some((origin) => origin.startsWith("localhost") || origin.startsWith("127.0.0.1")),
  );

  const development = resolveOriginPolicy("*.preview.test", "development");
  check(
    "development honours preview wildcards",
    development.allowed.includes("*.preview.test") && development.stripped.length === 0,
  );

  check(
    "a wildcard is a production violation",
    wildcardViolations("*.preview.test", "production").length === 1,
  );
  check(
    "exact production origins pass validation",
    wildcardViolations("khata.example.com,127.0.0.1:3102", "production").length === 0,
  );
  check(
    "a wildcard is not a development violation",
    wildcardViolations("*.preview.test", "development").length === 0,
  );

  let threw = false;
  try {
    assertProductionOriginPolicy("*.preview.test", "production");
  } catch {
    threw = true;
  }
  check("production startup validation rejects a wildcard", threw);

  let developmentThrew = false;
  try {
    assertProductionOriginPolicy("*.preview.test", "development");
  } catch {
    developmentThrew = true;
  }
  check("development startup validation allows a wildcard", developmentThrew === false);
}

/* ------------------------------------------------------------------ */
/* 2. Session cookie policy                                            */
/* ------------------------------------------------------------------ */

function cookiePolicyTests() {
  const production = sessionCookieSettings(new Date(Date.now() + 60_000), {
    nodeEnv: "production",
    secureOverride: "",
  });
  check("production cookie is httpOnly", production.httpOnly === true);
  check("production cookie is SameSite=Lax", production.sameSite === "lax");
  check("production cookie is Secure", production.secure === true);
  check("production cookie is scoped to /", production.path === "/");

  const overridden = sessionCookieSettings(new Date(), { nodeEnv: "production", secureOverride: "0" });
  check(
    "the explicit test override disables Secure (documented, non-default)",
    overridden.secure === false,
  );

  const development = sessionCookieSettings(new Date(), { nodeEnv: "development", secureOverride: "" });
  check("development on plain HTTP does not set Secure", development.secure === false);

  const cleared = sessionCookieSettings(new Date(0), { nodeEnv: "production", secureOverride: "" });
  check("sign-out expires the cookie immediately", cleared.expires.getTime() === 0);
}

/* ------------------------------------------------------------------ */
/* 3. Read isolation (module level)                                    */
/* ------------------------------------------------------------------ */

async function readIsolationTests(context) {
  const range = resolveRange({ period: "30d" }, TZ);

  const secondDash = await getDashboard("biz-second", TZ);
  const kaveriDash = await getDashboard("biz-kaveri", TZ);
  check(
    "the second business's dashboard shows its own entry",
    secondDash.recent.some((row) => row.id === context.secondTxId),
  );
  check(
    "the Kaveri dashboard cannot see the second business's entry",
    !kaveriDash.recent.some((row) => row.id === context.secondTxId) &&
      !kaveriDash.recent.some((row) => row.description.includes("Second business")),
  );
  check(
    "each dashboard totals only its own accounts",
    kaveriDash.accounts.every((account) => account.id !== "b-acc-cash") &&
      secondDash.accounts.some((account) => account.id === "b-acc-cash"),
  );
  check(
    "each dashboard totals only its own parties",
    !kaveriDash.topCustomers.some((party) => party.id === "b-cus-1") &&
      !kaveriDash.topSuppliers.some((party) => party.id === "b-sup-1"),
  );

  const secondList = await listTransactions("biz-second", { q: "Second business" });
  const kaveriList = await listTransactions("biz-kaveri", { q: "Second business" });
  check("transaction search finds the row in its own business", secondList.total === 1, `${secondList.total}`);
  check("transaction search finds nothing in the other business", kaveriList.total === 0, `${kaveriList.total}`);
  check(
    "filtering by a foreign party id returns nothing",
    (await listTransactions("biz-kaveri", { partyId: "b-cus-1" })).total === 0,
  );
  check(
    "filtering by a foreign account id returns nothing",
    (await listTransactions("biz-kaveri", { accountId: "b-acc-cash" })).total === 0,
  );
  check(
    "filtering by a foreign category id returns nothing",
    (await listTransactions("biz-second", { categoryId: "cat-retail" })).total === 0,
  );

  check("a foreign transaction is not found", await getTransaction("biz-kaveri", context.secondTxId) === null);
  check("a foreign transaction has no readable journal lines", (await getLines("biz-kaveri", context.secondTxId)).length === 0);
  check("a foreign transaction has no readable attachments", (await getAttachments("biz-kaveri", context.secondTxId)).length === 0);
  check("a foreign transaction has no readable audit trail", (await getAuditTrail("biz-kaveri", context.secondTxId)).length === 0);
  check(
    "the owning business still reads its own journal lines",
    (await getLines("biz-second", context.secondTxId)).length >= 2,
  );
  check(
    "the owning business still reads its own audit trail",
    (await getAuditTrail("biz-second", context.secondTxId)).length >= 1,
  );

  check("a foreign customer is not found", await getParty("biz-kaveri", "b-cus-1") === null);
  check("a foreign supplier is not found", await getParty("biz-kaveri", "b-sup-1") === null);
  check(
    "the customer list excludes the other business",
    (await listParties("biz-kaveri", "customer")).every((party) => party.id !== "b-cus-1"),
  );
  check(
    "the supplier list excludes the other business",
    (await listParties("biz-kaveri", "supplier")).every((party) => party.id !== "b-sup-1"),
  );
  const foreignTotals = await getPartyTotals("biz-kaveri", "b-cus-1");
  check(
    "a foreign party's totals are empty, not leaked",
    foreignTotals.entries === 0 && foreignTotals.credit_given === 0 && foreignTotals.received === 0,
    JSON.stringify(foreignTotals),
  );

  check("a foreign financial account is not found", await getAccount("biz-kaveri", "b-acc-cash", range.from, range.to) === null);
  check(
    "the account list excludes the other business",
    (await listAccounts("biz-kaveri", range.from, range.to)).every((account) => account.id !== "b-acc-cash"),
  );
  check("the reverse lookup is also refused", await getAccount("biz-second", "acc-cash", range.from, range.to) === null);

  const kaveriReport = await getReport("biz-kaveri", range);
  const secondReport = await getReport("biz-second", range);
  check(
    "the report excludes the other business's customers",
    kaveriReport.customers.every((party) => party.id !== "b-cus-1") &&
      secondReport.customers.every((party) => party.id !== "cus-suresh"),
  );
  check(
    "the report excludes the other business's suppliers",
    kaveriReport.suppliers.every((party) => party.id !== "b-sup-1"),
  );
  check(
    "the two reports do not share totals",
    kaveriReport.received !== secondReport.received || kaveriReport.entries !== secondReport.entries,
    `${kaveriReport.received}/${kaveriReport.entries} vs ${secondReport.received}/${secondReport.entries}`,
  );
}

/* ------------------------------------------------------------------ */
/* 4. Upload validation                                                */
/* ------------------------------------------------------------------ */

function uploadValidationTests(context) {
  const accepted = validateUpload({ size: 72, declaredType: "image/png", bytes: pngBytes() });
  check(
    "a genuine PNG is accepted and typed from its bytes",
    accepted.ok === true && accepted.mime === "image/png" && accepted.ext === ".png",
    JSON.stringify(accepted),
  );

  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 1)]);
  check("a JPEG is recognised", sniffMime(jpeg) === "image/jpeg");
  const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
  check("a PDF is recognised", sniffMime(pdf) === "application/pdf");
  const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4, 0), Buffer.from("WEBP"), Buffer.alloc(8, 0)]);
  check("a WebP image is recognised", sniffMime(webp) === "image/webp");

  const htmlBytes = Buffer.from("<html><script>alert(1)</script></html>");
  const disguised = validateUpload({ size: htmlBytes.length, declaredType: "image/png", bytes: htmlBytes });
  check(
    "HTML relabelled as an image is refused",
    disguised.ok === false && disguised.reason === "type",
    JSON.stringify(disguised),
  );
  check(
    "an unsupported type is refused",
    validateUpload({ size: htmlBytes.length, declaredType: "text/html", bytes: htmlBytes }).ok === false,
  );
  check(
    "an empty file is refused",
    validateUpload({ size: 0, declaredType: "image/png", bytes: Buffer.alloc(0) }).ok === false,
  );
  const large = validateUpload({
    size: 6 * 1024 * 1024,
    declaredType: "image/png",
    bytes: pngBytes(),
  });
  check("a file over 5 MiB is refused", large.ok === false && large.reason === "large");

  const goodName = `${newId()}.png`;
  const resolved = resolveStoredFile("biz-kaveri", goodName);
  check(
    "a generated name resolves inside the business directory",
    !!resolved && resolved.startsWith(path.join(uploadRoot(), "biz-kaveri") + path.sep),
    resolved ?? "null",
  );
  for (const bad of ["../../ledger.db", "..%2f..%2fledger.db", "/etc/passwd", "sub/dir.png", "notes.txt", "../../data/uploads/biz-second/x.png"]) {
    check(`traversal name is refused: ${bad}`, resolveStoredFile("biz-kaveri", bad) === null);
  }
  check(
    "another business's valid name does not resolve into the caller's directory",
    resolveStoredFile("biz-kaveri", context.secondStored)?.includes("biz-second") !== true,
  );
  let unsafeThrew = false;
  try {
    businessUploadDir("../../etc");
  } catch {
    unsafeThrew = true;
  }
  check("an unsafe business id cannot build an upload path", unsafeThrew);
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
      const setCookie =
        typeof response.headers.getSetCookie === "function"
          ? response.headers.getSetCookie()
          : [response.headers.get("set-cookie")].filter(Boolean);
      return {
        status: response.status,
        location: response.headers.get("location"),
        body,
        setCookie,
        contentType: response.headers.get("content-type"),
        headers: response.headers,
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

async function postForm(client, urlPath, fields, origin = BASE) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, String(value));
  return client.request(urlPath, { method: "POST", headers: { Origin: origin }, body });
}

async function sessionFor(userId, businessId) {
  const session = await createSession(userId, businessId, { ip: "127.0.0.1" });
  issuedTokens.push(session.token);
  return session;
}

async function clientWithSession(userId, businessId) {
  const session = await sessionFor(userId, businessId);
  const client = makeClient();
  client.jar.set("khata_session", session.token);
  client.token = session.token;
  client.sessionId = session.sessionId;
  return client;
}

async function loginWith(client, email, password) {
  const page = await client.request("/login/password");
  const form = findForm(page.body, 'name="password"');
  if (!form) return null;
  return await postForm(client, "/login/password", { ...hiddenFields(form), email, password, next: "/" });
}

const redirectsTo = (response, fragment) =>
  [302, 303, 307, 308].includes(response.status) &&
  String(response.location || "").includes(fragment);

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

let serverProcess = null;
let serverLogPath = null;

async function startServer() {
  const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
  serverLogPath = path.join(workDir, "server.log");
  const log = fs.openSync(serverLogPath, "w");
  serverProcess = spawn(process.execPath, [nextBin, "start", "-p", String(PORT)], {
    cwd: ROOT,
    env: {
      ...process.env,
      KHATA_DB_PATH: testDbPath,
      KHATA_UPLOAD_DIR: uploadDir,
      // An exact origin, as production requires.
      KHATA_ALLOWED_ORIGINS: `127.0.0.1:${PORT}`,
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
      if (response.status === 200) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`server did not start within 60s:\n${fs.readFileSync(serverLogPath, "utf8").slice(-3000)}`);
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
/* 5. Credential exposure                                              */
/* ------------------------------------------------------------------ */

async function credentialExposureTests(client) {
  const gitignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
  check("the bootstrap credential file is inside an ignored directory", /^data\/$/m.test(gitignore));
  check("local env files are ignored", /^\.env\*\.local$/m.test(gitignore));

  const ignored = spawnSync("git", ["check-ignore", "-q", "data/initial-credentials.txt"], { cwd: ROOT });
  check(
    "git itself reports the credential file as ignored",
    ignored.status === 0,
    ignored.status === 0 ? "ignored" : `status ${ignored.status}`,
  );

  const credentialPath = path.join(ROOT, "data", "initial-credentials.txt");
  if (fs.existsSync(credentialPath)) {
    const mode = fs.statSync(credentialPath).mode & 0o777;
    check("the credential file is only readable by its owner", mode === 0o600, mode.toString(8));
  } else {
    record("the bootstrap credential file has already been removed", "pass", "rotated");
  }

  for (const probe of [
    "/data/initial-credentials.txt",
    "/data/ledger.db",
    "/%2e%2e/data/initial-credentials.txt",
    "/.env.local",
    "/qa/security-closure-tests.cjs",
    "/package.json",
  ]) {
    const response = await client.request(probe);
    check(
      `${probe} is not served`,
      response.status === 404 && !response.body.includes("password:"),
      `status ${response.status}`,
    );
  }

  const settings = await client.request("/settings");
  const meera = await one(`SELECT password_hash FROM users WHERE id = 'usr-meera'`);
  check("the settings page is served to its owner", settings.status === 200);
  check("no password hash is rendered", !settings.body.includes("scrypt$") && !settings.body.includes(meera.password_hash));
  check("no session token is rendered", !/khata_session=[A-Za-z0-9_-]{20,}/.test(settings.body));
  check("no token hash column name is exposed", !/token_hash/i.test(settings.body));

  const summary = await client.request("/api/assistant/summary");
  const parsed = JSON.parse(summary.body);
  check(
    "the assistant snapshot exposes only financial fields",
    Object.keys(parsed).length === 1 &&
      Object.keys(parsed.snapshot).every((key) =>
        [
          "received", "paid", "net", "receivable", "payable", "cashMinor", "bankMinor",
          "totalMinor", "monthEntries", "verifiedEntries", "topCustomer", "topSupplier",
        ].includes(key),
      ),
    Object.keys(parsed).join(","),
  );
  check("the assistant snapshot carries no credentials", !/scrypt\$|token_hash|password/i.test(summary.body));
}

/* ------------------------------------------------------------------ */
/* 6. Session security over HTTP                                       */
/* ------------------------------------------------------------------ */

async function cookieFlagTests() {
  const client = makeClient();
  const response = await loginWith(client, "meera@kaverielectricals.in", PASSWORD);
  if (!response) {
    skip("login cookie flags", "sign-in form not found");
    return;
  }
  const cookie = (response.setCookie || []).find((entry) => entry.startsWith("khata_session="));
  if (!cookie) {
    check("sign-in sets a session cookie", false, `status ${response.status}`);
    return;
  }
  check("the session cookie is httpOnly", /HttpOnly/i.test(cookie));
  check("the session cookie is SameSite=Lax", /SameSite=lax/i.test(cookie));
  check("the session cookie is scoped to /", /Path=\//i.test(cookie));
  check("the session cookie has an expiry", /Expires=/i.test(cookie));
  check("the raw token is long and random", /khata_session=[A-Za-z0-9_-]{40,}/.test(cookie), "43+ chars");
}

async function revocationTests() {
  const victim = await clientWithSession("usr-viewer", "biz-kaveri");
  check("a live session can read the workspace", (await victim.request("/")).status === 200);

  await deleteSessionById(victim.sessionId);
  const page = await victim.request("/");
  const workspace = await victim.request("/settings");
  const api = await victim.request("/api/assistant/summary");
  check(
    "a revoked session sees the public page, not the workspace",
    page.status === 200 &&
      page.body.includes("Your books, in order.") &&
      !page.body.includes("Kaveri"),
    `${page.status}`,
  );
  check("a revoked session is redirected from a workspace page", redirectsTo(workspace, "/login"), `${workspace.status}`);
  check("a revoked session is refused by the API", api.status === 401, `${api.status}`);
  check("the revoked token no longer resolves", await findSession(victim.token) === null);
}

async function logoutTests() {
  const client = await clientWithSession("usr-accountant", "biz-kaveri");
  const settings = await client.request("/settings");
  const form = findForm(settings.body, "Sign out");
  if (!form) {
    skip("logout revokes the session", "sign-out form not rendered");
    return;
  }
  const response = await postForm(client, "/settings", hiddenFields(form));
  check("logout redirects to the sign-in page", redirectsTo(response, "/login"), `${response.status} → ${response.location}`);
  check("the session row is deleted on logout", await findSession(client.token) === null);
  const after = await client.request("/settings");
  check("the workspace cannot be opened after logout", redirectsTo(after, "/login"), `${after.status}`);
  const afterApi = await client.request("/api/assistant/summary");
  check("the API cannot be read after logout", afterApi.status === 401, `${afterApi.status}`);
}

async function fixationTests() {
  // A token that existed before sign-in must not survive authentication.
  const planted = sessionFor("usr-viewer", "biz-kaveri");
  const anonymous = makeClient();
  const loginPage = await anonymous.request("/login/password");
  const form = findForm(loginPage.body, 'name="password"');
  if (!form) {
    skip("session fixation", "sign-in form not found");
    return;
  }

  const attacker = makeClient();
  attacker.jar.set("khata_session", planted.token);
  const response = await postForm(attacker, "/login/password", {
    ...hiddenFields(form),
    email: "meera@kaverielectricals.in",
    password: PASSWORD,
    next: "/",
  });

  const newToken = attacker.jar.get("khata_session");
  check("sign-in issues a different token", !!newToken && newToken !== planted.token);
  check("the pre-authentication token is revoked", await findSession(planted.token) === null);
  const session = newToken ? await findSession(newToken) : null;
  check("the new token belongs to the authenticated user", session?.user_id === "usr-meera", session?.user_id);
  check("the promoted session opens the workspace", (await attacker.request("/")).status === 200);

  const stale = makeClient();
  stale.jar.set("khata_session", planted.token);
  const staleHome = await stale.request("/");
  check(
    "the planted token cannot show the workspace on the home page",
    staleHome.status === 200 &&
      staleHome.body.includes("Your books, in order.") &&
      !staleHome.body.includes("Kaveri"),
    `${staleHome.status}`,
  );
  check("the planted token cannot open a workspace page", redirectsTo(await stale.request("/settings"), "/login"));
}

async function concurrentSessionTests() {
  const client = await clientWithSession("usr-meera", "biz-kaveri");
  const pages = await Promise.all(Array.from({ length: 6 }, () => client.request("/")));
  const apis = await Promise.all(Array.from({ length: 4 }, () => client.request("/api/assistant/summary")));
  check(
    "concurrent page reads with one session all succeed",
    pages.every((page) => page.status === 200),
    pages.map((page) => page.status).join(","),
  );
  check(
    "concurrent API reads with one session all succeed",
    apis.every((api) => api.status === 200),
    apis.map((api) => api.status).join(","),
  );
  const totals = new Set(apis.map((api) => JSON.parse(api.body).snapshot.totalMinor));
  check("concurrent reads see one consistent snapshot", totals.size === 1, `${totals.size} distinct`);
  check("the session is still valid afterwards", (await client.request("/")).status === 200);
}

async function passwordRotationTests() {
  const firstDevice = makeClient();
  const login = await loginWith(firstDevice, "arun@kaveri.test", PASSWORD);
  check("the accountant signs in before rotation", !!firstDevice.jar.get("khata_session"), `${login?.status}`);
  if (!firstDevice.jar.get("khata_session")) {
    skip("password rotation", "could not sign in as the accountant");
    return;
  }
  const beforeToken = firstDevice.jar.get("khata_session");
  const secondDevice = await clientWithSession("usr-accountant", "biz-kaveri");

  const settings = await firstDevice.request("/settings");
  const form = findForm(settings.body, 'name="currentPassword"');
  if (!form) {
    skip("password rotation", "change-password form not rendered");
    return;
  }

  const wrongCurrent = await postForm(firstDevice, "/settings", {
    ...hiddenFields(form),
    currentPassword: "not-the-current-password",
    newPassword: ROTATED,
    confirmPassword: ROTATED,
  });
  check(
    "rotation refuses a wrong current password",
    wrongCurrent.status === 200 && !wrongCurrent.body.includes(ROTATED),
    `${wrongCurrent.status}`,
  );
  const stillWorks = makeClient();
  await loginWith(stillWorks, "arun@kaveri.test", PASSWORD);
  check(
    "the refused rotation did not change the password",
    !!stillWorks.jar.get("khata_session"),
  );

  const mismatch = await postForm(firstDevice, "/settings", {
    ...hiddenFields(form),
    currentPassword: PASSWORD,
    newPassword: ROTATED,
    confirmPassword: `${ROTATED}x`,
  });
  check("rotation refuses mismatched confirmation", mismatch.status === 200);

  const rotated = await postForm(firstDevice, "/settings", {
    ...hiddenFields(form),
    currentPassword: PASSWORD,
    newPassword: ROTATED,
    confirmPassword: ROTATED,
  });
  const afterToken = firstDevice.jar.get("khata_session");
  check("rotation succeeds", rotated.status === 200, `${rotated.status}`);
  check("rotation replaces this browser's token", !!afterToken && afterToken !== beforeToken);
  check("rotation revokes the old token", await findSession(beforeToken) === null);
  check("rotation revokes the other device", await findSession(secondDevice.token) === null);
  check(
    "the other device is signed out",
    redirectsTo(await secondDevice.request("/settings"), "/login"),
  );
  check("this browser stays signed in with the new token", (await firstDevice.request("/")).status === 200);
  check("the new password is never echoed", !rotated.body.includes(ROTATED) && !rotated.body.includes("scrypt$"));

  const oldPassword = makeClient();
  await loginWith(oldPassword, "arun@kaveri.test", PASSWORD);
  check("the old password stops working", !oldPassword.jar.get("khata_session"));

  const newPassword = makeClient();
  await loginWith(newPassword, "arun@kaveri.test", ROTATED);
  check("the new password works", !!newPassword.jar.get("khata_session"));
  check("the rotated password can open the workspace", (await newPassword.request("/")).status === 200);

  const stored = await one(`SELECT password_hash FROM users WHERE id = 'usr-accountant'`);
  check("only a salted hash is stored", /^scrypt\$16384\$8\$1\$/.test(stored.password_hash));
  check("the stored record is not the password", !stored.password_hash.includes(ROTATED) && !stored.password_hash.includes(PASSWORD));

  // Restore the fixture so later tests are unaffected.
  await run(`UPDATE users SET password_hash = ? WHERE id = 'usr-accountant'`, [hashPassword(PASSWORD)]);
  await run(`DELETE FROM sessions WHERE user_id = 'usr-accountant'`);
}

async function expiryTests() {
  const client = await clientWithSession("usr-viewer", "biz-kaveri");
  await run(`UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?`, [client.sessionId]);
  const home = await client.request("/");
  check(
    "an expired session lands on the public page, not the workspace",
    home.status === 200 && home.body.includes("Your books, in order.") && !home.body.includes("Kaveri"),
    `${home.status}`,
  );
  check("an expired session cannot open a workspace page", redirectsTo(await client.request("/settings"), "/login"));
  check("an expired session cannot read the API", (await client.request("/api/assistant/summary")).status === 401);
  check("the expired session row is removed on use", await findSession(client.token) === null);
}

/* ------------------------------------------------------------------ */
/* 7. Origin enforcement over HTTP                                     */
/* ------------------------------------------------------------------ */

async function originHttpTests() {
  const anonymous = makeClient();
  const page = await anonymous.request("/login/password");
  const form = findForm(page.body, 'name="password"');
  if (!form) {
    skip("untrusted-origin server action", "sign-in form not found");
    return;
  }

  const fields = hiddenFields(form);
  const evil = makeClient();
  const response = await postForm(
    evil,
    "/login/password",
    { ...fields, email: "meera@kaverielectricals.in", password: PASSWORD, next: "/" },
    "https://evil.example",
  );
  check(
    "a server action from an untrusted origin is refused",
    response.status >= 400 && !evil.jar.get("khata_session"),
    `status ${response.status}`,
  );

  const trusted = makeClient();
  const good = await postForm(
    trusted,
    "/login/password",
    { ...fields, email: "meera@kaverielectricals.in", password: PASSWORD, next: "/" },
    BASE,
  );
  check(
    "the same action from a trusted origin succeeds",
    [302, 303].includes(good.status) && !!trusted.jar.get("khata_session"),
    `status ${good.status}`,
  );
}

async function wildcardStartupTest() {
  const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const logPath = path.join(workDir, "wildcard-server.log");
  const log = fs.openSync(logPath, "w");
  const child = spawn(process.execPath, [nextBin, "start", "-p", String(PORT + 1)], {
    cwd: ROOT,
    env: {
      ...process.env,
      KHATA_DB_PATH: testDbPath,
      KHATA_ALLOWED_ORIGINS: "*.evil-preview.test",
      KHATA_COOKIE_SECURE: "0",
      NEXT_TELEMETRY_DISABLED: "1",
      NODE_ENV: "production",
    },
    stdio: ["ignore", log, log],
  });

  // Next prints its "Ready" banner before it preloads instrumentations, so the
  // meaningful evidence is the refusal in the log and the absence of a served
  // request — not the exit code or the banner.
  await Promise.race([
    new Promise((resolve) => child.on("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 8000)),
  ]);

  const output = fs.readFileSync(logPath, "utf8");
  check(
    "a production server refuses a wildcard origin",
    /refusing to start: KHATA_ALLOWED_ORIGINS contains wildcard/i.test(output),
  );
  check(
    "the refusal stops the server from preparing",
    /Failed to prepare server|Failed to preload entries/i.test(output),
  );
  check("the refusal explains the wildcard problem", /wildcards? (are|is) for development only/i.test(output));

  let served = false;
  try {
    const response = await fetch(`http://127.0.0.1:${PORT + 1}/login`, { signal: AbortSignal.timeout(2500) });
    served = response.status < 500;
  } catch {
    served = false;
  }
  check("the refused server never served a request", served === false);

  if (!child.killed) child.kill("SIGKILL");
}

/* ------------------------------------------------------------------ */
/* 8. Tenant read isolation over HTTP                                  */
/* ------------------------------------------------------------------ */

const FOREIGN_MARKERS = [
  "Second Traders",
  "Second Customer",
  "Second business receipt",
  "Second Supplier",
  "sana@second.test",
  "b-cus-1",
  "b-acc-cash",
];

async function readIsolationHttpTests(client, context) {
  const pages = ["/", "/transactions", "/customers", "/suppliers", "/accounts", "/reports", "/settings"];
  for (const page of pages) {
    const response = await client.request(page);
    const leaked = FOREIGN_MARKERS.filter((marker) => response.body.includes(marker));
    check(
      `${page} exposes nothing from the other business`,
      response.status === 200 && leaked.length === 0,
      leaked.length ? `leaked ${leaked.join(", ")}` : `status ${response.status}`,
    );
  }

  const filtered = await client.request("/transactions?party=b-cus-1");
  check(
    "a foreign party id in the query string returns no rows",
    filtered.status === 200 &&
      !filtered.body.includes("Second Customer") &&
      !filtered.body.includes("Second business receipt"),
    `status ${filtered.status}`,
  );
  const ownFilter = await client.request("/transactions?party=cus-suresh");
  check(
    "the same filter still returns the caller's own rows",
    ownFilter.status === 200 && ownFilter.body.includes("Suresh Kumar"),
  );
  const foreignDate = await client.request(`/transactions?q=${encodeURIComponent("Second business")}`);
  check(
    "searching for the other business's description finds nothing",
    foreignDate.status === 200 && !foreignDate.body.includes("Second business receipt"),
  );

  const guessedTx = await client.request(`/transactions/${newId()}`);
  check("a random transaction id is 404", guessedTx.status === 404, `${guessedTx.status}`);
  const foreignTx = await client.request(`/transactions/${context.secondTxId}`);
  check("the other business's transaction is 404", foreignTx.status === 404, `${foreignTx.status}`);
  const foreignEdit = await client.request(`/transactions/${context.secondTxId}/edit`);
  check("the other business's edit form is 404", foreignEdit.status === 404, `${foreignEdit.status}`);
  const foreignCustomer = await client.request("/customers/b-cus-1");
  check("the other business's customer is 404", foreignCustomer.status === 404, `${foreignCustomer.status}`);
  const foreignSupplier = await client.request("/suppliers/b-sup-1");
  check("the other business's supplier is 404", foreignSupplier.status === 404, `${foreignSupplier.status}`);
  const foreignAccount = await client.request("/accounts/b-acc-cash");
  check("the other business's account is 404", foreignAccount.status === 404, `${foreignAccount.status}`);
  const foreignAttachment = await client.request(`/api/attachments/${context.secondAttachmentId}`);
  check("the other business's attachment is 404", foreignAttachment.status === 404, `${foreignAttachment.status}`);
  const traversalAttachment = await client.request(`/api/attachments/${context.badAttachmentId}`);
  check(
    "an attachment whose stored name escapes its directory is 404",
    traversalAttachment.status === 404,
    `${traversalAttachment.status}`,
  );

  const summary = await client.request("/api/assistant/summary");
  const snapshot = JSON.parse(summary.body).snapshot;
  const own = await getDashboard("biz-kaveri", TZ);
  check(
    "the assistant summary matches the caller's own dashboard",
    summary.status === 200 &&
      snapshot.received === own.received &&
      snapshot.paid === own.paid &&
      snapshot.receivable === own.receivable &&
      snapshot.payable === own.payable &&
      snapshot.totalMinor === own.totalMinor &&
      snapshot.monthEntries === own.monthEntries,
    JSON.stringify({
      snapshot: [snapshot.received, snapshot.totalMinor, snapshot.monthEntries],
      own: [own.received, own.totalMinor, own.monthEntries],
    }),
  );

  const settings = await client.request("/settings");
  check(
    "settings lists only this business's members",
    settings.body.includes("Meera Raghavan") && !settings.body.includes("Sana Iqbal"),
  );
}

/* ------------------------------------------------------------------ */
/* 9. Upload isolation over HTTP                                       */
/* ------------------------------------------------------------------ */

async function uploadHttpTests(client, context) {
  const second = await clientWithSession("usr-second", "biz-second");
  const foreign = await second.request(`/api/attachments/${context.secondAttachmentId}`);
  check(
    "an owner can download their own attachment",
    foreign.status === 200 && /image\/png/.test(foreign.contentType || ""),
    `${foreign.status} ${foreign.contentType}`,
  );
  check("downloads are marked nosniff", foreign.headers.get("x-content-type-options") === "nosniff");
  check("downloads are not cached", /no-store/.test(foreign.headers.get("cache-control") || ""));
  check("downloads are sandboxed", /sandbox/.test(foreign.headers.get("content-security-policy") || ""));

  const txId = context.kaveriTxId;
  const detail = await client.request(`/transactions/${txId}`);
  const form = findForm(detail.body, 'name="file"');
  if (!form) {
    skip("upload through the transaction form", "attach form not found");
    return;
  }
  const fields = hiddenFields(form);
  const countAttachments = async () =>
    Number(
      (await one(`SELECT COUNT(*) AS n FROM attachments WHERE business_id = 'biz-kaveri' AND transaction_id = ?`, [txId])).n,
    );

  const before = await countAttachments();
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  body.append("id", txId);
  body.append("file", new Blob([pngBytes()], { type: "image/png" }), "proof.png");
  const upload = await client.request(`/transactions/${txId}`, {
    method: "POST",
    headers: { Origin: BASE },
    body,
  });
  const after = await countAttachments();
  check("a genuine image upload is stored", after === before + 1, `${before} → ${after}, status ${upload.status}`);

  const row = await one(
    `SELECT id, stored_name, mime, filename FROM attachments
     WHERE business_id = 'biz-kaveri' AND transaction_id = ? ORDER BY created_at DESC LIMIT 1`,
    [txId],
  );
  check("the stored mime is the sniffed one", row?.mime === "image/png", row?.mime);
  check(
    "the file is written inside this business's directory",
    !!row && fs.existsSync(path.join(uploadRoot(), "biz-kaveri", row.stored_name)),
    row?.stored_name,
  );

  const disguised = new FormData();
  for (const [key, value] of Object.entries(fields)) disguised.append(key, value);
  disguised.append("id", txId);
  disguised.append(
    "file",
    new Blob([Buffer.from("<html><script>alert(1)</script></html>")], { type: "image/png" }),
    "invoice.png",
  );
  await client.request(`/transactions/${txId}`, {
    method: "POST",
    headers: { Origin: BASE },
    body: disguised,
  });
  check("an HTML file disguised as a PNG is not stored", (await countAttachments()) === after);

  if (row) {
    const ownDownload = await client.request(`/api/attachments/${row.id}`);
    check(
      "the owning business can download the new file",
      ownDownload.status === 200 && /image\/png/.test(ownDownload.contentType || ""),
      `${ownDownload.status}`,
    );
    const foreignDownload = await second.request(`/api/attachments/${row.id}`);
    check(
      "the other business cannot download it by id",
      foreignDownload.status === 404,
      `${foreignDownload.status}`,
    );
  }
}

/* ------------------------------------------------------------------ */
/* 10. Server log hygiene                                              */
/* ------------------------------------------------------------------ */

function logHygieneTests() {
  if (!serverLogPath || !fs.existsSync(serverLogPath)) {
    skip("server log hygiene", "no server log captured");
    return;
  }
  const output = fs.readFileSync(serverLogPath, "utf8");
  check("the server log does not contain a password hash", !output.includes("scrypt$"));
  check("the server log does not contain the plaintext password", !output.includes(PASSWORD) && !output.includes(ROTATED));
  const tokenLeak = issuedTokens.find((token) => {
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    return output.includes(token) || output.includes(hash);
  });
  check("the server log does not contain a session token or its hash", !tokenLeak);
  check("the server log does not contain a cookie header value", !/khata_session=[A-Za-z0-9_-]{10,}/.test(output));
}

/* ------------------------------------------------------------------ */
/* Main                                                               */
/* ------------------------------------------------------------------ */

async function main() {
  console.log("\nKhata security closure and regression checks");
  console.log("=".repeat(64));
  console.log(`Database copy: ${testDbPath}`);
  console.log(`Upload directory: ${uploadDir}`);

  let context;
  try {
    context = await seedFixtures();
  } catch (error) {
    console.error("Fixture setup failed:", error);
    process.exit(2);
  }

  console.log("\n— Trusted origins");
  originPolicyTests();

  console.log("\n— Session cookie policy");
  cookiePolicyTests();

  console.log("\n— Read isolation (module)");
  await readIsolationTests(context);

  console.log("\n— Upload validation");
  uploadValidationTests(context);

  console.log("\n— HTTP");
  try {
    await startServer();
    record("the production server started with an exact origin", "pass", `127.0.0.1:${PORT}`);

    await cookieFlagTests();
    await revocationTests();
    await logoutTests();
    await fixationTests();
    await expiryTests();
    await concurrentSessionTests();
    await passwordRotationTests();

    const meera = await clientWithSession("usr-meera", "biz-kaveri");
    await credentialExposureTests(meera);
    await readIsolationHttpTests(meera, context);
    await uploadHttpTests(meera, context);
    await originHttpTests();
  } catch (error) {
    record("HTTP checks completed", "fail", String(error && error.stack ? error.stack : error).slice(0, 800));
  }
  stopServer();

  console.log("\n— Production startup refusal");
  try {
    await wildcardStartupTest();
  } catch (error) {
    record("wildcard startup check ran", "fail", String(error).slice(0, 400));
  }

  console.log("\n— Log hygiene");
  logHygieneTests();

  console.log("\n— Structural guarantees");
  const triggers = Number(
    (await one(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_%tenant%'`)).n,
  );
  check("tenant integrity triggers are installed", triggers >= 13, `${triggers}`);
  const hash = (await one(`SELECT password_hash FROM users WHERE id = 'usr-meera'`))?.password_hash ?? "";
  check("passwords are stored as salted scrypt records", /^scrypt\$/.test(hash));
  const ledgerTotals = await one(
    `SELECT COALESCE(SUM(debit_minor),0) AS d, COALESCE(SUM(credit_minor),0) AS c FROM journal_lines`,
  );
  check("the ledger still balances", Number(ledgerTotals.d) === Number(ledgerTotals.c));

  const failures = results.filter((result) => result.status === "fail");
  const skipped = results.filter((result) => result.status === "skip");
  console.log("\n" + "=".repeat(64));
  console.log(
    `${results.length - failures.length - skipped.length} passed · ${failures.length} failed · ${skipped.length} skipped`,
  );
  if (failures.length) {
    console.log("\nFailures:");
    for (const failure of failures) console.log(`  - ${failure.name}: ${failure.detail ?? ""}`);
  }
  if (skipped.length) {
    console.log("\nSkipped:");
    for (const item of skipped) console.log(`  - ${item.name}: ${item.detail ?? ""}`);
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
