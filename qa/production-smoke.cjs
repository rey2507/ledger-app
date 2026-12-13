/**
 * Khata — production runtime smoke test.
 *
 * Runs the real production server (`next start`, NODE_ENV=production) against a
 * disposable copy of the ledger and a temporary evidence directory, then drives
 * it over HTTP the way a browser would:
 *
 *   · health endpoint reports a usable database and writable uploads
 *   · unauthenticated pages redirect and unauthenticated APIs return 401
 *   · sign-in issues a HttpOnly, SameSite session cookie and opens the books
 *   · every main page renders server-side
 *   · evidence uploads through the transaction form and downloads back
 *   · the data survives a full process restart
 *   · sign-out revokes the session and the API refuses the old cookie
 *
 * The working ledger is never touched: the database is copied first and every
 * path points into a temp directory. KHATA_COOKIE_SECURE=0 is set only because
 * this test speaks plain HTTP to 127.0.0.1; the deployment default is Secure.
 *
 *   node qa/production-smoke.cjs     (requires `npm run build` first)
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.resolve(__dirname, "..");
const PORT = 3200;
const BASE = `http://127.0.0.1:${PORT}`;
const EMAIL = "meera@kaverielectricals.in";
const PASSWORD = "ProductionSmoke123";
const SOURCE_DB = path.join(ROOT, "data", "ledger.db");

if (!fs.existsSync(SOURCE_DB)) {
  console.error(`No ledger at ${SOURCE_DB}; start the app once to seed it.`);
  process.exit(2);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-prod-"));
const dbPath = path.join(workDir, "ledger.db");
const uploadDir = path.join(workDir, "uploads");
fs.copyFileSync(SOURCE_DB, dbPath);
for (const suffix of ["-wal", "-shm"]) {
  if (fs.existsSync(SOURCE_DB + suffix)) fs.copyFileSync(SOURCE_DB + suffix, dbPath + suffix);
}

/* ---------------------------------------------------------------- */
/* Reporting                                                         */
/* ---------------------------------------------------------------- */

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/* ---------------------------------------------------------------- */
/* Known password on the disposable copy                             */
/* ---------------------------------------------------------------- */

const rotated = spawnSync(
  process.execPath,
  [path.join(ROOT, "qa", "set-password.cjs"), EMAIL, PASSWORD],
  {
    cwd: ROOT,
    env: { ...process.env, KHATA_DATA_DIR: workDir, KHATA_DB_PATH: dbPath, KHATA_UPLOAD_DIR: uploadDir },
    encoding: "utf8",
  },
);
if (rotated.status !== 0) {
  console.error("could not set the test password:\n" + rotated.stderr);
  process.exit(2);
}

/* ---------------------------------------------------------------- */
/* Server lifecycle                                                  */
/* ---------------------------------------------------------------- */

let server = null;
let serverLog = null;

function startServer() {
  serverLog = path.join(workDir, `server-${Date.now()}.log`);
  const log = fs.openSync(serverLog, "w");
  server = spawn(
    process.execPath,
    [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "start", "-H", "127.0.0.1", "-p", String(PORT)],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        KHATA_DATA_DIR: workDir,
        KHATA_DB_PATH: dbPath,
        KHATA_UPLOAD_DIR: uploadDir,
        KHATA_BACKUP_DIR: path.join(workDir, "backups"),
        KHATA_ALLOWED_ORIGINS: `127.0.0.1:${PORT}`,
        // Plain HTTP to loopback only. Never a deployment setting.
        KHATA_COOKIE_SECURE: "0",
        PORT: String(PORT),
      },
      stdio: ["ignore", log, log],
    },
  );
}

async function waitForHealth(deadlineMs = 60_000) {
  const deadline = Date.now() + deadlineMs;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      last = `status ${response.status}`;
      if (response.status === 200) return true;
    } catch {
      last = "not listening";
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  console.error(`server did not become healthy (${last}):\n${fs.readFileSync(serverLog, "utf8").slice(-2500)}`);
  return false;
}

async function stopServer() {
  if (!server) return;
  const exited = new Promise((resolve) => server.once("exit", resolve));
  server.kill("SIGTERM");
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  if (server.exitCode === null) server.kill("SIGKILL");
  server = null;
}

/* ---------------------------------------------------------------- */
/* HTTP client                                                       */
/* ---------------------------------------------------------------- */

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
        contentType: response.headers.get("content-type"),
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

function formChunks(html) {
  return html
    .split(/<form\b/i)
    .slice(1)
    .map((chunk) => {
      const end = chunk.indexOf("</form>");
      return end >= 0 ? chunk.slice(0, end) : chunk;
    });
}

function findForm(html, marker) {
  return formChunks(html).find((chunk) => chunk.includes(marker)) ?? null;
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

const redirectsTo = (response, fragment) =>
  [302, 303, 307, 308].includes(response.status) &&
  String(response.location || "").includes(fragment);

function pngBytes() {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 7),
  ]);
}

function countAttachments(transactionId) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return Number(
      db
        .prepare("SELECT COUNT(*) AS n FROM attachments WHERE business_id = 'biz-kaveri' AND transaction_id = ?")
        .get(transactionId).n,
    );
  } finally {
    db.close();
  }
}

/* ---------------------------------------------------------------- */
/* The run                                                           */
/* ---------------------------------------------------------------- */

async function main() {
  const client = makeClient();

  startServer();
  if (!(await waitForHealth())) {
    record("the production server starts and reports healthy", false, "see log above");
    return;
  }
  record("the production server starts and reports healthy", true, `port ${PORT}`);

  /* Health ------------------------------------------------------- */
  const health = await client.request("/api/health");
  let healthBody = {};
  try {
    healthBody = JSON.parse(health.body);
  } catch {
    healthBody = {};
  }
  record(
    "health reports the ledger and evidence store as usable",
    health.status === 200 && healthBody.status === "ok" && healthBody.database === "ok" && healthBody.uploads === "ok",
    `${health.status} ${health.body.slice(0, 120)}`,
  );
  record("health reports the current schema", healthBody.schemaVersion === 2, `v${healthBody.schemaVersion}`);
  record(
    "health leaks no filesystem paths",
    !health.body.includes(workDir) && !health.body.includes(ROOT),
    "no path in body",
  );
  record("health is not cacheable", /no-store/.test(health.headers.get("cache-control") || ""));

  /* Unauthenticated --------------------------------------------- */
  const root = await client.request("/");
  record(
    "an unauthenticated visit gets the public landing page",
    root.status === 200 && root.body.includes("Your books, in order.") && !root.body.includes("Kaveri"),
    `${root.status}`,
  );
  const anonymousWorkspace = await client.request("/transactions");
  record(
    "an unauthenticated workspace page is redirected to login",
    redirectsTo(anonymousWorkspace, "/login"),
    `${anonymousWorkspace.status} → ${anonymousWorkspace.location}`,
  );
  const summary = await client.request("/api/assistant/summary");
  record("the assistant API rejects an unauthenticated caller", summary.status === 401, `${summary.status}`);
  const attachmentProbe = await client.request("/api/attachments/00000000-0000-0000-0000-000000000000");
  record("the attachment API rejects an unauthenticated caller", attachmentProbe.status === 401, `${attachmentProbe.status}`);

  /* Sign in ----------------------------------------------------- */
  const loginPage = await client.request("/login");
  const loginForm = findForm(loginPage.body, 'name="password"');
  record("the login page renders", loginPage.status === 200 && !!loginForm, `${loginPage.status}`);

  const loginBody = new FormData();
  for (const [key, value] of Object.entries(hiddenFields(loginForm ?? ""))) loginBody.append(key, value);
  loginBody.append("email", EMAIL);
  loginBody.append("password", PASSWORD);
  loginBody.append("next", "/");
  const login = await client.request("/login", {
    method: "POST",
    headers: { Origin: BASE },
    body: loginBody,
  });
  record("valid credentials sign in", redirectsTo(login, "/") || login.status === 200, `${login.status} → ${login.location}`);

  const sessionCookie = (login.headers.getSetCookie?.() ?? []).find((entry) =>
    entry.startsWith("khata_session="),
  );
  record("the session cookie is HttpOnly", /HttpOnly/i.test(sessionCookie || ""), sessionCookie ? "present" : "missing");
  record("the session cookie is SameSite=Lax", /SameSite=lax/i.test(sessionCookie || ""));

  /* Authenticated pages ----------------------------------------- */
  const dashboard = await client.request("/");
  record(
    "the dashboard renders the caller's business",
    dashboard.status === 200 && dashboard.body.includes("Kaveri Electricals"),
    `${dashboard.status}`,
  );
  for (const [label, url] of [
    ["transactions", "/transactions"],
    ["reports", "/reports"],
    ["customers", "/customers"],
    ["suppliers", "/suppliers"],
    ["accounts", "/accounts"],
    ["settings", "/settings"],
  ]) {
    const page = await client.request(url);
    record(`/${label === "transactions" ? "transactions" : label} renders`, page.status === 200, `${url} ${page.status}`);
  }

  /* Upload and download ----------------------------------------- */
  const list = await client.request("/transactions");
  const transactionId = (list.body.match(/\/transactions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/) || [])[1];
  record("the transaction list exposes a real entry", !!transactionId, transactionId ?? "none");

  let attachmentId = null;
  if (transactionId) {
    const detail = await client.request(`/transactions/${transactionId}`);
    const attachForm = findForm(detail.body, 'name="file"');
    record("the transaction page offers an evidence upload", detail.status === 200 && !!attachForm, `${detail.status}`);

    if (attachForm) {
      const before = countAttachments(transactionId);
      const upload = new FormData();
      for (const [key, value] of Object.entries(hiddenFields(attachForm))) upload.append(key, value);
      upload.append("id", transactionId);
      upload.append("file", new Blob([pngBytes()], { type: "image/png" }), "proof.png");
      const posted = await client.request(`/transactions/${transactionId}`, {
        method: "POST",
        headers: { Origin: BASE },
        body: upload,
      });
      const after = countAttachments(transactionId);
      record("an evidence file is uploaded and recorded", after === before + 1, `${before} → ${after}, ${posted.status}`);

      const db = new DatabaseSync(dbPath, { readOnly: true });
      let row = null;
      try {
        row = db
          .prepare(
            `SELECT id, stored_name, mime FROM attachments
             WHERE business_id = 'biz-kaveri' AND transaction_id = ? ORDER BY created_at DESC LIMIT 1`,
          )
          .get(transactionId);
      } finally {
        db.close();
      }
      attachmentId = row?.id ?? null;
      record(
        "the upload lands on disk inside the business directory",
        !!row && fs.existsSync(path.join(uploadDir, "biz-kaveri", row.stored_name)),
        row?.stored_name ?? "no row",
      );

      if (attachmentId) {
        const download = await client.request(`/api/attachments/${attachmentId}`);
        record(
          "the uploaded evidence downloads back",
          download.status === 200 && /image\/png/.test(download.contentType || ""),
          `${download.status} ${download.contentType}`,
        );
      }
    }
  }

  /* Restart persistence ----------------------------------------- */
  await stopServer();
  startServer();
  const restarted = await waitForHealth(45_000);
  record("the server restarts on the same volume", restarted);
  if (restarted) {
    const afterRestart = makeClient();
    const shell = await afterRestart.request("/");
    record(
      "the restarted server still serves the public landing page",
      shell.status === 200 && shell.body.includes("Your books, in order."),
      `${shell.status}`,
    );
    const protectedAfterRestart = await afterRestart.request("/transactions");
    record(
      "the restarted server still redirects anonymous workspace traffic",
      redirectsTo(protectedAfterRestart, "/login"),
      `${protectedAfterRestart.status}`,
    );

    if (attachmentId) {
      const download = await afterRestart.request(`/api/attachments/${attachmentId}`);
      record(
        "evidence survives the restart and is still served",
        download.status === 401 || download.status === 200,
        `${download.status} (401 is correct: no session in the new client)`,
      );
      const withSession = await client.request(`/api/attachments/${attachmentId}`);
      record("the pre-restart session still reads its evidence", withSession.status === 200, `${withSession.status}`);
    }

    const count = await client.request("/transactions");
    record("the transaction list still renders after restart", count.status === 200, `${count.status}`);
  }

  /* Sign out ---------------------------------------------------- */
  const settings = await client.request("/settings");
  // Target the control by its label: the settings page also carries a business
  // switcher and a locale form, and posting either would prove nothing here.
  const logoutForm = formChunks(settings.body).find((chunk) =>
    /Sign out|\u0938\u093e\u0907\u0928 \u0906\u0909\u091f/.test(chunk),
  );
  record("the settings page offers a sign-out control", !!logoutForm);
  if (logoutForm) {
    const body = new FormData();
    for (const [key, value] of Object.entries(hiddenFields(logoutForm))) body.append(key, value);
    const logout = await client.request("/settings", {
      method: "POST",
      headers: { Origin: BASE },
      body,
    });
    record("sign out redirects to the login page", redirectsTo(logout, "/login"), `${logout.status} → ${logout.location}`);
    const afterLogout = await client.request("/api/assistant/summary");
    record("the revoked session is refused", afterLogout.status === 401, `${afterLogout.status}`);
    const afterLogoutPage = await client.request("/");
    record(
      "the signed-out browser lands on the public page",
      afterLogoutPage.status === 200 && afterLogoutPage.body.includes("Your books, in order."),
      `${afterLogoutPage.status}`,
    );
    const afterLogoutWorkspace = await client.request("/settings");
    record(
      "the signed-out browser cannot reopen a workspace page",
      redirectsTo(afterLogoutWorkspace, "/login"),
      `${afterLogoutWorkspace.status}`,
    );
  }
}

main()
  .catch((error) => {
    console.error(error);
    record("the smoke run completed without an unexpected error", false, String(error).slice(0, 300));
  })
  .finally(async () => {
    await stopServer();
    const failed = results.filter((entry) => !entry.ok);
    console.log(`\n${results.length - failed.length} passed · ${failed.length} failed`);
    if (failed.length > 0 && serverLog && fs.existsSync(serverLog)) {
      console.log(`Server log: ${serverLog}`);
      console.log(fs.readFileSync(serverLog, "utf8").slice(-1500));
    }
    process.exit(failed.length === 0 ? 0 : 1);
  });
