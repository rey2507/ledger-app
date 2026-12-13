#!/usr/bin/env node
/**
 * Problem reporting, stage one.
 *
 * Everything runs against the real service, the real route handler and a
 * disposable SQLite database. No server is started: the route is a function of a
 * `Request`, and the session is a real row in `sessions`.
 *
 *   node qa/problem-report-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { randomUUID } = require("node:crypto");
const jpeg = require("jpeg-js");

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-reports-"));
process.env.KHATA_DB = "sqlite";
process.env.KHATA_DB_PATH = path.join(workDir, "ledger.db");
process.env.KHATA_DATA_DIR = workDir;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");

const { ROOT } = require("./lib/ts-hook.cjs");

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(detail ? `${name} — ${detail}` : name);
}
function section(title) {
  console.log(`\n── ${title}`);
}

const { all, one, resetDriver, run, scalar } = require(path.join(ROOT, "src/lib/db/index.ts"));
const { d1Driver, openSqliteDriver } = require(path.join(ROOT, "src/lib/db/driver.ts"));
const { migrateDatabase } = require(path.join(ROOT, "src/lib/db/migrate.ts"));
const { SCHEMA_SQL, schemaColumns } = require(path.join(ROOT, "src/lib/db/schema.ts"));
const { createSession } = require(path.join(ROOT, "src/lib/auth/session-store.ts"));
const route = require(path.join(ROOT, "src/app/api/support/reports/route.ts"));
const { MAX_UPLOAD_BYTES, SUPPORT_SCREENSHOT_NAMESPACE, supportScreenshotDir } = require(
  path.join(ROOT, "src/lib/storage.ts"),
);
const { getAttachmentStore } = require(path.join(ROOT, "src/lib/attachments/store.ts"));
const {
  REPORT_MESSAGE_MAX,
  REPORTS_PER_USER_PER_DAY,
  browserFromUserAgent,
  generateReportId,
} = require(path.join(ROOT, "src/lib/support/reports.ts"));

const REPORT_ID = /^RPT-\d{6}-[2-9A-HJ-NP-Z]{6}$/;
const SECRET = "SECRET-MESSAGE-MARKER-9f3a";

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

async function seedBusiness(tag) {
  const businessId = `biz-${tag}`;
  const userId = `usr-${tag}`;
  const now = new Date().toISOString();
  await run(
    `INSERT INTO business (id, name, currency, locale, timezone, created_at, updated_at)
     VALUES (?, ?, 'INR', 'en', 'Asia/Kolkata', ?, ?)`,
    [businessId, `Business ${tag}`, now, now],
  );
  await run(
    `INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, ?, 'owner', ?)`,
    [userId, `User ${tag}`, `${tag}@example.test`, now],
  );
  await run(
    `INSERT INTO business_members (id, business_id, user_id, role, created_at)
     VALUES (?, ?, ?, 'owner', ?)`,
    [`mem-${tag}`, businessId, userId, now],
  );
  return { businessId, userId };
}

async function sessionFor(userId, businessId) {
  return (await createSession(userId, businessId)).token;
}

async function post(token, body, headers = {}) {
  const request = new Request("http://localhost/api/support/reports", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { cookie: `khata_session=${token}` } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const response = await route.POST(request);
  const json = await response.json().catch(() => ({}));
  return { status: response.status, body: json, headers: response.headers };
}

function makeJpeg(width = 80, height = 60) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      data[index] = (x * 3) % 255;
      data[index + 1] = (y * 5) % 255;
      data[index + 2] = 120;
      data[index + 3] = 255;
    }
  }
  return Buffer.from(jpeg.encode({ width, height, data }, 90).data);
}

/** A real JPEG with an APP1 EXIF-looking segment before the image data. */
function withExif(source) {
  const payload = Buffer.concat([
    Buffer.from("Exif\0\0", "binary"),
    Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00]),
  ]);
  const length = payload.length + 2;
  const header = Buffer.from([0xff, 0xe1, (length >> 8) & 0xff, length & 0xff]);
  return Buffer.concat([source.subarray(0, 2), header, payload, source.subarray(2)]);
}

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z3n0AAAAASUVORK5CYII=",
  "base64",
);
const WEBP_1PX = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");

async function postMultipart(token, body, file, headers = {}) {
  const form = new FormData();
  for (const key of ["screen", "category", "message", "locale", "submissionId"]) {
    if (typeof body[key] === "string") form.set(key, body[key]);
  }
  if (file) form.set("screenshot", new File([file.bytes], file.name, { type: file.type }));
  const request = new Request("http://localhost/api/support/reports", {
    method: "POST",
    headers: {
      ...(token ? { cookie: `khata_session=${token}` } : {}),
      ...headers,
    },
    body: form,
  });
  const response = await route.POST(request);
  const json = await response.json().catch(() => ({}));
  return { status: response.status, body: json, headers: response.headers };
}

function screenshotFiles(businessId) {
  const dir = supportScreenshotDir(businessId);
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

const validBody = (extra = {}) => ({
  screen: "transactions",
  category: "bug",
  message: `The total did not change. ${SECRET}`,
  appVersion: "1.4.2",
  locale: "en-IN",
  ...extra,
});

function countReports() {
  return scalar("SELECT COUNT(*) AS n FROM problem_reports");
}

async function main() {
  await all("SELECT 1 AS ok");

  /* ------------------------------------------------------------------------ */
  /* 1. Additive migration, both engines                                       */
  /* ------------------------------------------------------------------------ */

  section("1. Migration");

  const expectedColumns = [
    "report_id",
    "business_id",
    "user_id",
    "screen",
    "category",
    "message",
    "status",
    "app_version",
    "browser",
    "locale",
    "submission_id",
    "created_at",
    "updated_at",
    "resolved_at",
  ];
  const sqliteColumns = await all("PRAGMA table_info(problem_reports)");
  check(
    "SQLite creates every problem_reports column",
    expectedColumns.every((name) => sqliteColumns.some((row) => row.name === name)),
    sqliteColumns.map((row) => row.name).join(", "),
  );
  check(
    "SQLite is at schema version 19",
    (await scalar("PRAGMA user_version")) === 19,
    String(await scalar("PRAGMA user_version")),
  );
  const indexes = (await all("PRAGMA index_list(problem_reports)")).map((row) => row.name);
  check(
    "business, status, date, user and submission indexes exist",
    ["idx_problem_reports_business", "idx_problem_reports_status", "idx_problem_reports_created", "idx_problem_reports_user", "idx_problem_reports_submission"].every(
      (name) => indexes.includes(name),
    ),
    indexes.join(", "),
  );

  // A database that was already at v16 must gain the table and the additive
  // v18 pieces, and rewrite no existing row.
  const oldPath = path.join(workDir, "v16.db");
  const old = new DatabaseSync(oldPath);
  old.exec(SCHEMA_SQL);
  old.exec("DROP TABLE problem_reports");
  old.exec("PRAGMA user_version = 16");
  const migration = migrateDatabase(old, { dbPath: oldPath, backupDir: path.join(workDir, "backup") });
  const upgraded = old.prepare("PRAGMA table_info(problem_reports)").all().map((row) => row.name);
  check("a v16 file upgrades to v19", migration.from === 16 && migration.to === 19, JSON.stringify(migration));
  check("the upgrade adds the table", upgraded.includes("report_id"), `${upgraded.length} column(s)`);
  check("the upgrade adds the optional submission token", upgraded.includes("submission_id"), upgraded.join(", "));
  check(
    "the upgrade is recorded",
    old.prepare("PRAGMA user_version").get().user_version === 19,
  );
  check(
    "the upgrade creates the one-screenshot table",
    Boolean(old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'problem_report_attachments'").get()),
  );
  old.close();

  // The real boot path opens an existing v17 file before SCHEMA_SQL runs. The
  // v18 index on submission_id must not be created while the column is absent.
  const bootPath = path.join(workDir, "boot-v17.db");
  const v17 = new DatabaseSync(bootPath);
  v17.exec(SCHEMA_SQL);
  v17.exec("DROP INDEX IF EXISTS idx_problem_reports_submission");
  v17.exec("ALTER TABLE problem_reports DROP COLUMN submission_id");
  v17.exec("PRAGMA user_version = 17");
  v17.exec("INSERT INTO schema_meta (key, value) VALUES ('version', '17') ON CONFLICT (key) DO UPDATE SET value = '17'");
  v17.close();
  const booted = await openSqliteDriver({
    dbPath: bootPath,
    dataDir: workDir,
    uploadDir: path.join(workDir, "boot-uploads"),
    backupDir: path.join(workDir, "boot-backup"),
  });
  const bootedColumns = (await booted.all("PRAGMA table_info(problem_reports)", [])).map((row) => row.name);
  check("the boot path upgrades an existing v17 table", bootedColumns.includes("submission_id"), bootedColumns.join(", "));
  check("the boot path reaches v19", (await booted.one("PRAGMA user_version", []))?.user_version === 19);

  // D1: a new binding is created at v18 and stamped with the same schema.
  const d1File = path.join(workDir, "d1.db");
  const d1Db = new DatabaseSync(d1File);
  const log = [];
  const binding = (() => {
    const statement = (sql, params = []) => ({
      bind: (...values) => statement(sql, values),
      all: async () => ({ results: d1Db.prepare(sql).all(...params) }),
      first: async () => d1Db.prepare(sql).get(...params) ?? null,
      run: async () => {
        log.push(sql);
        const result = d1Db.prepare(sql).run(...params);
        return { meta: { changes: Number(result.changes ?? 0) } };
      },
      __sql: sql,
      __params: params,
    });
    return {
      prepare: (sql) => statement(sql),
      batch: async (list) =>
        list.map((entry) => {
          log.push(entry.__sql);
          const result = d1Db.prepare(entry.__sql).run(...entry.__params);
          return { meta: { changes: Number(result.changes ?? 0) } };
        }),
      exec: async (sql) => d1Db.exec(sql),
    };
  })();
  const d1 = d1Driver(binding);
  await d1.all("SELECT 1 AS ok", []);
  const d1Columns = d1Db.prepare("PRAGMA table_info(problem_reports)").all().map((row) => row.name);
  check(
    "D1 creates the same table",
    expectedColumns.every((name) => d1Columns.includes(name)),
    d1Columns.join(", "),
  );
  check(
    "D1 is stamped at version 19",
    d1Db.prepare(`SELECT value FROM schema_meta WHERE key = 'version'`).get()?.value === "19",
  );
  check(
    "the declared columns and the D1 table agree",
    schemaColumns()
      .filter((entry) => entry.table === "problem_reports")
      .every((entry) => d1Columns.includes(entry.column)),
  );
  check("D1 wrote no report row while booting", d1Db.prepare("SELECT COUNT(*) AS n FROM problem_reports").get().n === 0);
  check(
    "D1 creates the attachment table and its tenant trigger",
    Boolean(d1Db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'problem_report_attachments'").get()) &&
      Boolean(d1Db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_problem_report_attachments_tenant'").get()),
  );
  d1Db.close();

  // The id itself.
  check("an id has the required shape", REPORT_ID.test(generateReportId()), generateReportId());
  check("an id carries the UTC date", generateReportId(new Date("2026-03-15T12:00:00Z")).startsWith("RPT-260315-"));
  const many = new Set(Array.from({ length: 5000 }, () => generateReportId()));
  check("five thousand ids have no duplicate", many.size === 5000, `${many.size} unique`);
  check("the browser is read from the user agent", browserFromUserAgent("Mozilla/5.0 Chrome/131 Safari/537.36") === "chrome");
  check("Edge is not reported as Chrome", browserFromUserAgent("Mozilla/5.0 Chrome/131 Edg/131.0") === "edge");

  /* ------------------------------------------------------------------------ */
  /* 2. Authentication and CSRF                                                */
  /* ------------------------------------------------------------------------ */

  section("2. Authentication");

  const owner = await seedBusiness("owner");
  const ownerToken = await sessionFor(owner.userId, owner.businessId);

  const anonymous = await post(null, validBody());
  check("a request with no session is rejected", anonymous.status === 401, String(anonymous.status));
  check("the rejection names no internal detail", Object.keys(anonymous.body).sort().join(",") === "error,ok", JSON.stringify(anonymous.body));

  const forged = await post("not-a-real-token", validBody());
  check("an unknown token is rejected", forged.status === 401, String(forged.status));
  check("no row is written for a rejected request", (await countReports()) === 0);

  const crossOrigin = await post(ownerToken, validBody(), { origin: "https://evil.example" });
  check("a cross-origin POST is refused", crossOrigin.status === 403, String(crossOrigin.status));
  check("the CSRF refusal writes nothing", (await countReports()) === 0);

  check("the route has no read handler", typeof route.GET === "undefined");
  check(
    "the route has no other write handlers",
    ["PUT", "PATCH", "DELETE"].every((method) => typeof route[method] === "undefined"),
  );

  /* ------------------------------------------------------------------------ */
  /* 3. Creation                                                               */
  /* ------------------------------------------------------------------------ */

  section("3. Creation");

  const created = await post(ownerToken, validBody());
  check("an authenticated report is created", created.status === 201, JSON.stringify(created.body));
  check("the response carries the report id", REPORT_ID.test(created.body.reportId ?? ""), String(created.body.reportId));
  const row = await one("SELECT * FROM problem_reports WHERE report_id = ?", [created.body.reportId]);
  check("the row is committed before the response", Boolean(row));
  check("the business comes from the session", row?.business_id === owner.businessId, row?.business_id);
  check("the user comes from the session", row?.user_id === owner.userId, row?.user_id);
  check("the status starts at new", row?.status === "new", row?.status);
  check("the message is stored", row?.message.includes(SECRET));
  check("the message is trimmed", row?.message.endsWith(SECRET));
  check("the app version is stored", row?.app_version === "1.4.2", row?.app_version);
  check("the locale is stored", row?.locale === "en-in", row?.locale);
  check("the browser is empty when the request has no user agent", row?.browser === null, String(row?.browser));
  check("the timestamps are set", Boolean(row?.created_at) && row?.created_at === row?.updated_at);
  check("no resolution is recorded", row?.resolved_at === null);

  const withBrowser = await post(ownerToken, validBody(), {
    "user-agent": "Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile Safari/537.36",
  });
  const browserRow = await one("SELECT browser FROM problem_reports WHERE report_id = ?", [withBrowser.body.reportId]);
  check("the browser is derived from the request", browserRow?.browser === "chrome", String(browserRow?.browser));

  /* ------------------------------------------------------------------------ */
  /* 4. Client-supplied identity is ignored                                    */
  /* ------------------------------------------------------------------------ */

  section("4. Identity from the session only");

  const other = await seedBusiness("other");
  const sneak = await post(ownerToken, {
    ...validBody({ message: "Please ignore my account ids." }),
    business_id: other.businessId,
    user_id: other.userId,
    report_id: "RPT-000101-AAAAAA",
    status: "resolved",
    created_at: "2000-01-01T00:00:00.000Z",
    resolved_at: "2000-01-01T00:00:00.000Z",
  });
  check("a report with extra identity fields is accepted", sneak.status === 201, JSON.stringify(sneak.body));
  const sneakRow = await one("SELECT * FROM problem_reports WHERE report_id = ?", [sneak.body.reportId]);
  check("a client business id is ignored", sneakRow?.business_id === owner.businessId, sneakRow?.business_id);
  check("a client user id is ignored", sneakRow?.user_id === owner.userId, sneakRow?.user_id);
  check("a client report id is ignored", sneakRow?.report_id !== "RPT-000101-AAAAAA", sneakRow?.report_id);
  check("a client status is ignored", sneakRow?.status === "new", sneakRow?.status);
  check("a client timestamp is ignored", sneakRow?.created_at !== "2000-01-01T00:00:00.000Z");

  /* ------------------------------------------------------------------------ */
  /* 5. Validation                                                             */
  /* ------------------------------------------------------------------------ */

  section("5. Validation");

  const before = await countReports();
  const badCategory = await post(ownerToken, validBody({ category: "not_a_category" }));
  check("an unknown category is rejected", badCategory.status === 422 && badCategory.body.error === "invalid_category", JSON.stringify(badCategory.body));

  const rawUrl = await post(ownerToken, validBody({ screen: "https://app.example/transactions?id=1" }));
  check("a raw URL is not a screen label", rawUrl.status === 422 && rawUrl.body.error === "invalid_screen", JSON.stringify(rawUrl.body));

  const empty = await post(ownerToken, validBody({ message: "   \n  " }));
  check("an empty message is rejected", empty.status === 422 && empty.body.error === "invalid_message", JSON.stringify(empty.body));

  const missing = await post(ownerToken, { screen: "home", category: "bug" });
  check("a missing message is rejected", missing.status === 422 && missing.body.error === "invalid_message", JSON.stringify(missing.body));

  const oversized = await post(ownerToken, validBody({ message: "x".repeat(REPORT_MESSAGE_MAX + 1) }));
  check(
    "a message over the limit is rejected",
    oversized.status === 422 && oversized.body.error === "message_too_long",
    JSON.stringify(oversized.body),
  );
  check("no rejected request writes a row", (await countReports()) === before, `${before} → ${await countReports()}`);

  const atLimit = await post(ownerToken, validBody({ message: "y".repeat(REPORT_MESSAGE_MAX), screen: "home" }));
  check("a message at exactly the limit is accepted", atLimit.status === 201, JSON.stringify(atLimit.body));

  const badJson = await post(ownerToken, "{not json");
  check("a malformed body is a clean 400", badJson.status === 400 && badJson.body.error === "invalid_body", JSON.stringify(badJson.body));

  /* ------------------------------------------------------------------------ */
  /* 6. Business isolation                                                     */
  /* ------------------------------------------------------------------------ */

  section("6. Isolation");

  const twinA = await seedBusiness("twin-a");
  const twinB = await seedBusiness("twin-b");
  const twinUser = "usr-twin-person";
  const now = new Date().toISOString();
  await run(
    `INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, ?, 'owner', ?)`,
    [twinUser, "Twin Person", "twin@example.test", now],
  );
  for (const [index, business] of [twinA, twinB].entries()) {
    await run(
      `INSERT INTO business_members (id, business_id, user_id, role, created_at)
       VALUES (?, ?, ?, 'owner', ?)`,
      [`mem-twin-${index}`, business.businessId, twinUser, now],
    );
  }
  const tokenA = await sessionFor(twinUser, twinA.businessId);
  const tokenB = await sessionFor(twinUser, twinB.businessId);
  const inA = await post(tokenA, validBody({ message: "Report for A." }));
  const inB = await post(tokenB, validBody({ message: "Report for B." }));
  check("the same person can report in each business", inA.status === 201 && inB.status === 201);
  const rowA = await one("SELECT business_id FROM problem_reports WHERE report_id = ?", [inA.body.reportId]);
  const rowB = await one("SELECT business_id FROM problem_reports WHERE report_id = ?", [inB.body.reportId]);
  check("the first report stays in business A", rowA?.business_id === twinA.businessId, String(rowA?.business_id));
  check("the second report stays in business B", rowB?.business_id === twinB.businessId, String(rowB?.business_id));
  const bRows = await all("SELECT report_id FROM problem_reports WHERE business_id = ?", [twinB.businessId]);
  check("business B holds only its own report", bRows.length === 1 && bRows[0].report_id === inB.body.reportId);
  check(
    "no report belongs to a business the user is not in",
    (await scalar("SELECT COUNT(*) AS n FROM problem_reports WHERE business_id NOT IN (SELECT id FROM business)")) === 0,
  );

  /* ------------------------------------------------------------------------ */
  /* 7. Audit                                                                  */
  /* ------------------------------------------------------------------------ */

  section("7. Audit");

  const audits = await all(
    "SELECT entity_id, action, summary, detail_json FROM audit_events WHERE entity_type = 'problem_report'",
  );
  check("every created report has an audit row", audits.length === (await countReports()), `${audits.length} audit, ${await countReports()} report`);
  check("the creation action is recorded", audits.every((entry) => entry.action === "problem_report_created"));
  check("the audit points at the report id", audits.some((entry) => entry.entity_id === created.body.reportId));
  check(
    "no audit row carries the message",
    audits.every((entry) => !`${entry.summary}${entry.detail_json ?? ""}`.includes(SECRET)),
  );
  const auditRow = audits.find((entry) => entry.entity_id === created.body.reportId);
  check(
    "the audit keeps the category and screen",
    JSON.parse(auditRow?.detail_json ?? "{}").category === "bug" &&
      JSON.parse(auditRow?.detail_json ?? "{}").screen === "transactions",
    auditRow?.detail_json ?? "no detail",
  );

  /* ------------------------------------------------------------------------ */
  /* 8. Fifty concurrent submissions                                           */
  /* ------------------------------------------------------------------------ */

  section("8. Concurrency");

  const bulkUsers = [];
  for (let index = 0; index < 10; index += 1) {
    const workspace = await seedBusiness(`bulk-${index}`);
    bulkUsers.push({
      ...workspace,
      token: await sessionFor(workspace.userId, workspace.businessId),
    });
  }
  const bulkBefore = await countReports();
  const bulk = await Promise.all(
    bulkUsers.flatMap((user) =>
      Array.from({ length: 5 }, (_, index) => post(user.token, validBody({ message: `Bulk ${index}.` }))),
    ),
  );
  const accepted = bulk.filter((result) => result.status === 201);
  const ids = new Set(accepted.map((result) => result.body.reportId));
  check("all fifty are accepted", accepted.length === 50, `${accepted.length} accepted`);
  check("all fifty ids are unique", ids.size === 50, `${ids.size} unique`);
  check("no record is lost", (await countReports()) === bulkBefore + 50, `${bulkBefore} → ${await countReports()}`);
  for (const user of bulkUsers) {
    const mine = await scalar("SELECT COUNT(*) AS n FROM problem_reports WHERE business_id = ?", [user.businessId]);
    check(`each business keeps five (${user.businessId})`, mine === 5, String(mine));
  }

  /* ------------------------------------------------------------------------ */
  /* 9. The daily limit under concurrency                                      */
  /* ------------------------------------------------------------------------ */

  section("9. Daily limit");

  const limited = await seedBusiness("limited");
  const limitedToken = await sessionFor(limited.userId, limited.businessId);
  const burst = await Promise.all(
    Array.from({ length: 8 }, () => post(limitedToken, validBody({ message: "One of many." }))),
  );
  const allowed = burst.filter((result) => result.status === 201);
  const refused = burst.filter((result) => result.status === 429);
  check(
    `exactly ${REPORTS_PER_USER_PER_DAY} concurrent reports are accepted`,
    allowed.length === REPORTS_PER_USER_PER_DAY,
    `${allowed.length} accepted`,
  );
  check("the rest are refused", refused.length === 8 - REPORTS_PER_USER_PER_DAY, `${refused.length} refused`);
  check(
    "the refusal is a clean 429",
    refused.every((result) => result.body.error === "limit" && result.headers.get("retry-after")),
  );
  check(
    "the database holds exactly five",
    (await scalar("SELECT COUNT(*) AS n FROM problem_reports WHERE user_id = ?", [limited.userId])) === 5,
  );
  const sixth = await post(limitedToken, validBody({ message: "One too many." }));
  check("the next request is still refused", sixth.status === 429, String(sixth.status));
  check("a refused request writes nothing", (await scalar("SELECT COUNT(*) AS n FROM problem_reports WHERE user_id = ?", [limited.userId])) === 5);

  /* ------------------------------------------------------------------------ */
  /* 10. Forced id collisions                                                  */
  /* ------------------------------------------------------------------------ */

  section("10. Collisions");

  const clash = await seedBusiness("clash");
  const clashToken = await sessionFor(clash.userId, clash.businessId);
  const fixed = "RPT-260101-ZZZZZZ";
  await run(
    `INSERT INTO problem_reports
       (report_id, business_id, user_id, screen, category, message, status, created_at, updated_at)
     VALUES (?, ?, ?, 'home', 'other', 'Earlier report.', 'new', ?, ?)`,
    [fixed, clash.businessId, clash.userId, new Date().toISOString(), new Date().toISOString()],
  );
  let attempt = 0;
  const { createProblemReport } = require(path.join(ROOT, "src/lib/support/reports.ts"));
  const retried = await createProblemReport(
    { businessId: clash.businessId, userId: clash.userId },
    validBody({ message: "Second try wins." }),
    {
      idFactory: () => {
        attempt += 1;
        return attempt === 1 ? fixed : generateReportId();
      },
    },
  );
  check("a colliding id is retried", retried.ok === true, JSON.stringify(retried));
  check("the retry uses a different id", retried.ok && retried.reportId !== fixed, String(retried.reportId));
  check(
    "both reports exist",
    (await scalar("SELECT COUNT(*) AS n FROM problem_reports WHERE business_id = ?", [clash.businessId])) === 2,
  );
  check("the audit names the new id", (await scalar(
    "SELECT COUNT(*) AS n FROM audit_events WHERE entity_type = 'problem_report' AND entity_id = ?",
    [retried.ok ? retried.reportId : ""],
  )) === 1);

  const clashFail = await seedBusiness("clash-fail");
  const reportsBefore = await countReports();
  const auditsBefore = await scalar(
    "SELECT COUNT(*) AS n FROM audit_events WHERE entity_type = 'problem_report'",
  );
  const exhausted = await createProblemReport(
    { businessId: clashFail.businessId, userId: clashFail.userId },
    validBody({ message: "This should not land." }),
    { idFactory: () => fixed },
  );
  check("three collisions give a clean failure", exhausted.ok === false && exhausted.reason === "error", JSON.stringify(exhausted));
  check("a failed write leaves no report", (await countReports()) === reportsBefore);
  check(
    "a failed write leaves no audit row",
    (await scalar("SELECT COUNT(*) AS n FROM audit_events WHERE entity_type = 'problem_report'")) === auditsBefore,
  );

  /* ------------------------------------------------------------------------ */
  /* 11. One optional screenshot                                               */
  /* ------------------------------------------------------------------------ */

  section("11. Screenshot attachments");

  const shots = await seedBusiness("shots");
  const shotsToken = await sessionFor(shots.userId, shots.businessId);
  const shotSubmission = randomUUID();
  const sourceJpeg = withExif(makeJpeg(120, 80));
  check("the fixture really has EXIF", sourceJpeg.includes(Buffer.from("Exif")));

  const uploaded = await postMultipart(
    shotsToken,
    validBody({ submissionId: shotSubmission, message: "A screenshot of the wrong total." }),
    { bytes: sourceJpeg, name: "../../private-phone-name.jpg", type: "image/jpeg" },
  );
  check("a JPEG with a screenshot is accepted", uploaded.status === 201, JSON.stringify(uploaded.body));
  check("the response says the screenshot was saved", uploaded.body.screenshot === true);
  check("the response gives a report id", REPORT_ID.test(uploaded.body.reportId ?? ""));

  const shotReport = await one("SELECT * FROM problem_reports WHERE report_id = ?", [uploaded.body.reportId]);
  check("the report keeps the submission token", shotReport?.submission_id === shotSubmission, String(shotReport?.submission_id));
  const shotRow = await one("SELECT * FROM problem_report_attachments WHERE report_id = ?", [uploaded.body.reportId]);
  check("exactly one attachment is linked", Boolean(shotRow), JSON.stringify(shotRow));
  check("the attachment belongs to the session business", shotRow?.business_id === shots.businessId);
  check("the attachment is a JPEG", shotRow?.mime === "image/jpeg", String(shotRow?.mime));
  check("the attachment keeps the decoded dimensions", shotRow?.width === 120 && shotRow?.height === 80, `${shotRow?.width}×${shotRow?.height}`);
  check(
    "the storage key is random, not the customer filename",
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/.test(shotRow?.stored_name ?? "") &&
      !shotRow.stored_name.includes("phone"),
    String(shotRow?.stored_name),
  );

  const shotPath = path.join(supportScreenshotDir(shots.businessId), shotRow.stored_name);
  check(
    "the object lives in the support namespace, not a public directory",
    fs.existsSync(shotPath) &&
      path.dirname(shotPath) === supportScreenshotDir(shots.businessId) &&
      path.basename(path.dirname(shotPath)) === SUPPORT_SCREENSHOT_NAMESPACE,
    shotPath,
  );
  check("the object is not in public", !path.resolve(shotPath).startsWith(path.resolve(ROOT, "public")));
  check(
    "the object is owner-only",
    (fs.statSync(shotPath).mode & 0o777) === 0o600,
    (fs.statSync(shotPath).mode & 0o777).toString(8),
  );

  const store = await getAttachmentStore();
  const storedBytes = await store.readSupportScreenshot(shots.businessId, shotRow.stored_name);
  check("the stored bytes are a JPEG", storedBytes[0] === 0xff && storedBytes[1] === 0xd8 && storedBytes[2] === 0xff);
  check("EXIF is gone from the stored copy", !storedBytes.includes(Buffer.from("Exif")));
  check("the server re-encoded the image", !storedBytes.equals(sourceJpeg));
  const storedImage = jpeg.decode(storedBytes, { useTArray: false });
  check("the stored image still decodes", storedImage.width === 120 && storedImage.height === 80);
  check("the attachment row records the stored size", shotRow.size_bytes === storedBytes.length, `${shotRow.size_bytes} vs ${storedBytes.length}`);

  const shotAudit = await one(
    "SELECT summary, detail_json FROM audit_events WHERE entity_type = 'problem_report' AND entity_id = ?",
    [uploaded.body.reportId],
  );
  check("the audit says a screenshot was included", JSON.parse(shotAudit?.detail_json ?? "{}").screenshot === true);
  check(
    "the audit carries no image bytes, key or filename",
    !`${shotAudit?.summary ?? ""}${shotAudit?.detail_json ?? ""}`.includes(shotRow.stored_name) &&
      !`${shotAudit?.summary ?? ""}${shotAudit?.detail_json ?? ""}`.includes("Exif") &&
      !`${shotAudit?.summary ?? ""}${shotAudit?.detail_json ?? ""}`.includes("private-phone-name"),
  );

  const replay = await postMultipart(
    shotsToken,
    validBody({ submissionId: shotSubmission, message: "A screenshot of the wrong total." }),
    { bytes: sourceJpeg, name: "again.jpg", type: "image/jpeg" },
  );
  check("a retry returns the same report", replay.status === 200 && replay.body.reportId === uploaded.body.reportId, JSON.stringify(replay.body));
  check("a retry does not attach a second picture", replay.body.screenshot === true);
  check(
    "the retry leaves one report and one attachment",
    (await scalar("SELECT COUNT(*) AS n FROM problem_reports WHERE business_id = ? AND submission_id = ?", [shots.businessId, shotSubmission])) === 1 &&
      (await scalar("SELECT COUNT(*) AS n FROM problem_report_attachments WHERE business_id = ?", [shots.businessId])) === 1,
  );

  const noShotSubmission = randomUUID();
  const noShot = await post(shotsToken, validBody({ submissionId: noShotSubmission, message: "No picture needed." }));
  check("a report without a screenshot still works", noShot.status === 201 && noShot.body.screenshot === false, JSON.stringify(noShot.body));
  check(
    "a report without a screenshot has no attachment",
    (await scalar("SELECT COUNT(*) AS n FROM problem_report_attachments WHERE report_id = ?", [noShot.body.reportId])) === 0,
  );
  const noShotReplay = await post(shotsToken, validBody({ submissionId: noShotSubmission, message: "No picture needed." }));
  check(
    "a screenshot-free retry returns the same report",
    noShotReplay.status === 200 && noShotReplay.body.reportId === noShot.body.reportId && noShotReplay.body.screenshot === false,
  );

  const multipartNoFile = new FormData();
  multipartNoFile.set("screen", "home");
  multipartNoFile.set("category", "other");
  multipartNoFile.set("message", "Multipart with no picture.");
  multipartNoFile.set("submissionId", randomUUID());
  const multipartNoFileResponse = await route.POST(
    new Request("http://localhost/api/support/reports", {
      method: "POST",
      headers: { cookie: `khata_session=${shotsToken}` },
      body: multipartNoFile,
    }),
  );
  check("multipart without a file is still a valid report", multipartNoFileResponse.status === 201);

  // Browsers and proxies generate mixed-case boundaries. Lowercasing the whole
  // Content-Type header would break the boundary match.
  const mixedBoundary = "----KhataMixedCaseBoundary";
  const mixedBody = [
    `--${mixedBoundary}`,
    'Content-Disposition: form-data; name="screen"',
    "",
    "transactions",
    `--${mixedBoundary}`,
    'Content-Disposition: form-data; name="category"',
    "",
    "bug",
    `--${mixedBoundary}`,
    'Content-Disposition: form-data; name="message"',
    "",
    "Mixed case boundary.",
    `--${mixedBoundary}`,
    'Content-Disposition: form-data; name="submissionId"',
    "",
    randomUUID(),
    `--${mixedBoundary}--`,
    "",
  ].join("\r\n");
  const mixedResponse = await route.POST(
    new Request("http://localhost/api/support/reports", {
      method: "POST",
      headers: {
        cookie: `khata_session=${shotsToken}`,
        "content-type": `multipart/form-data; boundary=${mixedBoundary}`,
      },
      body: mixedBody,
    }),
  );
  check("a mixed-case multipart boundary is parsed", mixedResponse.status === 201, String(mixedResponse.status));

  const badType = await postMultipart(
    shotsToken,
    validBody({ submissionId: randomUUID() }),
    { bytes: Buffer.from("not an image at all"), name: "fake.jpg", type: "image/jpeg" },
  );
  check("content disguised as a JPEG is refused", badType.status === 422 && badType.body.error === "screenshot_type", JSON.stringify(badType.body));

  const pngDirect = await postMultipart(
    shotsToken,
    validBody({ submissionId: randomUUID() }),
    { bytes: PNG_1PX, name: "screen.png", type: "image/png" },
  );
  check("the direct API refuses an unnormalised PNG", pngDirect.status === 422 && pngDirect.body.error === "screenshot_type", JSON.stringify(pngDirect.body));
  const webpDirect = await postMultipart(
    shotsToken,
    validBody({ submissionId: randomUUID() }),
    { bytes: WEBP_1PX, name: "screen.webp", type: "image/webp" },
  );
  check("the direct API refuses an unnormalised WebP", webpDirect.status === 422 && webpDirect.body.error === "screenshot_type", JSON.stringify(webpDirect.body));
  const gif = await postMultipart(
    shotsToken,
    validBody({ submissionId: randomUUID() }),
    { bytes: Buffer.from("GIF89a0000", "binary"), name: "screen.gif", type: "image/gif" },
  );
  check("an unsupported format is refused", gif.status === 422 && gif.body.error === "screenshot_type", JSON.stringify(gif.body));

  const broken = await postMultipart(
    shotsToken,
    validBody({ submissionId: randomUUID() }),
    { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03]), name: "broken.jpg", type: "image/jpeg" },
  );
  check("a malformed JPEG is refused", broken.status === 422 && broken.body.error === "screenshot_malformed", JSON.stringify(broken.body));

  const tooWide = await postMultipart(
    shotsToken,
    validBody({ submissionId: randomUUID() }),
    { bytes: makeJpeg(5_000, 1), name: "wide.jpg", type: "image/jpeg" },
  );
  check("an image over the edge limit is refused", tooWide.status === 422 && tooWide.body.error === "screenshot_dimensions", JSON.stringify(tooWide.body));

  const tooLarge = await postMultipart(
    shotsToken,
    validBody({ submissionId: randomUUID() }),
    { bytes: new Uint8Array(MAX_UPLOAD_BYTES + 1), name: "large.jpg", type: "image/jpeg" },
  );
  check("a file over 5 MB is refused before reading it", tooLarge.status === 413 && tooLarge.body.error === "screenshot_large", JSON.stringify(tooLarge.body));

  const badToken = await postMultipart(
    shotsToken,
    validBody({ submissionId: "short" }),
    { bytes: makeJpeg(20, 20), name: "fine.jpg", type: "image/jpeg" },
  );
  check("a screenshot needs a retry token", badToken.status === 422 && badToken.body.error === "invalid_submission", JSON.stringify(badToken.body));

  const anonymousUpload = await postMultipart(
    null,
    validBody({ submissionId: randomUUID() }),
    { bytes: makeJpeg(20, 20), name: "fine.jpg", type: "image/jpeg" },
  );
  check("an unauthenticated upload is refused", anonymousUpload.status === 401, String(anonymousUpload.status));

  const twoFiles = new FormData();
  twoFiles.set("screen", "home");
  twoFiles.set("category", "bug");
  twoFiles.set("message", "Two pictures.");
  twoFiles.set("submissionId", randomUUID());
  twoFiles.append("screenshot", new File([makeJpeg(20, 20)], "one.jpg", { type: "image/jpeg" }));
  twoFiles.append("screenshot", new File([makeJpeg(20, 20)], "two.jpg", { type: "image/jpeg" }));
  const twoResponse = await route.POST(
    new Request("http://localhost/api/support/reports", {
      method: "POST",
      headers: { cookie: `khata_session=${shotsToken}` },
      body: twoFiles,
    }),
  );
  check("two screenshots in one request are refused", twoResponse.status === 422, String(twoResponse.status));

  // A storage outage must not write a report that claims a picture was saved.
  const storageFail = await seedBusiness("storage-fail");
  const storageFailToken = await sessionFor(storageFail.userId, storageFail.businessId);
  const storageFailSubmission = randomUUID();
  const blocker = path.join(workDir, "not-a-directory");
  fs.writeFileSync(blocker, "x");
  const previousUploadDir = process.env.KHATA_UPLOAD_DIR;
  process.env.KHATA_UPLOAD_DIR = path.join(blocker, "uploads");
  let storageFailure;
  try {
    storageFailure = await postMultipart(
      storageFailToken,
      validBody({ submissionId: storageFailSubmission }),
      { bytes: makeJpeg(30, 30), name: "cannot-save.jpg", type: "image/jpeg" },
    );
  } finally {
    process.env.KHATA_UPLOAD_DIR = previousUploadDir;
  }
  check("a storage failure is a clean 503", storageFailure.status === 503 && storageFailure.body.error === "storage", JSON.stringify(storageFailure.body));
  check("the failure says the report was not saved", storageFailure.body.reportSaved === false);
  check("the failure says the screenshot was not saved", storageFailure.body.screenshotSaved === false);
  check(
    "a storage failure leaves no report row",
    (await scalar("SELECT COUNT(*) AS n FROM problem_reports WHERE business_id = ?", [storageFail.businessId])) === 0,
  );

  const storageRetry = await postMultipart(
    storageFailToken,
    validBody({ submissionId: storageFailSubmission }),
    { bytes: makeJpeg(30, 30), name: "after-outage.jpg", type: "image/jpeg" },
  );
  check("the same customer can retry after storage recovers", storageRetry.status === 201 && storageRetry.body.screenshot === true, JSON.stringify(storageRetry.body));
  check(
    "the retry creates exactly one report",
    (await scalar("SELECT COUNT(*) AS n FROM problem_reports WHERE business_id = ?", [storageFail.businessId])) === 1,
  );

  // A database failure after the object write must remove the object.
  const cleanup = await seedBusiness("cleanup");
  const cleanupBefore = screenshotFiles(cleanup.businessId).length;
  const dbFailure = await createProblemReport(
    { businessId: cleanup.businessId, userId: cleanup.userId },
    validBody({ submissionId: randomUUID(), message: "The insert will fail." }),
    {
      screenshot: makeJpeg(40, 40),
      beforeWrite: () => {
        throw new Error("forced database failure");
      },
    },
  );
  check("a database failure is reported as a failure", dbFailure.ok === false && dbFailure.reason === "error", JSON.stringify(dbFailure));
  check(
    "a database failure leaves no report",
    (await scalar("SELECT COUNT(*) AS n FROM problem_reports WHERE business_id = ?", [cleanup.businessId])) === 0,
  );
  check(
    "a database failure leaves no attachment row",
    (await scalar("SELECT COUNT(*) AS n FROM problem_report_attachments WHERE business_id = ?", [cleanup.businessId])) === 0,
  );
  check(
    "a database failure deletes the already-written object",
    screenshotFiles(cleanup.businessId).length === cleanupBefore,
    screenshotFiles(cleanup.businessId).join(", "),
  );

  // The same generated key must not open another business's folder.
  let crossRead = null;
  try {
    await store.readSupportScreenshot(other.businessId, shotRow.stored_name);
  } catch (error) {
    crossRead = error;
  }
  check("another business cannot read the attachment", crossRead !== null);
  let crossInsert = false;
  try {
    await run(
      `INSERT INTO problem_report_attachments
         (report_id, business_id, stored_name, mime, size_bytes, width, height, created_at)
       VALUES (?, ?, ?, 'image/jpeg', 100, 10, 10, ?)`,
      [uploaded.body.reportId, other.businessId, "cross-business.jpg", new Date().toISOString()],
    );
  } catch {
    crossInsert = true;
  }
  check("the database refuses an attachment in another business", crossInsert);

  // Two businesses for one person may use the same token independently.
  const twinToken = randomUUID();
  const shotA = await postMultipart(tokenA, validBody({ submissionId: twinToken }), {
    bytes: makeJpeg(25, 25),
    name: "twin-a.jpg",
    type: "image/jpeg",
  });
  const shotB = await postMultipart(tokenB, validBody({ submissionId: twinToken }), {
    bytes: makeJpeg(25, 25),
    name: "twin-b.jpg",
    type: "image/jpeg",
  });
  check("the same submission token creates one report per business", shotA.status === 201 && shotB.status === 201 && shotA.body.reportId !== shotB.body.reportId, `${shotA.status}/${shotB.status}`);
  check(
    "each twin attachment stays in its own business",
    (await scalar("SELECT COUNT(*) AS n FROM problem_report_attachments WHERE business_id = ?", [twinA.businessId])) === 1 &&
      (await scalar("SELECT COUNT(*) AS n FROM problem_report_attachments WHERE business_id = ?", [twinB.businessId])) === 1,
  );

  // The defined deletion mechanism removes the object; a second delete is safe.
  await store.deleteSupportScreenshot(shots.businessId, shotRow.stored_name);
  check("delete removes the object", !fs.existsSync(shotPath));
  await store.deleteSupportScreenshot(shots.businessId, shotRow.stored_name);
  check("delete of a missing object is safe", true);

  /* ------------------------------------------------------------------------ */
  /* 12. The engines still open                                                */
  /* ------------------------------------------------------------------------ */

  section("12. Existing engines");

  const reportsAtEnd = await countReports();
  resetDriver();
  const reopened = await openSqliteDriver({
    dbPath: process.env.KHATA_DB_PATH,
    dataDir: workDir,
    uploadDir: path.join(workDir, "uploads"),
    backupDir: path.join(workDir, "backup"),
  });
  check("the database reopens at v19", (await reopened.one("PRAGMA user_version", []))?.user_version === 19);
  check("the reports are still there", (await reopened.one("SELECT COUNT(*) AS n FROM problem_reports", []))?.n === reportsAtEnd);

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.error(`  ${failure}`);
    process.exit(1);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // The directory is temporary; a leftover copy is harmless.
    }
  });
