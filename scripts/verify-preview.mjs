/**
 * Checks a published deployment over HTTP with a real session cookie.
 *
 * The cookie is read from .logs/qa-session.json (written by export-to-d1.mjs
 * --session) so no credential is printed to a terminal or a chat. Signed-out
 * behaviour is checked first; then every authenticated page and API is fetched
 * with the session.
 *
 *   node scripts/verify-preview.mjs --url https://<preview-host>
 */
import fs from "node:fs";

const args = process.argv.slice(2);
const urlIndex = args.indexOf("--url");
const origin = (urlIndex >= 0 ? args[urlIndex + 1] : "").replace(/\/$/, "");
if (!origin) {
  console.error("--url is required");
  process.exit(2);
}

let cookie = "";
try {
  const session = JSON.parse(fs.readFileSync(".logs/qa-session.json", "utf8"));
  cookie = `khata_session=${session.token}`;
} catch {
  console.error("no .logs/qa-session.json; run export-to-d1.mjs --session first");
  process.exit(2);
}

const pages = ["/", "/transactions", "/reports", "/customers", "/suppliers", "/accounts", "/settings"];
const results = [];

async function hit(path, withCookie, expect) {
  const response = await fetch(`${origin}${path}`, {
    redirect: "manual",
    headers: withCookie ? { cookie } : {},
  });
  const body = await response.text();
  const ok = Array.isArray(expect) ? expect.includes(response.status) : response.status === expect;
  results.push({ path, withCookie, status: response.status, ok, body });
  return { response, body, ok };
}

async function main() {
  // Signed out: protected pages redirect, the login page renders, health is 200.
  await hit("/", false, 307);
  const login = await hit("/login", false, 200);
  results.push({
    path: "/login contains the form",
    withCookie: false,
    status: login.response.status,
    ok: /password/i.test(login.body),
    body: "",
  });
  const health = await fetch(`${origin}/api/health`).then(async (r) => ({
    status: r.status,
    json: await r.json().catch(() => ({})),
  }));
  results.push({
    path: "/api/health",
    withCookie: false,
    status: health.status,
    ok: health.status === 200 && health.json.database === "ok",
    body: "",
  });
  results.push({
    path: `/api/health driver=${health.json.driver} storage=${health.json.storage} schema=${health.json.schemaVersion} businesses=${health.json.businesses}`,
    withCookie: false,
    status: health.status,
    ok: health.json.driver === "d1" && health.json.storage === "r2",
    body: "",
  });

  // Signed in: every page renders, and the assistant API answers.
  for (const page of pages) await hit(page, true, 200);
  await hit("/api/assistant/summary", true, 200);

  const dashboard = results.find((row) => row.path === "/" && row.withCookie);
  results.push({
    path: "/ dashboard shows the imported ledger",
    withCookie: true,
    status: 200,
    ok: /Kaveri/i.test(dashboard?.body ?? ""),
    body: "",
  });

  for (const row of results) {
    console.log(`  ${row.ok ? "PASS" : "FAIL"}  ${row.withCookie ? "auth" : "anon"} ${row.path} → ${row.status}`);
  }
  const failed = results.filter((row) => !row.ok);
  console.log(`\n${results.length - failed.length} passed · ${failed.length} failed`);
  if (failed.length) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
