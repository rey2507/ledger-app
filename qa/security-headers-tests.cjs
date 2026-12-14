#!/usr/bin/env node
/**
 * Security response headers — enforcement tests.
 *
 * The policy is only worth having if it keeps the properties it was written for
 * and does not quietly acquire a weaker one. These assertions are the ones that
 * would break in a real incident:
 *
 *   1. production never serves 'unsafe-eval' and never allows framing;
 *   2. production HSTS is present and long enough to matter;
 *   3. development keeps preview framing and the HMR client, but is still not a
 *      blanket policy (object-src, base-uri and form-action stay locked);
 *   4. the features the app genuinely needs — camera for QR, data: for QR/OCR
 *      images, blob: for the tesseract worker — remain allowed, so applying the
 *      policy does not silently break the app.
 *
 *   node qa/security-headers-tests.cjs
 */
const path = require("node:path");
require("./lib/ts-hook.cjs");
const { ROOT } = require("./lib/ts-hook.cjs");

const {
  securityHeaders,
  contentSecurityPolicy,
  EVIDENCE_CONTENT_SECURITY_POLICY,
} = require(path.join(ROOT, "src", "lib", "security", "headers.ts"));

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

function parse(policy) {
  const map = new Map();
  for (const part of policy.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [directive, ...sources] = trimmed.split(/\s+/);
    map.set(directive, sources.join(" "));
  }
  return map;
}

function headersToMap(list) {
  const map = new Map();
  for (const header of list) map.set(header.key.toLowerCase(), header.value);
  return map;
}

const prodPolicy = contentSecurityPolicy("production");
const devPolicy = contentSecurityPolicy("development");
const prod = parse(prodPolicy);
const dev = parse(devPolicy);
const prodHeaders = headersToMap(securityHeaders({ nodeEnv: "production" }));
const devHeaders = headersToMap(securityHeaders({ nodeEnv: "development" }));

console.log("Security headers — production\n");

check("production CSP has default-src 'self'", prod.get("default-src") === "'self'");
check(
  "production CSP never allows unsafe-eval",
  !prodPolicy.includes("'unsafe-eval'"),
  "no eval for inline bootstrap",
);
check(
  "production CSP allows only same-origin scripts",
  (prod.get("script-src") ?? "").split(" ").every((source) => ["'self'", "'unsafe-inline'"].includes(source)),
  prod.get("script-src"),
);
check("production CSP blocks plugins", prod.get("object-src") === "'none'");
check("production CSP pins base-uri", prod.get("base-uri") === "'self'");
check("production CSP pins form-action", prod.get("form-action") === "'self'");
check("production refuses to be framed", prod.get("frame-ancestors") === "'none'");
check(
  "production frame-ancestors allows no scheme wildcard",
  !/https:|http:|file:|\*/.test(prod.get("frame-ancestors") ?? ""),
  prod.get("frame-ancestors"),
);
check(
  "production connect-src stays same-origin",
  !/ws:|wss:/.test(prod.get("connect-src") ?? ""),
  prod.get("connect-src"),
);
check(
  "production HSTS is present for two years with subdomains",
  /max-age=63072000/.test(prodHeaders.get("strict-transport-security") ?? "") &&
    /includeSubDomains/.test(prodHeaders.get("strict-transport-security") ?? ""),
  prodHeaders.get("strict-transport-security"),
);
check("production sends nosniff", prodHeaders.get("x-content-type-options") === "nosniff");
check(
  "production sets a referrer policy",
  prodHeaders.get("referrer-policy") === "strict-origin-when-cross-origin",
);
check(
  "production denies unneeded platform features",
  /geolocation=\(\)/.test(prodHeaders.get("permissions-policy") ?? "") &&
    /payment=\(\)/.test(prodHeaders.get("permissions-policy") ?? ""),
  prodHeaders.get("permissions-policy"),
);
check(
  "production keeps camera for QR scanning",
  /camera=\(self\)/.test(prodHeaders.get("permissions-policy") ?? ""),
);
check(
  "production allows the microphone only to this origin",
  /microphone=\(self\)/.test(prodHeaders.get("permissions-policy") ?? "") &&
    !/microphone=\*/.test(prodHeaders.get("permissions-policy") ?? "") &&
    !/microphone=\(\)/.test(prodHeaders.get("permissions-policy") ?? ""),
  prodHeaders.get("permissions-policy"),
);
check(
  "production allows on-device speech recognition only to this origin",
  /on-device-speech-recognition=\(self\)/.test(
    prodHeaders.get("permissions-policy") ?? "",
  ) && !/on-device-speech-recognition=\*/.test(prodHeaders.get("permissions-policy") ?? ""),
  prodHeaders.get("permissions-policy"),
);
check(
  "production forbids cross-origin subresource embedding",
  prodHeaders.get("cross-origin-resource-policy") === "same-origin",
);

console.log("\nSecurity headers — development\n");

check("development sends no HSTS", !devHeaders.has("strict-transport-security"));
check(
  "development keeps preview framing working",
  (dev.get("frame-ancestors") ?? "") !== "'none'" && /'self'/.test(dev.get("frame-ancestors") ?? ""),
  dev.get("frame-ancestors"),
);
check(
  "development allows the HMR client",
  /'unsafe-eval'/.test(devPolicy) && /ws:/.test(dev.get("connect-src") ?? ""),
);
check("development still blocks plugins", dev.get("object-src") === "'none'");
check("development still pins base-uri and form-action",
  dev.get("base-uri") === "'self'" && dev.get("form-action") === "'self'");
check("development still sends nosniff", devHeaders.get("x-content-type-options") === "nosniff");

console.log("\nSecurity headers — application features\n");

check(
  "QR codes and OCR pages can render as data: images",
  /data:/.test(prod.get("img-src") ?? ""),
  prod.get("img-src"),
);
check(
  "the OCR client can fetch page data: URLs",
  /data:/.test(prod.get("connect-src") ?? ""),
);
check(
  "the tesseract worker can boot from a blob",
  /blob:/.test(prod.get("worker-src") ?? "") && /'self'/.test(prod.get("worker-src") ?? ""),
  prod.get("worker-src"),
);
check(
  "self-hosted fonts are allowed",
  /'self'/.test(prod.get("font-src") ?? ""),
  prod.get("font-src"),
);
check(
  "the PWA manifest is same-origin",
  prod.get("manifest-src") === "'self'",
);

// Evidence is served inline, so it must not be able to act as a document in
// this origin. This is the policy a regression would silently drop.
const evidence = parse(EVIDENCE_CONTENT_SECURITY_POLICY);
check(
  "evidence responses are sandboxed",
  evidence.has("sandbox") &&
    evidence.has("default-src") &&
    evidence.get("default-src") === "'none'",
  EVIDENCE_CONTENT_SECURITY_POLICY,
);
check(
  "evidence can load no scripts, styles or subresources",
  !evidence.has("script-src") && !evidence.has("style-src") && !evidence.has("img-src"),
);
check(
  "evidence policy is stricter than the application policy",
  evidence.get("default-src") !== prod.get("default-src"),
  `evidence ${evidence.get("default-src")} vs app ${prod.get("default-src")}`,
);

console.log("\nSecurity headers — policy shape\n");

const directives = [];
for (const part of prodPolicy.split(";")) {
  const trimmed = part.trim();
  if (trimmed) directives.push(trimmed.split(/\s+/)[0]);
}
check(
  "no directive is repeated",
  new Set(directives).size === directives.length,
  `${directives.length} directives`,
);
check(
  "no directive has an empty value",
  [...prod.entries()].every(([, value]) => value.length > 0),
);
check(
  "no header key is duplicated",
  securityHeaders({ nodeEnv: "production" }).length === prodHeaders.size,
);
check("no default-src wildcard", !/\*/.test(prod.get("default-src") ?? ""));

console.log(
  `\n${failures.length === 0 ? `All ${passed} header checks passed.` : `${failures.length} header violation(s).`}`,
);
process.exit(failures.length === 0 ? 0 : 1);
