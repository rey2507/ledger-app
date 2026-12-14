#!/usr/bin/env node
/**
 * Frontend/backend boundary — enforcement tests.
 *
 * The point of an architecture check is that it fails. This suite proves both
 * directions against fixture trees, so the four ways a boundary breaks are known
 * to be caught:
 *
 *   1. a client module importing a privileged module (directly or two hops away)
 *   2. a privileged module that lost its `server-only` marker
 *   3. a client module reading environment variables
 *   4. a secret or SQL marker reaching the browser bundle
 *
 * It also checks the escape hatch is real: a `"use server"` action module is a
 * request boundary, so a client importing an action stays allowed, while the
 * database module behind it stays unmarked in the client graph.
 *
 * Then it runs the same checker over this repository.
 *
 *   node qa/boundary-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const CHECKER = path.join(ROOT, "scripts", "architecture.mjs");

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failures.push(detail ? `${name} — ${detail}` : name);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}
function section(title) {
  console.log(`\n—— ${title}`);
}

function fixture(files, extraDirs = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "khata-boundary-"));
  for (const [relPath, text] of Object.entries(files)) {
    const full = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
  for (const extra of extraDirs) fs.mkdirSync(path.join(dir, extra), { recursive: true });
  return dir;
}

function runChecker(dir) {
  const result = spawnSync(process.execPath, [CHECKER, "--root", dir, "--fixture"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

const MARKED = 'import "server-only";\n\nexport const secret = "server";\n';

/* -------------------------------------------------------------------------- */
/* 1. The repository itself                                                   */
/* -------------------------------------------------------------------------- */

section("1. This repository");
{
  const result = spawnSync(process.execPath, [CHECKER], { encoding: "utf8", timeout: 120_000 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  check("architecture check exits 0", result.status === 0, result.status === 0 ? "" : output.slice(-800));
  check("marker check ran", /every privileged module imports server-only\s+—/.test(output));
  check("reachability check ran", /no client module reaches a privileged module\s+—/.test(output));
  const guarded = /every privileged module imports server-only\s+—\s+(\d+) modules/.exec(output);
  check("privileged modules are guarded", !!guarded && Number(guarded[1]) >= 30, guarded ? `${guarded[1]} modules` : "not reported");
}

/* -------------------------------------------------------------------------- */
/* 2. A direct client import of the database                                  */
/* -------------------------------------------------------------------------- */

section("2. Direct client import");
{
  const dir = fixture({
    "src/lib/db/index.ts": MARKED,
    'src/components/card.tsx': '"use client";\n\nimport { secret } from "@/lib/db";\n\nexport const Card = () => secret;\n',
  });
  const { status, output } = runChecker(dir);
  check("a client import of @/lib/db fails the check", status === 1, `exit ${status}`);
  check("the failure names the client module", /components\/card\.tsx/.test(output));
  fs.rmSync(dir, { recursive: true, force: true });
}

/* -------------------------------------------------------------------------- */
/* 3. A two-hop import through a harmless-looking helper                      */
/* -------------------------------------------------------------------------- */

section("3. Indirect client import");
{
  const dir = fixture({
    "src/lib/db/index.ts": MARKED,
    "src/lib/format-money.ts": 'import { secret } from "./db";\nexport const money = () => secret;\n',
    'src/components/card.tsx': '"use client";\n\nimport { money } from "@/lib/format-money";\n\nexport const Card = () => money();\n',
  });
  const { status, output } = runChecker(dir);
  check("a two-hop client import fails the check", status === 1, `exit ${status}`);
  check("the path is reported", /db\/index\.ts/.test(output));
  fs.rmSync(dir, { recursive: true, force: true });
}

/* -------------------------------------------------------------------------- */
/* 4. The server action escape hatch                                          */
/* -------------------------------------------------------------------------- */

section("4. Server action boundary");
{
  const dir = fixture({
    "src/lib/db/index.ts": MARKED,
    "src/lib/actions/save.ts":
      '"use server";\n\nimport { authorize } from "@/lib/auth/context";\nimport { secret } from "@/lib/db";\n\nexport async function save() {\n  const context = await authorize("business:write");\n  return { secret, context };\n}\n',
    'src/components/form.tsx': '"use client";\n\nimport { save } from "@/lib/actions/save";\n\nexport const Form = () => save;\n',
  });
  const { status, output } = runChecker(dir);
  check("a client importing a server action is allowed", status === 0, `exit ${status}`);
  check(
    "the action module itself is not required to be marked",
    !/privileged module imports server-only[^\n]*save\.ts/.test(output),
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

/* -------------------------------------------------------------------------- */
/* 5. An unmarked privileged module                                           */
/* -------------------------------------------------------------------------- */

section("5. Missing server-only marker");
{
  const dir = fixture({
    "src/lib/queries/accounts.ts": "export const accounts = [];\n",
  });
  const { status, output } = runChecker(dir);
  check("an unmarked query module fails the check", status === 1, `exit ${status}`);
  check("the module is named", /queries\/accounts\.ts/.test(output));
  fs.rmSync(dir, { recursive: true, force: true });
}

/* -------------------------------------------------------------------------- */
/* 6. Environment access in client code                                       */
/* -------------------------------------------------------------------------- */

section("6. Environment access");
{
  const dir = fixture({
    'src/components/badge.tsx': '"use client";\n\nexport const version = process.env.KHATA_VERSION;\n',
  });
  const { status, output } = runChecker(dir);
  check("process.env in a client module fails the check", status === 1, `exit ${status}`);

  const publicDir = fixture({
    "src/lib/config.ts": "export const url = process.env.NEXT_PUBLIC_API_URL;\n",
  });
  const publicRun = runChecker(publicDir);
  check("a NEXT_PUBLIC_ variable fails the check", publicRun.status === 1, `exit ${publicRun.status}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(publicDir, { recursive: true, force: true });
}

/* -------------------------------------------------------------------------- */
/* 7. A secret in the browser bundle                                          */
/* -------------------------------------------------------------------------- */

section("7. Bundle scan");
{
  const dir = fixture(
    {
      "src/lib/db/index.ts": MARKED,
      ".next/static/chunks/app.js": 'const config={key:process.env.OPENAI_API_KEY,db:"node:sqlite"};',
    },
    [".next/static"],
  );
  const { status, output } = runChecker(dir);
  check("a provider key in a browser chunk fails the check", status === 1, `exit ${status}`);
  check("the marker is reported", /OPENAI_API_KEY/.test(output));

  const clean = fixture({
    "src/lib/db/index.ts": MARKED,
    ".next/static/chunks/app.js": "const label='Saved';",
  });
  const cleanRun = runChecker(clean);
  check("a clean bundle passes", cleanRun.status === 0, `exit ${cleanRun.status}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(clean, { recursive: true, force: true });
}

/* -------------------------------------------------------------------------- */
/* 8. Unguarded server action                                                 */
/* -------------------------------------------------------------------------- */

section("8. Unguarded server action");
{
  const unguarded = fixture({
    "src/lib/db/index.ts": MARKED,
    "src/lib/actions/quiet.ts": '"use server";\n\nexport async function wipe(formData) {\n  return formData;\n}\n',
  });
  const run = runChecker(unguarded);
  check("an action with no authorisation fails the check", run.status === 1, `exit ${run.status}`);
  check("the action is named", /quiet\.ts:wipe/.test(run.output));

  const guarded = fixture({
    "src/lib/db/index.ts": MARKED,
    "src/lib/actions/quiet.ts": '"use server";\n\nimport { authorize } from "@/lib/auth/context";\n\nexport async function wipe() {\n  const context = await authorize("business:write");\n  return context;\n}\n',
  });
  const guardedRun = runChecker(guarded);
  check("an authorised action passes", guardedRun.status === 0, `exit ${guardedRun.status}`);
  fs.rmSync(unguarded, { recursive: true, force: true });
  fs.rmSync(guarded, { recursive: true, force: true });
}

/* -------------------------------------------------------------------------- */
/* 9. Route proof                                                             */
/* -------------------------------------------------------------------------- */

section("9. API route proof");
{
  const bare = fixture({
    "src/lib/db/index.ts": MARKED,
    "src/app/api/quiet/route.ts": "export async function POST() {\n  return new Response(null, { status: 204 });\n}\n",
  });
  const bareRun = runChecker(bare);
  check("a route with no proof fails the check", bareRun.status === 1, `exit ${bareRun.status}`);
  check("the route is named", /api\/quiet\/route\.ts/.test(bareRun.output));

  const proved = fixture({
    "src/lib/db/index.ts": MARKED,
    "src/app/api/quiet/route.ts":
      "function trustedEnvelope(body) {\n  return body.length > 0;\n}\n\nexport async function POST(request) {\n  if (!trustedEnvelope(await request.text())) return new Response(null, { status: 400 });\n  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });\n}\n",
  });
  const provedRun = runChecker(proved);
  check("a route with a named possession proof passes", provedRun.status === 0, `exit ${provedRun.status}`);
  fs.rmSync(bare, { recursive: true, force: true });
  fs.rmSync(proved, { recursive: true, force: true });
}

/* -------------------------------------------------------------------------- */
/* 10. Result                                                                 */
/* -------------------------------------------------------------------------- */

console.log(
  `\n${failures.length === 0 ? "All boundary checks behave as intended." : `${failures.length} boundary test(s) failed.`}`,
);
console.log(`  ${passed} passed, ${failures.length} failed`);
process.exit(failures.length === 0 ? 0 : 1);
