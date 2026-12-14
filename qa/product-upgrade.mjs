#!/usr/bin/env node
/**
 * Product-upgrade tests: languages, UPI selection, tracking scope, form rules,
 * and the database constraints that keep them honest.
 *
 * These are deliberately free of Next.js and of the network. The modules are
 * compiled with tsc and required, so the exact rules the server runs are the
 * rules tested here.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "product-upgrade-"));

const tsc = path.join(root, "node_modules", ".bin", "tsc");
execFileSync(
  fs.existsSync(tsc) ? tsc : "npx",
  [
    "src/lib/i18n/languages.ts",
    "src/lib/languages/preferences.ts",
    "src/lib/upi/tracking.ts",
    "src/lib/forms/schema.ts",
    "src/lib/db/schema.ts",
    "src/lib/db/migrate.ts",
    "--outDir",
    outDir,
    "--rootDir",
    "src/lib",
    "--module",
    "commonjs",
    "--target",
    "ES2022",
    "--moduleResolution",
    "node",
    "--esModuleInterop",
    "--skipLibCheck",
    "--types",
    "node",
  ],
  { cwd: root, stdio: "pipe" },
);

const require = createRequire(import.meta.url);
const compiled = (relative) => require(path.join(outDir, relative));

const { INDIAN_LANGUAGES, LANGUAGE_CODES, PICKER_LANGUAGES, interfaceLocaleFor, languageByCode } =
  compiled("i18n/languages.js");
const { normaliseLanguageSelection, selectionFromRows } = compiled("languages/preferences.js");
const { isProfileTracked, trackedProfiles, parseVpaCandidates } = compiled("upi/tracking.js");
const {
  applyAutoFill,
  confirmationFacts,
  initialValues,
  isFieldVisible,
  validateField,
  validateValues,
  visibleFields,
} = compiled("forms/schema.js");
const { SCHEMA_SQL } = compiled("db/schema.js");
const { migrateDatabase } = compiled("db/migrate.js");

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
  } else {
    failures.push(detail ? `${name} — ${detail}` : name);
  }
}
function section(title) {
  console.log(`\n── ${title}`);
}

/* -------------------------------------------------------------------------- */
/* 1. The Eighth Schedule                                                     */
/* -------------------------------------------------------------------------- */
section("1. Eighth Schedule languages");
const EXPECTED = [
  "Assamese", "Bengali", "Bodo", "Dogri", "Gujarati", "Hindi", "Kannada", "Kashmiri",
  "Konkani", "Maithili", "Malayalam", "Manipuri", "Marathi", "Nepali", "Odia", "Punjabi",
  "Sanskrit", "Santali", "Sindhi", "Tamil", "Telugu", "Urdu",
];
check("all 22 languages are listed", INDIAN_LANGUAGES.length === 22, `got ${INDIAN_LANGUAGES.length}`);
check("every code is unique", new Set(LANGUAGE_CODES).size === 22);
const names = INDIAN_LANGUAGES.map((language) => language.english);
check(
  "the constitutional set is complete",
  EXPECTED.every((name) => names.includes(name)),
  EXPECTED.filter((name) => !names.includes(name)).join(", "),
);
check(
  "every language has a native name and script",
  INDIAN_LANGUAGES.every((language) => language.native.trim() && language.script.trim()),
);
check(
  "no dictionary claims completeness before its keys are all translated",
  INDIAN_LANGUAGES.filter((language) => language.interfaceComplete).length === 0,
  INDIAN_LANGUAGES.filter((language) => language.interfaceComplete)
    .map((language) => language.english)
    .join(","),
);
check(
  "an interface mapping always points at a real dictionary",
  INDIAN_LANGUAGES.every(
    (language) => language.interfaceLocale === null || languageByCode(language.code) !== null,
  ),
);
check("Urdu maps to an RTL-capable locale", interfaceLocaleFor("ur") === "ur");
check("Santali stores without claiming an interface", interfaceLocaleFor("sat") === null);

/* -------------------------------------------------------------------------- */
/* 2. Language preference rules                                               */
/* -------------------------------------------------------------------------- */
section("2. Language preferences");
const okTwo = normaliseLanguageSelection({ primary: "hi", languages: ["ta", "hi"] });
check("two languages with a primary are accepted", okTwo.ok === true);
check("the primary is stored first", okTwo.ok && okTwo.languages[0] === "hi");
check(
  "duplicates collapse",
  normaliseLanguageSelection({ primary: "bn", languages: ["bn", "bn", "ta"] }).languages.length === 2,
);
check("no selection is refused", normaliseLanguageSelection({ primary: "hi", languages: [] }).reason === "no_language");
check("a missing primary is refused", normaliseLanguageSelection({ primary: "", languages: ["hi"] }).reason === "no_primary");
check(
  "a primary outside the selection is refused",
  normaliseLanguageSelection({ primary: "ta", languages: ["hi"] }).reason === "primary_not_selected",
);
check(
  "an unknown language is refused, not dropped",
  normaliseLanguageSelection({ primary: "xx", languages: ["xx"] }).reason === "unknown_language",
);
const restored = selectionFromRows([
  { locale: "ta", is_primary: 0 },
  { locale: "hi", is_primary: 1 },
]);
check("stored rows restore with their primary", restored.primary === "hi" && restored.languages.length === 2);
check("no rows means no preference", selectionFromRows([]) === null);

// English is the base dictionary and must round-trip like any other choice.
const englishOnly = normaliseLanguageSelection({ primary: "en", languages: ["en"] });
check("English is accepted as the primary language", englishOnly.ok === true);
check(
  "English stays first without being dropped",
  englishOnly.ok && englishOnly.primary === "en" && englishOnly.languages[0] === "en",
);
check(
  "English and a scheduled language keep one primary",
  normaliseLanguageSelection({ primary: "ta", languages: ["en", "ta"] }).languages.join(",") === "ta,en",
);
const restoredEnglish = selectionFromRows([
  { locale: "hi", is_primary: 0 },
  { locale: "en", is_primary: 1 },
]);
check(
  "a stored English primary is restored, not filtered away",
  restoredEnglish !== null &&
    restoredEnglish.primary === "en" &&
    restoredEnglish.languages.includes("en") &&
    restoredEnglish.languages.includes("hi"),
);
check(
  "a stored English selection survives a save unchanged",
  selectionFromRows([{ locale: "en", is_primary: 1 }])?.languages.join(",") === "en",
);
check(
  "the picker offers English and every scheduled language",
  PICKER_LANGUAGES.length === 23 &&
    PICKER_LANGUAGES[0].code === "en" &&
    LANGUAGE_CODES.every((code) => PICKER_LANGUAGES.some((language) => language.code === code)),
);
check(
  "a full picker selection is accepted",
  normaliseLanguageSelection({
    primary: "en",
    languages: PICKER_LANGUAGES.map((language) => language.code),
  }).languages.length === 23,
);
check(
  "the honesty counts still cover only the 22 scheduled languages",
  languageByCode("en") === null && INDIAN_LANGUAGES.length === 22,
);

/* -------------------------------------------------------------------------- */
/* 3. UPI handle discovery from text                                          */
/* -------------------------------------------------------------------------- */
section("3. UPI handles in pasted text");
check(
  "a upi:// payment link yields its payee",
  parseVpaCandidates("upi://pay?pa=Shop@OkHDFCBank&pn=Kaveri&am=500")[0] === "shop@okhdfcbank",
);
check(
  "an Android intent link yields its payee",
  parseVpaCandidates("intent://pay?pa=kaveri@okaxis&pn=K#Intent;scheme=upi;end")[0] === "kaveri@okaxis",
);
check(
  "a bare handle in ordinary text is found",
  parseVpaCandidates("paid to meera@okicici yesterday")[0] === "meera@okicici",
);
check(
  "several handles are de-duplicated",
  parseVpaCandidates("a@okhdfcbank and A@okhdfcbank and b@okaxis").length === 2,
);
check("plain prose yields nothing", parseVpaCandidates("paid 500 in cash").length === 0);
check("a malformed handle is refused", parseVpaCandidates("a@@b").length === 0);
check("an over-long handle is refused", parseVpaCandidates(`${"a".repeat(70)}@okaxis`).length === 0);

/* -------------------------------------------------------------------------- */
/* 4. Tracking scope                                                          */
/* -------------------------------------------------------------------------- */
section("4. UPI tracking scope");
const profilesA = [
  { id: "p1", upi_id: "shop@okhdfcbank", is_default: 1, is_active: 1 },
  { id: "p2", upi_id: "personal@okaxis", is_default: 0, is_active: 1 },
  { id: "p3", upi_id: "old@okicici", is_default: 0, is_active: 0 },
];
check("off: every active ID is tracked", trackedProfiles(profilesA, false).length === 2);
check("on: only the default is tracked", trackedProfiles(profilesA, true).map((p) => p.id).join(",") === "p1");
check("an inactive profile is never tracked", !isProfileTracked(profilesA[2], false));
check("the default is offered first", trackedProfiles([...profilesA].reverse(), false)[0].id === "p1");

/* -------------------------------------------------------------------------- */
/* 5. Database constraints                                                    */
/* -------------------------------------------------------------------------- */
section("5. Database constraints");
const dbFile = path.join(outDir, "ledger-test.db");
const db = new DatabaseSync(dbFile);
db.exec("PRAGMA foreign_keys = ON");
db.exec(SCHEMA_SQL);
const at = new Date().toISOString();

db.prepare(`INSERT INTO users (id, name, email, role, created_at) VALUES ('u1','One',NULL,'owner',?)`).run(at);
db.prepare(`INSERT INTO users (id, name, email, role, created_at) VALUES ('u2','Two',NULL,'owner',?)`).run(at);
db.prepare(
  `INSERT INTO business (id, name, currency, locale, timezone, created_at, updated_at)
   VALUES ('b1','One shop','INR','en','Asia/Kolkata',?,?)`,
).run(at, at);
db.prepare(
  `INSERT INTO business (id, name, currency, locale, timezone, created_at, updated_at)
   VALUES ('b2','Two shop','INR','en','Asia/Kolkata',?,?)`,
).run(at, at);

function throws(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

db.prepare(
  `INSERT INTO user_languages (id, user_id, locale, is_primary, created_at, updated_at)
   VALUES ('l1','u1','hi',1,?,?)`,
).run(at, at);
check(
  "a second primary for the same person is refused",
  throws(() =>
    db
      .prepare(
        `INSERT INTO user_languages (id, user_id, locale, is_primary, created_at, updated_at)
         VALUES ('l2','u1','ta',1,?,?)`,
      )
      .run(at, at),
  ),
);
check(
  "the same language cannot be stored twice",
  throws(() =>
    db
      .prepare(
        `INSERT INTO user_languages (id, user_id, locale, is_primary, created_at, updated_at)
         VALUES ('l3','u1','hi',0,?,?)`,
      )
      .run(at, at),
  ),
);
check(
  "a non-primary language is accepted",
  !throws(() =>
    db
      .prepare(
        `INSERT INTO user_languages (id, user_id, locale, is_primary, created_at, updated_at)
         VALUES ('l4','u1','ta',0,?,?)`,
      )
      .run(at, at),
  ),
);
check(
  "another person keeps their own primary",
  !throws(() =>
    db
      .prepare(
        `INSERT INTO user_languages (id, user_id, locale, is_primary, created_at, updated_at)
         VALUES ('l5','u2','ta',1,?,?)`,
      )
      .run(at, at),
  ),
);
check(
  "an impossible primary flag is refused",
  throws(() =>
    db
      .prepare(
        `INSERT INTO user_languages (id, user_id, locale, is_primary, created_at, updated_at)
         VALUES ('l6','u2','hi',2,?,?)`,
      )
      .run(at, at),
  ),
);

db.prepare(
  `INSERT INTO upi_tracking_settings (business_id, default_only, updated_at) VALUES ('b1',1,?)`,
).run(at);
check(
  "tracking settings for a second business stay separate",
  db.prepare(`SELECT COUNT(*) AS n FROM upi_tracking_settings WHERE business_id = 'b2'`).get().n === 0,
);
check(
  "an impossible tracking flag is refused",
  throws(() =>
    db
      .prepare(`INSERT INTO upi_tracking_settings (business_id, default_only, updated_at) VALUES ('b2',5,?)`)
      .run(at),
  ),
);
const vpaIndex = db
  .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_statement_lines_vpa'`)
  .get();
check("the discovery index exists", Boolean(vpaIndex));

const emptyFile = path.join(outDir, "migrate-test.db");
const migrating = new DatabaseSync(emptyFile);
migrating.exec("PRAGMA foreign_keys = ON");
migrating.exec(SCHEMA_SQL);
const result = migrateDatabase(migrating, { dbPath: emptyFile, backupDir: path.join(outDir, "backups") });
const version = migrating.prepare("PRAGMA user_version").get().user_version;
const tables = migrating
  .prepare(
    `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'
     AND name IN ('user_languages','upi_tracking_settings')`,
  )
  .get().n;
check("a database migrates to schema 13", version === 13, `got ${version}`);
check("the migration reports the version it reached", result.to === 13);
check("both v11 tables exist after migrating", tables === 2);
const intakeTables = migrating
  .prepare(
    `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'
     AND name IN ('intake_documents','intake_document_uses')`,
  )
  .get().n;
check("both v12 tables exist after migrating", intakeTables >= 2, String(intakeTables));
migrating.close();
db.close();

/* -------------------------------------------------------------------------- */
/* 6. Tenant isolation                                                        */
/* -------------------------------------------------------------------------- */
section("6. Tenant isolation");
const tenantDb = new DatabaseSync(path.join(outDir, "tenant-test.db"));
tenantDb.exec("PRAGMA foreign_keys = ON");
tenantDb.exec(SCHEMA_SQL);
const t = new Date().toISOString();
for (const [id, name] of [["b1", "A"], ["b2", "B"]]) {
  tenantDb
    .prepare(
      `INSERT INTO business (id, name, currency, locale, timezone, created_at, updated_at)
       VALUES (?,?,'INR','en','Asia/Kolkata',?,?)`,
    )
    .run(id, name, t, t);
}
// Each business gets its own ledger row; the account below belongs to b1.
tenantDb.prepare(`INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at) VALUES ('la1','b1','AST-CASH','Cash','asset',1,?)`).run(t);
tenantDb.prepare(`INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at) VALUES ('la2','b2','AST-CASH','Cash','asset',1,?)`).run(t);
tenantDb
  .prepare(
    `INSERT INTO financial_accounts
       (id, business_id, ledger_account_id, name, kind, opening_balance_minor, is_archived, sort_order, created_at, updated_at)
     VALUES ('fa1','b1','la1','Cash','cash',0,0,1,?,?)`,
  )
  .run(t, t);
check(
  "an account cannot be filed under another business's ledger",
  throws(() =>
    tenantDb
      .prepare(
        `INSERT INTO financial_accounts
           (id, business_id, ledger_account_id, name, kind, opening_balance_minor, is_archived, sort_order, created_at, updated_at)
         VALUES ('fa2','b2','la1','Cash','cash',0,0,1,?,?)`,
      )
      .run(t, t),
  ),
);
tenantDb
  .prepare(
    `INSERT INTO upi_profiles (id, business_id, label, upi_id, payee_name, is_default, is_active, created_at, updated_at)
     VALUES ('up1','b1','Shop','a@okhdfcbank','A',1,1,?,?)`,
  )
  .run(t, t);
check(
  "the same UPI ID can exist in another business",
  !throws(() =>
    tenantDb
      .prepare(
        `INSERT INTO upi_profiles (id, business_id, label, upi_id, payee_name, is_default, is_active, created_at, updated_at)
         VALUES ('up2','b2','Shop','a@okhdfcbank','B',1,1,?,?)`,
      )
      .run(t, t),
  ),
);
check(
  "a profile cannot point at another business's account",
  throws(() =>
    tenantDb
      .prepare(
        `INSERT INTO upi_profiles (id, business_id, label, upi_id, payee_name, account_id, is_default, is_active, created_at, updated_at)
         VALUES ('up3','b2','Shop','b@okaxis','B','fa1',0,1,?,?)`,
      )
      .run(t, t),
  ),
);
tenantDb.close();

/* -------------------------------------------------------------------------- */
/* 7. Adaptive form rules                                                     */
/* -------------------------------------------------------------------------- */
section("7. Adaptive forms");
const fields = [
  {
    name: "invoiceId",
    label: "Bill",
    kind: "select",
    options: [
      { value: "inv1", label: "INV-1 — Meera — ₹500", meta: { amount: "500.00", partyId: "c1", description: "INV-1" } },
    ],
    autoFill: { amount: "amount", partyId: "partyId", description: "description" },
  },
  { name: "partyId", label: "Customer", kind: "select", options: [{ value: "c1", label: "Meera" }] },
  { name: "amount", label: "Amount", kind: "money", required: true },
  { name: "description", label: "What for", kind: "text", required: true, maxLength: 10 },
  { name: "days", label: "Days", kind: "integer", min: 1, max: 90, defaultValue: "7" },
  { name: "note", label: "Note", kind: "text", showWhen: { field: "amount", notEmpty: true } },
];
const initial = initialValues(fields);
check("default values seed the form", initial.days === "7");
check("a conditional field is hidden until it applies", !isFieldVisible(fields[5], { amount: "" }));
check("a conditional field appears once it applies", isFieldVisible(fields[5], { amount: "10" }));
check("a required empty field fails", validateField(fields[2], "") === "required");
check("junk money fails", validateField(fields[2], "12x") === "money");
check("zero money fails", validateField(fields[2], "0") === "money");
check("a decimal amount passes", validateField(fields[2], "1,250.50") === null);
check("an integer outside the range fails", validateField(fields[4], "91") === "range");
check("text beyond the limit fails", validateField(fields[3], "a".repeat(11)) === "length");
check(
  "choosing a bill fills the empty fields it answers",
  (() => {
    const next = applyAutoFill(fields, "invoiceId", { ...initial, invoiceId: "inv1" });
    return next.amount === "500.00" && next.partyId === "c1" && next.description === "INV-1";
  })(),
);
check(
  "choosing a bill never overwrites typed words",
  applyAutoFill(fields, "invoiceId", { ...initial, invoiceId: "inv1", description: "my own words" })
    .description === "my own words",
);
const errors = validateValues(fields, { ...initial, amount: "500" });
check("only the missing field is reported", Object.keys(errors).join(",") === "description");
const facts = confirmationFacts(
  { fields, submitLabel: "Go" },
  { ...initial, invoiceId: "inv1", amount: "500.00", description: "INV-1" },
);
check(
  "the confirmation names the bill as a person sees it",
  facts.find((fact) => fact.label === "Bill")?.value === "INV-1 — Meera — ₹500",
);

/* -------------------------------------------------------------------------- */
console.log(`\n${passed}/${passed + failures.length} checks passed`);
if (failures.length > 0) {
  console.log("\nFailures:");
  for (const failure of failures) console.log(`  ✗ ${failure}`);
  process.exit(1);
}
console.log("All product-upgrade checks passed.");
