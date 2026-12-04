/**
 * Khata — legal pages, CSV export and deletion-request regression.
 *
 * Runs against a disposable copy of the ledger on its own port, so the working
 * database, the local dev server and the published preview are never touched.
 *
 *   1. /privacy and /terms are public, set no cookie and leak no tenant data.
 *   2. /api/export refuses anonymous callers and never crosses a tenant.
 *   3. A CSV export matches the authenticated business row for row and keeps
 *      debits equal to credits.
 *   4. A deletion request is owner-only, needs the typed confirmation, writes
 *      exactly one audit row, never deletes financial data, and is rate-limited.
 *
 *   node qa/legal-export-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const { ROOT } = require("./lib/ts-hook.cjs");

const PORT = 3102;
const BASE = `http://127.0.0.1:${PORT}`;
const SOURCE_DB = path.join(ROOT, "data", "ledger.db");
const BIZ = "biz-kaveri";
const OWNER = "usr-meera";
const ACCOUNTANT = "qa-legal-accountant";

if (!fs.existsSync(SOURCE_DB)) {
  console.error(`No ledger at ${SOURCE_DB}; start the app once to seed it.`);
  process.exit(2);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-legal-"));
const testDbPath = path.join(workDir, "ledger.db");
const uploadDir = path.join(workDir, "uploads");
fs.copyFileSync(SOURCE_DB, testDbPath);
fs.mkdirSync(uploadDir, { recursive: true });

process.env.KHATA_DB_PATH = testDbPath;
process.env.KHATA_UPLOAD_DIR = uploadDir;
process.env.KHATA_COOKIE_SECURE = "0";
process.env.NEXT_TELEMETRY_DISABLED = "1";

const { all, newId, one, run } = require(path.join(ROOT, "src/lib/db/index.ts"));
const { createSession } = require(path.join(ROOT, "src/lib/auth/session-store.ts"));

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: !!condition, detail });
  console.log(`  ${condition ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/* ---- HTTP client -------------------------------------------------------- */
function makeClient() {
  const jar = new Map();
  return {
    jar,
    cookieHeader() {
      return [...jar.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
    },
    store(response) {
      const cookies =
        typeof response.headers.getSetCookie === "function"
          ? response.headers.getSetCookie()
          : [response.headers.get("set-cookie")].filter(Boolean);
      for (const cookie of cookies) {
        const pair = cookie.split(";")[0];
        const index = pair.indexOf("=");
        if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1));
      }
    },
    async request(urlPath, init = {}) {
      const headers = { ...(init.headers || {}) };
      const cookie = this.cookieHeader();
      if (cookie) headers.Cookie = cookie;
      const response = await fetch(`${BASE}${urlPath}`, { ...init, headers, redirect: "manual" });
      this.store(response);
      const body = await response.text();
      return {
        status: response.status,
        location: response.headers.get("location"),
        body,
        headers: response.headers,
        setCookie: response.headers.getSetCookie?.() ?? [],
      };
    },
  };
}

function decode(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function findForm(html, marker) {
  for (const chunk of html.split(/<form\b/i).slice(1)) {
    const end = chunk.indexOf("</form>");
    const body = end >= 0 ? chunk.slice(0, end) : chunk;
    if (body.includes(marker)) return body;
  }
  return null;
}

function hiddenFields(form) {
  const fields = {};
  const pattern = /<input\b[^>]*>/gi;
  let match;
  while ((match = pattern.exec(form))) {
    const attrs = {};
    const attrPattern = /([A-Za-z_:$][\w:.$-]*)\s*=\s*"([^"]*)"/g;
    let attr;
    while ((attr = attrPattern.exec(match[0]))) attrs[attr[1]] = decode(attr[2]);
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

async function clientWithSession(userId, businessId) {
  const session = await createSession(userId, businessId, { ip: "127.0.0.1" });
  const client = makeClient();
  client.jar.set("khata_session", session.token);
  return client;
}

/* ---- CSV ---------------------------------------------------------------- */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((entry) => entry.length > 1 || entry[0] !== "");
}

const paise = (value) => Math.round(Number(value) * 100);

/* ---- server ------------------------------------------------------------- */
let server = null;

async function startServer() {
  const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const logPath = path.join(workDir, "server.log");
  const log = fs.openSync(logPath, "w");
  server = spawn(process.execPath, [nextBin, "start", "-p", String(PORT)], {
    cwd: ROOT,
    env: {
      ...process.env,
      KHATA_DB_PATH: testDbPath,
      KHATA_UPLOAD_DIR: uploadDir,
      KHATA_COOKIE_SECURE: "0",
      KHATA_ALLOWED_ORIGINS: BASE,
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
  throw new Error(`server did not start:\n${fs.readFileSync(logPath, "utf8").slice(-2000)}`);
}

function stopServer() {
  if (!server) return;
  try { server.kill("SIGTERM"); } catch { /* gone */ }
  server = null;
}

/* ---- main --------------------------------------------------------------- */
async function main() {
  console.log("\nKhata legal, export and deletion regression");
  console.log("=".repeat(64));
  console.log(`Database copy: ${testDbPath}`);

  const business = await one(`SELECT name FROM business WHERE id = ?`, [BIZ]);
  const expected = await one(
    `SELECT
       (SELECT COUNT(*) FROM transactions WHERE business_id = ?) AS tx,
       (SELECT COUNT(*) FROM journal_lines WHERE business_id = ?) AS lines,
       (SELECT COALESCE(SUM(debit_minor),0) FROM journal_lines WHERE business_id = ?) AS debit,
       (SELECT COALESCE(SUM(credit_minor),0) FROM journal_lines WHERE business_id = ?) AS credit`,
    [BIZ, BIZ, BIZ, BIZ],
  );
  const refs = new Set(
    (await all(`SELECT ref FROM transactions WHERE business_id = ?`, [BIZ])).map((row) => row.ref),
  );
  // A disposable second member, so the owner-only rule is exercised against a
  // real accountant account in the copy rather than a fabricated session.
  const at = new Date().toISOString();
  await run(
    `INSERT INTO users (id, name, email, role, password_hash, created_at) VALUES (?, ?, ?, 'member', NULL, ?)`,
    [ACCOUNTANT, "QA Accountant", "qa-accountant@example.test", at],
  );
  await run(
    `INSERT INTO business_members (id, business_id, user_id, role, created_at) VALUES (?, ?, ?, 'accountant', ?)`,
    [newId(), BIZ, ACCOUNTANT, at],
  );

  const auditBefore = await one(
    `SELECT COUNT(*) AS n FROM audit_events WHERE business_id = ? AND entity_type = 'data_request'`,
    [BIZ],
  );

  await startServer();

  /* 1 — public legal pages */
  console.log("\n— Public legal pages");
  const anonymous = makeClient();
  const privacy = await anonymous.request("/privacy");
  check("GET /privacy is public", privacy.status === 200, `status ${privacy.status}`);
  check("GET /privacy sets no cookie", privacy.setCookie.length === 0, privacy.setCookie.join("; "));
  check("GET /privacy renders the policy", privacy.body.includes("Privacy Policy"));
  check("GET /privacy leaks no workspace name", !privacy.body.includes(business.name));
  check("GET /privacy reads no ledger row", !privacy.body.includes("TXN-"));

  const terms = await anonymous.request("/terms");
  check("GET /terms is public", terms.status === 200, `status ${terms.status}`);
  check("GET /terms sets no cookie", terms.setCookie.length === 0, terms.setCookie.join("; "));
  check("GET /terms renders the terms", terms.body.includes("Terms of Service"));
  check("GET /terms leaks no workspace name", !terms.body.includes(business.name));

  /* 2 — export authorisation */
  console.log("\n— CSV export");
  const anonEntries = await anonymous.request("/api/export?dataset=transactions");
  check("anonymous entry export is 401", anonEntries.status === 401, `status ${anonEntries.status}`);
  check("the 401 says nothing about the ledger", !anonEntries.body.includes("TXN-"));
  const anonLines = await anonymous.request("/api/export?dataset=lines");
  check("anonymous journal export is 401", anonLines.status === 401, `status ${anonLines.status}`);

  const viewer = await clientWithSession(OWNER, BIZ);
  const entries = await viewer.request("/api/export?dataset=transactions");
  check("a signed-in reader can export entries", entries.status === 200, `status ${entries.status}`);
  check(
    "the export is a download",
    /attachment/.test(entries.headers.get("content-disposition") || ""),
    entries.headers.get("content-disposition") || "(none)",
  );
  check("the export is never cached", /no-store/.test(entries.headers.get("cache-control") || ""));
  check("the export is sniff-proof", entries.headers.get("x-content-type-options") === "nosniff");

  const entryRows = parseCsv(entries.body);
  check(
    "the entry export has one header and every entry",
    entryRows.length === expected.tx + 1,
    `${entryRows.length - 1} vs ${expected.tx}`,
  );
  const exportedRefs = new Set(entryRows.slice(1).map((row) => row[0]));
  check(
    "every exported entry belongs to the signed-in business",
    exportedRefs.size === refs.size && [...exportedRefs].every((ref) => refs.has(ref)),
    `${exportedRefs.size} refs`,
  );

  const lines = await viewer.request("/api/export?dataset=lines");
  check("a signed-in reader can export journal lines", lines.status === 200, `status ${lines.status}`);
  const lineRows = parseCsv(lines.body);
  check(
    "the journal export has one header and every line",
    lineRows.length === expected.lines + 1,
    `${lineRows.length - 1} vs ${expected.lines}`,
  );
  const lineDebit = lineRows.slice(1).reduce((sum, row) => sum + paise(row[5] || 0), 0);
  const lineCredit = lineRows.slice(1).reduce((sum, row) => sum + paise(row[6] || 0), 0);
  check(
    "the exported journal balances to the ledger",
    lineDebit === Number(expected.debit) && lineCredit === Number(expected.credit) && lineDebit === lineCredit,
    `${lineDebit} / ${lineCredit}`,
  );

  const tampered = await viewer.request("/api/export?dataset=transactions&businessId=biz-second");
  check(
    "a tampered businessId is ignored",
    tampered.status === 200 && parseCsv(tampered.body).length === expected.tx + 1,
    `status ${tampered.status}`,
  );

  /* 3 — deletion request */
  console.log("\n— Deletion request");
  const accountant = await clientWithSession(ACCOUNTANT, BIZ);
  const accountantSettings = await accountant.request("/settings");
  check(
    "a non-owner is not offered the deletion form",
    accountantSettings.status === 200 && !findForm(accountantSettings.body, 'name="confirm"'),
    `status ${accountantSettings.status}`,
  );

  const owner = await clientWithSession(OWNER, BIZ);
  const settings = await owner.request("/settings");
  const deletionForm = findForm(settings.body, 'name="confirm"');
  check("the owner is offered the deletion request form", !!deletionForm);
  const fields = deletionForm ? hiddenFields(deletionForm) : {};

  const beforeTx = await one(`SELECT COUNT(*) AS n FROM transactions WHERE business_id = ?`, [BIZ]);
  const beforeLines = await one(`SELECT COUNT(*) AS n FROM journal_lines WHERE business_id = ?`, [BIZ]);
  const beforeTotals = await one(
    `SELECT COALESCE(SUM(debit_minor),0) AS d, COALESCE(SUM(credit_minor),0) AS c
     FROM journal_lines WHERE business_id = ?`,
    [BIZ],
  );

  const wrongConfirm = await postForm(owner, "/settings", {
    ...fields,
    scope: "records",
    note: "regression",
    confirm: "DELET",
    acknowledge: "on",
  });
  const afterWrong = await one(
    `SELECT COUNT(*) AS n FROM audit_events WHERE business_id = ? AND entity_type = 'data_request'`,
    [BIZ],
  );
  check(
    "a mistyped confirmation records nothing",
    wrongConfirm.status < 500 && afterWrong.n === auditBefore.n,
    `status ${wrongConfirm.status}, ${auditBefore.n} → ${afterWrong.n}`,
  );

  const noAck = await postForm(owner, "/settings", {
    ...fields,
    scope: "records",
    note: "regression",
    confirm: "DELETE",
  });
  const afterNoAck = await one(
    `SELECT COUNT(*) AS n FROM audit_events WHERE business_id = ? AND entity_type = 'data_request'`,
    [BIZ],
  );
  check(
    "an unacknowledged request records nothing",
    noAck.status < 500 && afterNoAck.n === auditBefore.n,
    `status ${noAck.status}, ${auditBefore.n} → ${afterNoAck.n}`,
  );

  const nonOwner = await postForm(accountant, "/settings", {
    ...fields,
    scope: "both",
    note: "regression escalation",
    confirm: "DELETE",
    acknowledge: "on",
  });
  const afterNonOwner = await one(
    `SELECT COUNT(*) AS n FROM audit_events WHERE business_id = ? AND entity_type = 'data_request'`,
    [BIZ],
  );
  check(
    "a non-owner cannot record a deletion request",
    nonOwner.status < 500 && afterNonOwner.n === auditBefore.n,
    `status ${nonOwner.status}, ${auditBefore.n} → ${afterNonOwner.n}`,
  );

  const accepted = await postForm(owner, "/settings", {
    ...fields,
    scope: "records",
    note: "regression: close the records",
    confirm: "DELETE",
    acknowledge: "on",
  });
  const requestRow = await one(
    `SELECT action, actor, detail_json FROM audit_events
     WHERE business_id = ? AND entity_type = 'data_request' AND action = 'deletion_requested'
     ORDER BY created_at DESC LIMIT 1`,
    [BIZ],
  );
  check("an owner request is recorded", accepted.status < 500 && !!requestRow, `status ${accepted.status}`);
  const detail = requestRow ? JSON.parse(requestRow.detail_json) : {};
  check("the request records its scope", detail.scope === "records", JSON.stringify(detail.scope));
  check("the request records the owner as actor", requestRow?.actor === OWNER, String(requestRow?.actor));

  const duplicate = await postForm(owner, "/settings", {
    ...fields,
    scope: "account",
    note: "duplicate",
    confirm: "DELETE",
    acknowledge: "on",
  });
  const afterDuplicate = await one(
    `SELECT COUNT(*) AS n FROM audit_events WHERE business_id = ? AND entity_type = 'data_request'`,
    [BIZ],
  );
  check(
    "a second request within a day is refused",
    duplicate.status < 500 && afterDuplicate.n === auditBefore.n + 1,
    `status ${duplicate.status}, ${auditBefore.n + 1} → ${afterDuplicate.n}`,
  );

  const afterTx = await one(`SELECT COUNT(*) AS n FROM transactions WHERE business_id = ?`, [BIZ]);
  const afterLines = await one(`SELECT COUNT(*) AS n FROM journal_lines WHERE business_id = ?`, [BIZ]);
  const afterTotals = await one(
    `SELECT COALESCE(SUM(debit_minor),0) AS d, COALESCE(SUM(credit_minor),0) AS c
     FROM journal_lines WHERE business_id = ?`,
    [BIZ],
  );
  check(
    "a deletion request deletes no transaction",
    afterTx.n === beforeTx.n,
    `${beforeTx.n} → ${afterTx.n}`,
  );
  check(
    "a deletion request deletes no journal line",
    afterLines.n === beforeLines.n,
    `${beforeLines.n} → ${afterLines.n}`,
  );
  check(
    "the ledger still balances after the request",
    afterTotals.d === beforeTotals.d && afterTotals.c === beforeTotals.c && afterTotals.d === afterTotals.c,
    `${afterTotals.d} / ${afterTotals.c}`,
  );

  /* summary */
  const failures = results.filter((result) => !result.ok);
  console.log("\n" + "=".repeat(64));
  console.log(`${results.length - failures.length} passed · ${failures.length} failed`);
  console.log(`Disposable database: ${testDbPath}`);
  if (failures.length) {
    console.log("\nFailures:");
    for (const failure of failures) console.log(`  - ${failure.name}: ${failure.detail ?? ""}`);
  }
  return failures.length ? 1 : 0;
}

process.on("exit", stopServer);
process.on("SIGINT", () => { stopServer(); process.exit(130); });

main()
  .then((code) => { stopServer(); process.exit(code); })
  .catch((error) => {
    console.error(error);
    stopServer();
    process.exit(2);
  });
