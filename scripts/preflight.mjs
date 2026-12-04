#!/usr/bin/env node
/**
 * Khata — preflight for a Node deployment.
 *
 * Run before `npm start`, and again after a restore. It answers the questions a
 * hosting failure usually turns out to be one of:
 *
 *   · is this a Node version with node:sqlite?
 *   · can the process write to its data and upload directories?
 *   · does the ledger open, and is it internally consistent?
 *   · is the production configuration coherent (origins, cookie, credentials)?
 *
 * Exit 0 when the process can serve, 1 when it cannot. Warnings do not fail.
 *
 *   node scripts/preflight.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describePaths } from "./lib/paths.mjs";

const paths = describePaths();
const checks = [];
const check = (name, ok, detail = "", level = "error") => {
  checks.push({ name, ok, detail, level });
};
const warn = (name, ok, detail = "") => check(name, ok, detail, "warn");

/* Node runtime ---------------------------------------------------- */
const [major, minor] = process.versions.node.split(".").map(Number);
const hasNodeSqlite = major > 22 || (major === 22 && minor >= 5);
check(
  "Node.js supports node:sqlite",
  hasNodeSqlite,
  `running ${process.versions.node}; 22.5+ required`,
);
check("Node.js major version is supported", major >= 22, `running ${process.versions.node}`);

/* Directories ----------------------------------------------------- */
function writable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.preflight-${process.pid}`);
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
    return true;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const dataWritable = writable(paths.dataDir);
check("data directory is writable", dataWritable === true, `${paths.dataDir}${dataWritable === true ? "" : ` — ${dataWritable}`}`);

const uploadsWritable = writable(paths.uploadDir);
check(
  "upload directory is writable",
  uploadsWritable === true,
  `${paths.uploadDir}${uploadsWritable === true ? "" : ` — ${uploadsWritable}`}`,
);

const backupsWritable = writable(paths.backupDir);
check(
  "backup directory is writable",
  backupsWritable === true,
  `${paths.backupDir}${backupsWritable === true ? "" : ` — ${backupsWritable}`}`,
);

if (process.env.KHATA_DATA_DIR) {
  // A relative data dir would move with the working directory, which is exactly
  // how a container silently loses its ledger on the next release.
  warn(
    "KHATA_DATA_DIR is absolute",
    path.isAbsolute(process.env.KHATA_DATA_DIR),
    `set to "${process.env.KHATA_DATA_DIR}"`,
  );
}

/* Database -------------------------------------------------------- */
if (!fs.existsSync(paths.dbPath)) {
  warn(
    "ledger exists",
    false,
    `no file at ${paths.dbPath}; it will be created and seeded on first request`,
  );
} else {
  let db;
  try {
    db = new DatabaseSync(paths.dbPath, { readOnly: true });
    const integrity = String(
      Object.values(db.prepare("PRAGMA integrity_check").get() ?? {})[0] ?? "unknown",
    );
    check("ledger integrity_check", integrity === "ok", integrity);

    const fk = db.prepare("PRAGMA foreign_key_check").all();
    check("ledger foreign keys resolve", fk.length === 0, `${fk.length} violations`);

    const version = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
    check("ledger schema is current", version === 2, `v${version} (expected v2)`);

    const totals = db
      .prepare(
        "SELECT COALESCE(SUM(debit_minor),0) AS d, COALESCE(SUM(credit_minor),0) AS c FROM journal_lines",
      )
      .get();
    check(
      "debits equal credits",
      Number(totals.d) === Number(totals.c),
      `${totals.d} vs ${totals.c}`,
    );

    const businesses = Number(db.prepare("SELECT COUNT(*) AS n FROM business").get()?.n ?? 0);
    if (businesses === 0) {
      warn("ledger has a business", false, "empty ledger; it will be seeded on first request");
    }
  } catch (error) {
    check("ledger opens", false, error instanceof Error ? error.message : String(error));
  } finally {
    db?.close();
  }
}

/* Production configuration ---------------------------------------- */
const production = process.env.NODE_ENV === "production";
check("NODE_ENV is production for a deployment", production, process.env.NODE_ENV ?? "(unset)", "warn");

const origins = (process.env.KHATA_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const wildcards = origins.filter((origin) => origin.includes("*"));

if (production) {
  check(
    "no wildcard origins in production",
    wildcards.length === 0,
    wildcards.join(", ") || "none",
  );
  check(
    "session cookie is Secure",
    process.env.KHATA_COOKIE_SECURE !== "0",
    process.env.KHATA_COOKIE_SECURE === "0" ? "KHATA_COOKIE_SECURE=0 must not be used in production" : "ok",
  );
}

warn(
  "KHATA_ALLOWED_ORIGINS lists exact hostnames",
  origins.length > 0 && wildcards.length === 0,
  origins.length === 0
    ? "unset: Next.js falls back to same-origin checks, which is correct only when the proxy forwards the original Host header"
    : origins.join(", "),
);

const credentials = path.join(path.dirname(paths.dbPath), "initial-credentials.txt");
warn(
  "first-run credential file has been removed",
  !fs.existsSync(credentials),
  fs.existsSync(credentials) ? `${credentials} still exists — sign in, then delete it` : "removed",
);

warn(
  "ledger is outside the build output",
  !paths.dataDir.includes(`${path.sep}.next${path.sep}`),
  paths.dataDir,
);

if (process.env.KHATA_INITIAL_PASSWORD) {
  warn("KHATA_INITIAL_PASSWORD is unset after first boot", false, "the variable is still set");
}

/* Report ---------------------------------------------------------- */
const failed = checks.filter((entry) => !entry.ok && entry.level === "error");
const warned = checks.filter((entry) => !entry.ok && entry.level === "warn");

console.log(`Khata preflight — node ${process.versions.node} · ${os.platform()} ${os.arch()}`);
for (const entry of checks) {
  const mark = entry.ok ? "PASS" : entry.level === "warn" ? "WARN" : "FAIL";
  console.log(`  ${mark}  ${entry.name}${entry.detail ? ` — ${entry.detail}` : ""}`);
}
console.log(`\n${failed.length === 0 ? "Ready to serve." : `${failed.length} blocking problem(s).`}${warned.length ? ` ${warned.length} warning(s).` : ""}`);

process.exit(failed.length === 0 ? 0 : 1);
