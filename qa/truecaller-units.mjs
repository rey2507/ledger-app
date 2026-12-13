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
        "src/lib/auth/verification/truecaller-choices.ts",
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
        "src/lib/auth/verification/truecaller-choices.ts",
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

/*
 * `server-only` is a bundler marker: its main entry throws outside React Server
 * Components, and this compiled copy lives in a temp directory where the package
 * would not even resolve. Both problems are satisfied by a local stub, the same
 * way qa/lib/ts-hook.cjs does it for suites that run in place. The boundary
 * itself is still enforced by scripts/architecture.mjs and by `next build`.
 */
const stubDir = path.join(outDir, "node_modules", "server-only");
fs.mkdirSync(stubDir, { recursive: true });
fs.writeFileSync(
  path.join(stubDir, "package.json"),
  JSON.stringify({ name: "server-only", version: "0.0.0", main: "index.js" }),
);
fs.writeFileSync(path.join(stubDir, "index.js"), "module.exports = {};\n");

// The compiled parser now imports the same phone metadata as the app. Link the
// installed package beside the temporary output so module resolution matches.
fs.symlinkSync(
  path.join(root, "node_modules", "libphonenumber-js"),
  path.join(outDir, "node_modules", "libphonenumber-js"),
  "dir",
);

const require = createRequire(import.meta.url);
const {
  truecallerEndpoint,
  verifiedPhoneFromProfile,
  distinctIndianNumbers,
  classifyTruecallerFailure,
  isValidTruecallerNonce,
} = require(path.join(outDir, "verification", "truecaller-parse.js"));
const {
  sealCandidates,
  parseCandidates,
  maskedChoices,
  candidateMatches,
} = require(path.join(outDir, "verification", "truecaller-choices.js"));

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition) });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

// ── 1. Documented profile response ────────────────────────────────────────
// Truecaller's own sample: {"phoneNumbers":["919999999999"]} — country code, no plus.
const single = verifiedPhoneFromProfile({ phoneNumbers: ["919999999999"] });
check("the documented profile yields +91 E.164",
  single.ok === true && single.phoneE164 === "+919999999999");
check("a successful profile reports counts, never contents",
  single.ok === true && JSON.stringify(single.counts) === '{"entries":1,"strings":1,"indian":1}',
  JSON.stringify(single.ok ? single.counts : null));
check("a plus-prefixed number is accepted",
  verifiedPhoneFromProfile({ phoneNumbers: ["+91 98765 43210"] }).phoneE164 === "+919876543210");
check("a trunk-prefixed number is accepted",
  verifiedPhoneFromProfile({ phoneNumbers: ["09876543210"] }).phoneE164 === "+919876543210");
check("one usable number wins over an unusable sibling",
  verifiedPhoneFromProfile({ phoneNumbers: ["abc", "919812345678"] }).phoneE164 === "+919812345678");
check("the same number twice stays unambiguous",
  verifiedPhoneFromProfile({ phoneNumbers: ["919999999999", "+919999999999"] }).phoneE164 === "+919999999999");

// ── 2. The four refusal reasons, each named ───────────────────────────────
// A stopwatch on why a real failure happened is only useful when the reasons are
// distinguishable, so every shape below asserts its own code and its counts.
const refused = (body) => {
  const result = verifiedPhoneFromProfile(body);
  return result.ok ? "ok" : result.reason;
};
const countsOf = (body) => {
  const result = verifiedPhoneFromProfile(body);
  return JSON.stringify(result.counts);
};

check("a missing list is profile.phones_missing",
  refused({}) === "profile.phones_missing", refused({}));
check("a non-array list is profile.phones_missing",
  refused({ phoneNumbers: "919999999999" }) === "profile.phones_missing",
  refused({ phoneNumbers: "919999999999" }));
check("an empty list is profile.phones_missing",
  refused({ phoneNumbers: [] }) === "profile.phones_missing");
// 5 December 2026: a real profile put its number somewhere `typeof === "string"`
// did not accept, and the attempt was refused with nothing recorded about the
// list's shape. Entries are now read through their documented field names, and a
// JSON number is the same digits in another encoding (< 2^53, so exact).
check("a numeric entry is the same number in another encoding",
  verifiedPhoneFromProfile({ phoneNumbers: [919999999999] }).phoneE164 === "+919999999999",
  refused({ phoneNumbers: [919999999999] }));
check("two numeric entries are ambiguous, not assumed",
  refused({ phoneNumbers: [919999999999, 918888888888] }) === "profile.phones_ambiguous");
check("entries with nothing readable are profile.phones_not_strings",
  refused({ phoneNumbers: [null, true, {}] }) === "profile.phones_not_strings",
  refused({ phoneNumbers: [null, true, {}] }));

// A partner profile can carry each number as an object: the documented mobile
// SDK profile and the drop-call endpoint both publish phoneNumber + countryCode.
check("a phoneNumber object yields its number",
  verifiedPhoneFromProfile({ phoneNumbers: [{ phoneNumber: "919999999999", countryCode: "IN" }] }).phoneE164 ===
    "+919999999999");
check("a number field with spacing is normalised",
  verifiedPhoneFromProfile({ phoneNumbers: [{ number: "+91 98765 43210" }] }).phoneE164 === "+919876543210");
check("two objects with different numbers are ambiguous",
  refused({ phoneNumbers: [{ phoneNumber: "919999999999" }, { phoneNumber: "918888888888" }] }) ===
    "profile.phones_ambiguous");
check("an object's foreign number is still refused",
  refused({ phoneNumbers: [{ phoneNumber: "14155552671" }] }) === "profile.phones_non_indian");
check("an unknown field is read only when its value is a valid Indian mobile",
  verifiedPhoneFromProfile({ phoneNumbers: [{ tel: "919999999999" }] }).phoneE164 === "+919999999999" &&
    refused({ phoneNumbers: [{ city: "Pune" }] }) === "profile.phones_not_strings",
  refused({ phoneNumbers: [{ city: "Pune" }] }));
check("a one-level nested list is read",
  verifiedPhoneFromProfile({ phoneNumbers: [["919999999999"]] }).phoneE164 === "+919999999999");
check("a differently-cased field name is read",
  verifiedPhoneFromProfile({ phoneNumbers: [{ PhoneNumber: "919999999999" }] }).phoneE164 === "+919999999999");
check("a one-level nested object is read",
  verifiedPhoneFromProfile({ phoneNumbers: [{ phone: { number: "919999999999" } }] }).phoneE164 ===
    "+919999999999");
check("a nested non-phone value never becomes a number",
  refused({ phoneNumbers: [{ profile: { city: "Pune", pin: "411001" } }] }) === "profile.phones_not_strings");

// The recorded shape is what makes the next refusal diagnosable from a reference
// alone. Types and field names only: no entry, no value.
check("a string list reports a string shape and no field names",
  JSON.stringify(verifiedPhoneFromProfile({ phoneNumbers: ["919999999999"] }).shape) ===
    '{"types":["string"],"keys":[]}');
check("an object list reports its type and field names, never a value",
  JSON.stringify(
    verifiedPhoneFromProfile({ phoneNumbers: [{ phoneNumber: "919999999999", countryCode: "IN" }] }).shape,
  ) === '{"types":["object"],"keys":["countryCode","phoneNumber"]}',
  JSON.stringify(
    verifiedPhoneFromProfile({ phoneNumbers: [{ phoneNumber: "919999999999", countryCode: "IN" }] }).shape,
  ));
check("a refused list carries its shape too",
  JSON.stringify(verifiedPhoneFromProfile({ phoneNumbers: [null] }).shape) === '{"types":["null"],"keys":[]}');
check("a foreign number is profile.phones_non_indian",
  refused({ phoneNumbers: ["14155552671"] }) === "profile.phones_non_indian",
  refused({ phoneNumbers: ["14155552671"] }));
check("a short number is profile.phones_non_indian",
  refused({ phoneNumbers: ["12345"] }) === "profile.phones_non_indian");
check("a landline-shaped number is profile.phones_non_indian",
  refused({ phoneNumbers: ["01123456789"] }) === "profile.phones_non_indian");
check("two different numbers are profile.phones_ambiguous",
  refused({ phoneNumbers: ["919999999999", "918888888888"] }) === "profile.phones_ambiguous",
  refused({ phoneNumbers: ["919999999999", "918888888888"] }));

check("missing reports zero entries", countsOf({}) === '{"entries":0,"strings":0,"indian":0}');
check("a numeric entry reports entries without strings, and one number",
  countsOf({ phoneNumbers: [919999999999] }) === '{"entries":1,"strings":0,"indian":1}',
  countsOf({ phoneNumbers: [919999999999] }));
check("the ambiguous counts say three entries, two numbers",
  countsOf({ phoneNumbers: ["919999999999", "abb", "918888888888"] }) ===
    '{"entries":3,"strings":3,"indian":2}',
  countsOf({ phoneNumbers: ["919999999999", "abb", "918888888888"] }));

// The ambiguity helper returns the numbers for the choice step, sorted so the
// index a browser shows cannot move underneath it.
check("distinct Indian numbers are returned sorted and de-duplicated",
  JSON.stringify(distinctIndianNumbers({ phoneNumbers: ["918888888888", "919999999999", "+919999999999", "abc"] })) ===
    '["+918888888888","+919999999999"]',
  JSON.stringify(distinctIndianNumbers({ phoneNumbers: ["918888888888", "919999999999", "+919999999999", "abc"] })));

// ── 2b. The choice step keeps digests, not numbers ────────────────────────
const sealed = sealCandidates(["+919999999999", "+918888888888"]);
check("sealing yields one digest and one mask per number",
  sealed.candidates.length === 2 && sealed.candidates.every((entry) => /^[0-9a-f]{64}$/.test(entry.h)));
// A digest is hex, so a run of ten digits proves nothing; look for the number
// itself and for anything longer than the five digits a mask is allowed to show.
check("a stored candidate holds neither the number nor more than five digits",
  !JSON.stringify(sealed.candidates).includes("9999999999") &&
    sealed.candidates.every((entry) => /^\+91 ••••• \d{5}$/.test(entry.mask)),
  JSON.stringify(sealed.candidates));
check("the mask shows the last five digits only",
  sealed.candidates[0].mask === "+91 ••••• 99999", sealed.candidates[0].mask);
check("the chosen number matches its own digest",
  candidateMatches(sealed.salt, sealed.candidates[0], "+919999999999"));
check("the other verified number does not match the first digest",
  candidateMatches(sealed.salt, sealed.candidates[0], "+918888888888") === false);
check("a number nobody verified does not match",
  candidateMatches(sealed.salt, sealed.candidates[0], "+917777777777") === false);
check("two seals of the same number differ (per-request salt)",
  sealCandidates(["+919999999999"]).candidates[0].h !== sealed.candidates[0].h);
check("the candidate list caps at five",
  sealCandidates(["+916000000001", "+916000000002", "+916000000003", "+916000000004", "+916000000005", "+916000000006"])
    .candidates.length === 5);
check("stored candidates survive a JSON round trip",
  parseCandidates(JSON.stringify(sealed.candidates)).length === 2);
check("a corrupt candidate list is treated as no choice",
  parseCandidates("not json").length === 0 && parseCandidates('[{"h":"zz"}]').length === 0);
check("the browser sees an index and a mask, nothing else",
  JSON.stringify(maskedChoices(sealed.candidates)) ===
    '[{"index":0,"mask":"+91 ••••• 99999"},{"index":1,"mask":"+91 ••••• 88888"}]',
  JSON.stringify(maskedChoices(sealed.candidates)));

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
  ["profile.phones_missing", "verification"],
  ["profile.phones_not_strings", "verification"],
  ["profile.phones_non_indian", "verification"],
  ["profile.phones_ambiguous", "verification"],
  // Historical rows written before the four codes existed must still classify.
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
