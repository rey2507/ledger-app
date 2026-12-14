#!/usr/bin/env node
/**
 * Khata — frontend/backend boundary check.
 *
 * The security boundary in this app is not "API routes versus components"; it is
 * "can this module reach the ledger". This script enforces that boundary
 * statically, before a build ships:
 *
 *   1. every privileged module carries the `server-only` marker;
 *   2. no `"use client"` module can reach one, except through a `"use server"`
 *      action module (which is a request boundary, not a shared import);
 *   3. no client module reads `process.env` or a `NEXT_PUBLIC_` value;
 *   4. every privileged server action and API route has an authorisation guard;
 *   5. the production browser bundle contains no database, secret or SQL marker.
 *
 * Exit 0 when the boundary holds, 1 when it does not.
 *
 *   node scripts/architecture.mjs            # this repository, strict
 *   node scripts/architecture.mjs --root DIR # a fixture tree (tests)
 *
 * Deliberately dependency-free: it parses imports with the same rules the
 * bundler uses for client/server classification, and it needs no network.
 */
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const rootIndex = argv.indexOf("--root");
const STRICT = !argv.includes("--fixture");
const ROOT = path.resolve(rootIndex >= 0 ? argv[rootIndex + 1] : path.join(import.meta.dirname, ".."));
const SRC = path.join(ROOT, "src");

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/* -------------------------------------------------------------------------- */
/* 1. The privileged module list                                              */
/* -------------------------------------------------------------------------- */

/**
 * Modules that own trusted execution: database, sessions, credentials, ledger
 * posting, tenant-scoped queries, provider credentials and acquisition storage.
 * Each must announce itself with `import "server-only"`.
 *
 * Shared, browser-safe modules are deliberately absent: money formatting, the
 * domain vocabulary, i18n, the UPI QR parser, folder file limits, phone
 * normalisation. If you add a module here, add the marker to it.
 */
const GUARDED = [
  "src/lib/db/",
  "src/lib/auth/context.ts",
  "src/lib/auth/session-store.ts",
  "src/lib/auth/password.ts",
  "src/lib/auth/bootstrap.ts",
  "src/lib/auth/rate-limit.ts",
  "src/lib/auth/throttle.ts",
  "src/lib/auth/recovery.ts",
  "src/lib/auth/cookie.ts",
  "src/lib/auth/verification/",
  "src/lib/ledger.ts",
  "src/lib/verification.ts",
  "src/lib/seed.ts",
  "src/lib/storage.ts",
  "src/lib/attachments/",
  "src/lib/config/paths.ts",
  "src/lib/queries/",
  "src/lib/acquisition/store.ts",
  "src/lib/acquisition/folder-store.ts",
  "src/lib/acquisition/sync-store.ts",
  "src/lib/acquisition/engine.ts",
  "src/lib/acquisition/adapters.ts",
  "src/lib/acquisition/suggest.ts",
  "src/lib/acquisition/sync.ts",
  "src/lib/acquisition/ai.ts",
  "src/lib/sms/service.ts",
  "src/lib/sms/devices.ts",
  "src/lib/sms/ai.ts",
  "src/lib/sms/ai-budget.ts",
  "src/lib/sms/crypto.ts",
  "src/lib/sms/match.ts",
  "src/lib/sms/reconcile.ts",
  "src/lib/upi/service.ts",
  "src/lib/parties/service.ts",
  "src/lib/parties/resolve.ts",
  "src/lib/languages/service.ts",
  "src/lib/assistant/answers.ts",
  "src/lib/intake/documents.ts",
  "src/lib/intake/prepare.ts",
  "src/lib/discovery/",
  "src/lib/intake/extract.ts",
  "src/lib/intake/document.ts",
  "src/lib/intake/source.ts",
  "src/lib/files/hash.ts",
];

/** Critical modules that must exist; a rename is a boundary review, not a refactor. */
const REQUIRED = [
  "src/lib/db/index.ts",
  "src/lib/auth/context.ts",
  "src/lib/auth/session-store.ts",
  "src/lib/ledger.ts",
  "src/lib/storage.ts",
  "src/lib/queries/dashboard.ts",
  "src/lib/queries/transactions.ts",
];

const isGuarded = (rel) =>
  GUARDED.some((pattern) => (pattern.endsWith("/") ? rel.startsWith(pattern) : rel === pattern));

/* -------------------------------------------------------------------------- */
/* 2. Module graph                                                            */
/* -------------------------------------------------------------------------- */

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const files = walk(SRC);
const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join("/");
const sources = new Map();
const clients = new Set();
const serverActions = new Set();

for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const key = rel(file);
  sources.set(key, { text, imports: parseImports(text) });
  if (/^\s*["']use client["']/m.test(text)) clients.add(key);
  if (/^\s*["']use server["']/m.test(text)) serverActions.add(key);
}

/**
 * Imports that survive to runtime in the browser. A clause that is only types is
 * erased by the compiler, so `import type { X } from "@/lib/db"` is not a leak.
 */
function parseImports(text) {
  const imports = [];
  for (const match of text.matchAll(/^\s*import\s+([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) {
    const clause = match[1].trim();
    const spec = match[2];
    if (/^type\s/.test(clause)) continue;
    if (/^\{\s*type\s+[^}]*\}$/.test(clause)) continue;
    imports.push(spec);
  }
  // Side-effect imports: `import "server-only"` is the marker itself; other bare
  // specifiers are packages, not local modules.
  for (const match of text.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) {
    imports.push(match[1]);
  }
  return imports;
}

function resolveSpecifier(fromRel, spec) {
  let base;
  if (spec.startsWith("@/")) base = path.join(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(path.join(ROOT, fromRel)), spec);
  else return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return rel(candidate);
  }
  return null;
}

const NODE_BUILTINS = /^(node:|fs$|path$|crypto$|os$|child_process$|zlib$)/;

/* -------------------------------------------------------------------------- */
/* 3. Checks                                                                  */
/* -------------------------------------------------------------------------- */

console.log(`Khata boundary check — ${ROOT}\n`);

/* 3a. Markers ------------------------------------------------------------- */
const guardedFiles = files.map(rel).filter(isGuarded);
const unmarked = guardedFiles.filter(
  (file) => !/^\s*import\s*["']server-only["'];?/m.test(sources.get(file).text),
);
check(
  "every privileged module imports server-only",
  unmarked.length === 0,
  unmarked.length ? unmarked.slice(0, 8).join(", ") + (unmarked.length > 8 ? ` (+${unmarked.length - 8})` : "") : `${guardedFiles.length} modules`,
);

if (STRICT) {
  const missing = REQUIRED.filter((file) => !fs.existsSync(path.join(ROOT, file)));
  check("critical server modules are present", missing.length === 0, missing.join(", "));
}

/* 3b. Client reachability -------------------------------------------------- */
const leaks = [];
for (const client of clients) {
  const seen = new Set();
  const stack = [[client, [client]]];
  while (stack.length) {
    const [from, chain] = stack.pop();
    if (seen.has(from)) continue;
    seen.add(from);
    for (const spec of sources.get(from)?.imports ?? []) {
      if (NODE_BUILTINS.test(spec)) {
        if (isGuarded(chain[chain.length - 1])) leaks.push({ client, why: `${spec} via ${chain.slice(-2).join(" > ")}` });
        continue;
      }
      const target = resolveSpecifier(from, spec);
      if (!target) continue;
      // A server action module is a request boundary: the browser calls it, it
      // never bundles it. Everything else must stay out of the client graph.
      if (serverActions.has(target)) continue;
      if (isGuarded(target)) {
        leaks.push({ client, why: `${target} (${chain.length - 1} hop) ${chain.slice(-3).join(" > ")}` });
        continue;
      }
      stack.push([target, [...chain, target]]);
    }
  }
}
check(
  "no client module reaches a privileged module",
  leaks.length === 0,
  leaks.length
    ? leaks.slice(0, 6).map((leak) => `${leak.client} -> ${leak.why}`).join(" | ")
    : `${clients.size} client modules traversed`,
);

/* 3c. Environment access --------------------------------------------------- */
const envInClient = [...clients].filter((file) => /process\.env/.test(sources.get(file).text));
check("no client module reads process.env", envInClient.length === 0, envInClient.join(", "));

const publicEnv = files
  .map((file) => ({ file: rel(file), text: sources.get(rel(file)).text }))
  .filter((entry) => /NEXT_PUBLIC_[A-Z0-9_]+/.test(entry.text));
check(
  "no NEXT_PUBLIC_ variables are used",
  publicEnv.length === 0,
  publicEnv.map((entry) => entry.file).join(", ") || "secrets stay server-side",
);

/* 3d. Server actions ------------------------------------------------------- */
/**
 * Actions that are allowed to have no workspace guard: they create the session
 * they later rely on (sign-in, OTP, recovery, invitation completion) or write a
 * browser preference cookie. Everything else must call `authorize()` or
 * `getWorkspace()` in its own body.
 */
const PUBLIC_ACTIONS = new Set([
  "src/lib/actions/auth.ts",
  "src/lib/actions/phone-auth.ts",
  "src/lib/actions/locale.ts",
  "src/lib/actions/theme.ts",
]);
const unguardedActions = [];
for (const file of [...serverActions].filter((file) => file.startsWith("src/lib/actions/"))) {
  if (PUBLIC_ACTIONS.has(file)) continue;
  const { text } = sources.get(file);
  const starts = [...text.matchAll(/^export\s+async\s+function\s+([A-Za-z0-9_]+)/gm)];
  starts.forEach((match, index) => {
    const body = text.slice(match.index, starts[index + 1]?.index ?? text.length);
    if (!/authorize\(|getWorkspace\(|requireWorkspace\(/.test(body)) {
      unguardedActions.push(`${file}:${match[1]}`);
    }
  });
}
check(
  "every privileged server action authorises",
  unguardedActions.length === 0,
  unguardedActions.join(", ") || "all guarded",
);

/* 3e. Route handlers ------------------------------------------------------- */
/**
 * Public by design, each with its own proof instead of a session:
 *   api/health              liveness only, no tenant data
 *   api/sms/register        one-time pairing code, exchanged for a device token
 *   login/truecaller/*      the sign-in flow itself
 * Everything else must resolve a workspace or a device token.
 *
 * A route may also carry a named proof of possession, which the list below lets
 * the check see: `trustedEnvelope(` accepts only an envelope that names this
 * project's Sentry DSN, on a public ingest route that holds no tenant data.
 */
const PUBLIC_ROUTES = new Set([
  "src/app/api/health/route.ts",
  "src/app/api/sms/register/route.ts",
  "src/app/login/truecaller/start/route.ts",
  "src/app/login/truecaller/status/route.ts",
  "src/app/login/truecaller/choose/route.ts",
  "src/app/login/truecaller/callback/route.ts",
]);
const routes = files.map(rel).filter((file) => /\/route\.ts$/.test(file));
const unguardedRoutes = routes.filter((file) => {
  if (PUBLIC_ROUTES.has(file)) return false;
  const { text } = sources.get(file);
  // `resolveSessionContext()` is the session lookup `getWorkspace()` wraps: a
  // route that has no cookie store (an API POST) may resolve the token itself
  // and must still reject a session that does not resolve.
  return !/getWorkspace\(|resolveSessionContext\(|authenticateDevice\(|trustedEnvelope\(|KHATA_IMPORT_TOKEN|KHATA_DIAG_TOKEN|requireWorkspace\(/.test(
    text,
  );
});
check(
  "every API route authenticates or proves possession",
  unguardedRoutes.length === 0,
  unguardedRoutes.join(", ") || `${routes.length} routes checked`,
);

/* 3f. Response cache policy ------------------------------------------------ */
/**
 * These routes answer with tenant data, operator diagnostics or a device token.
 * A cached response is a disclosure that outlives the request, so every API
 * route must say `no-store` for itself rather than inherit the default.
 */
const apiRoutes = routes.filter((file) => file.startsWith("src/app/api/"));
const cacheable = apiRoutes.filter((file) => !/no-store/i.test(sources.get(file).text));
check(
  "every API route forbids caching",
  cacheable.length === 0,
  cacheable.join(", ") || `${apiRoutes.length} routes declare no-store`,
);

/* 3g. Credential literals -------------------------------------------------- */
/**
 * A secret committed to source is a secret that is already burned. These shapes
 * are the ones a copy-paste actually produces; the check is deliberately narrow
 * so it never fails on ordinary vocabulary.
 */
const SECRET_SHAPES = [
  { name: "OpenAI-style key", pattern: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { name: "AWS access key id", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "Slack token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: "private key block", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];
const scannedForSecrets = [...files.map(rel), "next.config.ts"];
const secretHits = [];
for (const file of scannedForSecrets) {
  const absolute = path.join(ROOT, file);
  if (!fs.existsSync(absolute)) continue;
  const text = fs.readFileSync(absolute, "utf8");
  for (const shape of SECRET_SHAPES) {
    if (shape.pattern.test(text)) secretHits.push(`${file}: ${shape.name}`);
  }
}
check(
  "no provider credential is committed to source",
  secretHits.length === 0,
  secretHits.slice(0, 6).join(", ") || `${SECRET_SHAPES.length} credential shapes absent`,
);

if (STRICT) {
  // A header policy that is not wired up protects nothing, and its absence is
  // silent. This is the one line that makes it fail loudly instead.
  const configPath = path.join(ROOT, "next.config.ts");
  const configText = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
  check(
    "security headers apply to every route",
    /securityHeaders\(/.test(configText) && /source:\s*["']\/:path\*["']/.test(configText),
    "next.config.ts headers()",
  );
}

/* 3h. Browser bundle ------------------------------------------------------- */
const STATIC = path.join(ROOT, ".next", "static");
if (fs.existsSync(STATIC)) {
  const MARKERS = [
    "node:sqlite",
    "better-sqlite3",
    "KHATA_",
    "OPENAI_API_KEY",
    "password_hash",
    "CREATE TABLE",
    "scrypt$",
  ];
  const hits = [];
  const maps = [];
  (function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(full);
      else if (entry.name.endsWith(".map")) maps.push(rel(full));
      else if (/\.(js|css|html)$/.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        for (const marker of MARKERS) {
          if (text.includes(marker)) hits.push(`${rel(full)}: ${marker}`);
        }
      }
    }
  })(STATIC);
  check(
    "production browser bundle carries no server or secret markers",
    hits.length === 0,
    hits.slice(0, 6).join(", ") || "clean",
  );
  check("no browser source maps are published", maps.length === 0, maps.slice(0, 4).join(", ") || "none");
} else {
  console.log("  SKIP  browser bundle scan — no .next/static (run npm run build first)");
}

/* -------------------------------------------------------------------------- */
/* Report                                                                     */
/* -------------------------------------------------------------------------- */

const failed = results.filter((entry) => !entry.ok);
console.log(
  `\n${failed.length === 0 ? "Boundary holds." : `${failed.length} boundary violation(s).`}`,
);
process.exit(failed.length === 0 ? 0 : 1);
