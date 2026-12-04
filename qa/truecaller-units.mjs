#!/usr/bin/env node
/**
 * Truecaller protocol units — the pure rules, with no server and no database.
 *
 * What this proves, against the exact shapes Truecaller documents:
 *   - a documented profile response yields exactly one E.164 Indian number;
 *   - malformed, ambiguous, foreign and empty profiles yield none;
 *   - the scheme-less `endpoint` is normalised, while every foreign, plaintext,
 *     lookalike and userinfo host is refused;
 *   - `requestNonce` bounds and charset;
 *   - every stage code maps to the one coarse class the browser may see.
 *
 * What this does NOT prove: that Truecaller issued a token. Only a real
 * approval on a real device can prove that; `qa/truecaller-flow.cjs` covers the
 * route-level state machine and `docs/truecaller-integration.md` states the
 * remaining gap explicitly.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "tc-units-"));

const tsc = path.join(root, "node_modules", ".bin", "tsc");
execFileSync(
  fs.existsSync(tsc) ? tsc : "npx",
  fs.existsSync(tsc)
    ? [
        "src/lib/auth/verification/truecaller-parse.ts",
        "--outDir",
        outDir,
        "--rootDir",
        "src/lib/auth",
        "--module",
        "commonjs",
        "--target",
        "es2022",
        "--moduleResolution",
        "node",
        "--skipLibCheck",
      ]
    : [
        "tsc",
        "src/lib/auth/verification/truecaller-parse.ts",
        "--outDir",
        outDir,
        "--rootDir",
        "src/lib/auth",
        "--module",
        "commonjs",
        "--target",
        "es2022",
        "--moduleResolution",
        "node",
        "--skipLibCheck",
      ],
  { cwd: root, stdio: "inherit" },
);

const require = createRequire(import.meta.url);
const {
  truecallerEndpoint,
  verifiedPhoneFromProfile,
  classifyTruecallerFailure,
  isValidTruecallerNonce,
} = require(path.join(outDir, "verification", "truecaller-parse.js"));

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition) });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

// ── 1. Documented profile response ────────────────────────────────────────
// Truecaller's own sample: {"phoneNumbers":["919999999999"]} — country code, no plus.
check("the documented profile yields +91 E.164",
  verifiedPhoneFromProfile({ phoneNumbers: ["919999999999"] }) === "+919999999999");
check("a plus-prefixed number is accepted",
  verifiedPhoneFromProfile({ phoneNumbers: ["+91 98765 43210"] }) === "+919876543210");
check("a trunk-prefixed number is accepted",
  verifiedPhoneFromProfile({ phoneNumbers: ["09876543210"] }) === "+919876543210");
check("one usable number wins over an unusable sibling",
  verifiedPhoneFromProfile({ phoneNumbers: ["abc", "919812345678"] }) === "+919812345678");

// ── 2. Malformed / ambiguous profiles ─────────────────────────────────────
check("two different numbers are ambiguous and refused",
  verifiedPhoneFromProfile({ phoneNumbers: ["919999999999", "918888888888"] }) === null);
check("an empty list is refused", verifiedPhoneFromProfile({ phoneNumbers: [] }) === null);
check("a missing list is refused", verifiedPhoneFromProfile({}) === null);
check("a non-array list is refused",
  verifiedPhoneFromProfile({ phoneNumbers: "919999999999" }) === null);
check("numeric entries are refused",
  verifiedPhoneFromProfile({ phoneNumbers: [919999999999] }) === null);
check("a foreign number is refused",
  verifiedPhoneFromProfile({ phoneNumbers: ["14155552671"] }) === null);
check("a short number is refused",
  verifiedPhoneFromProfile({ phoneNumbers: ["12345"] }) === null);
check("the same number twice stays unambiguous",
  verifiedPhoneFromProfile({ phoneNumbers: ["919999999999", "+919999999999"] }) === "+919999999999");

// ── 3. Endpoint allowlist (the documented scheme-less shape included) ─────
const ok = (raw, expectedHost = "profile4-noneu.truecaller.com") => {
  const url = truecallerEndpoint(raw);
  return url?.protocol === "https:" && url.hostname === expectedHost;
};
check("the documented scheme-less endpoint is normalised to https",
  ok("profile4-noneu.truecaller.com/v1/default"));
check("an explicit https endpoint is accepted",
  ok("https://profile4-noneu.truecaller.com/v1/default"));
check("any truecaller.com subdomain is accepted",
  ok("https://profile9.truecaller.com/v1/default", "profile9.truecaller.com"));
check("the bare apex is accepted", ok("https://truecaller.com/v1/default", "truecaller.com"));

check("plaintext http is refused",
  truecallerEndpoint("http://profile4-noneu.truecaller.com/v1/default") === null);
check("a foreign host is refused",
  truecallerEndpoint("https://evil.example.com/v1/default") === null);
check("a scheme-less foreign host is refused",
  truecallerEndpoint("evil.example.com/v1/default") === null);
check("a lookalike suffix is refused",
  truecallerEndpoint("profile4-noneu.truecaller.com.evil.example/v1") === null);
check("userinfo cannot smuggle a host",
  truecallerEndpoint("https://truecaller.com@evil.example/v1") === null);
check("credentials in the URL are refused",
  truecallerEndpoint("https://user:pass@profile4-noneu.truecaller.com/v1") === null);
check("whitespace is refused",
  truecallerEndpoint("profile4-noneu.truecaller.com/v1/default x") === null);
check("a backslash is refused",
  truecallerEndpoint("\\\\profile4-noneu.truecaller.com/v1") === null);
check("a leading slash is refused",
  truecallerEndpoint("/v1/default") === null);
check("an overlong value is refused",
  truecallerEndpoint(`profile4-noneu.truecaller.com/${"a".repeat(600)}`) === null);

// ── 4. requestNonce ───────────────────────────────────────────────────────
check("a 48-character hex nonce is valid", isValidTruecallerNonce("a".repeat(48)));
check("Truecaller's 8-character minimum is honoured", isValidTruecallerNonce("abcdefgh"));
check("seven characters is too short", isValidTruecallerNonce("abcdefg") === false);
check("sixty-five characters is too long", isValidTruecallerNonce("a".repeat(65)) === false);
check("a non-URL-safe character is refused", isValidTruecallerNonce("abcdefg$") === false);
check("an empty nonce is refused", isValidTruecallerNonce("") === false);

// ── 5. Failure classification ─────────────────────────────────────────────
const cases = [
  ["callback.payload_invalid", "configuration"],
  ["callback.unknown_request", "configuration"],
  ["callback.endpoint_untrusted", "configuration"],
  ["callback.missing_token", "configuration"],
  ["callback.expired", "expired"],
  ["callback.token_replayed", "replayed"],
  ["callback.not_pending", "replayed"],
  ["profile.http_401", "verification"],
  ["profile.http_429", "verification"],
  ["profile.http_503", "verification"],
  ["profile.unreachable", "verification"],
  ["profile.malformed", "verification"],
  ["profile.no_usable_phone", "verification"],
  [null, "unknown"],
  ["something_else", "unknown"],
];
for (const [code, expected] of cases) {
  check(`${String(code)} → ${expected}`, classifyTruecallerFailure(code) === expected,
    classifyTruecallerFailure(code));
}

const failed = results.filter((entry) => !entry.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
fs.rmSync(outDir, { recursive: true, force: true });
if (failed.length) process.exitCode = 1;
