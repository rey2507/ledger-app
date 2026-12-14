#!/usr/bin/env node
/**
 * Language honesty tests.
 *
 * Three claims are checked, because each one has been wrong before:
 *
 *   1. a locale may not be marked `complete` while dictionary keys are missing
 *      (the key-parity test);
 *   2. no Eighth Schedule language may claim a capability the table has not
 *      recorded as supported, and the table must cover all 22 with evidence;
 *   3. English must be storable as an account language without changing any
 *      other language rule.
 *
 * The modules are compiled with tsc and required, so the test reads the exact
 * data the app ships rather than a copy of it.
 *
 *   node qa/language-capability-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");

const ROOT = path.resolve(__dirname, "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "language-capability-"));
const tsc = path.join(ROOT, "node_modules", ".bin", "tsc");

if (!fs.existsSync(tsc)) {
  console.error("Cannot run: node_modules/.bin/tsc is missing. Run npm ci first.");
  process.exit(1);
}

execFileSync(
  tsc,
  [
    "src/lib/i18n/en.ts",
    "src/lib/i18n/hi.ts",
    "src/lib/i18n/config.ts",
    "src/lib/i18n/languages.ts",
    "src/lib/languages/capabilities.ts",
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
  { cwd: ROOT, stdio: "pipe" },
);

const requireFrom = createRequire(__filename);
const load = (relative) => requireFrom(path.join(outDir, relative));
const { en } = load("i18n/en.js");
const { hi } = load("i18n/hi.js");
const { LOCALES, LOCALE_META } = load("i18n/config.js");
const {
  INDIAN_LANGUAGES,
  LANGUAGE_CODES,
  dictionaryLocaleFor,
  interfaceLocaleFor,
  isAccountLanguage,
  languageSupportLabel,
} = load("i18n/languages.js");
const { CAPABILITY_STATES, LANGUAGE_CAPABILITIES, capabilitiesFor } = load(
  "languages/capabilities.js",
);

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

const enKeys = Object.keys(en);
const dictionaries = { en, hi };
const DICTIONARY_LOCALES = Object.keys(dictionaries);

/* -------------------------------------------------------------------------- */
/* 1. Key parity                                                              */
/* -------------------------------------------------------------------------- */

section("1. Dictionary key parity");

for (const locale of DICTIONARY_LOCALES) {
  if (locale === "en") continue;
  const dictionary = dictionaries[locale];
  const orphans = Object.keys(dictionary).filter((key) => !(key in en));
  check(`${locale} has no keys that English does not define`, orphans.length === 0, orphans.join(", "));
}

for (const locale of LOCALES) {
  const dictionary = dictionaries[locale];
  if (!dictionary || locale === "en") continue;
  const missing = enKeys.filter((key) => !(key in dictionary));
  const coverage = Math.round(((enKeys.length - missing.length) / enKeys.length) * 1000) / 10;
  check(
    `${locale} is not marked complete while ${missing.length} of ${enKeys.length} keys are missing`,
    !LOCALE_META[locale].complete,
    `${coverage}% translated`,
  );
}

for (const locale of LOCALES) {
  if (!LOCALE_META[locale].complete || locale === "en") continue;
  const dictionary = dictionaries[locale];
  const missing = dictionary ? enKeys.filter((key) => !(key in dictionary)) : enKeys;
  check(
    `${locale} is marked complete and has every key`,
    missing.length === 0,
    missing.length ? `${missing.length} keys missing` : "",
  );
}

check("English is the base dictionary and is complete", LOCALE_META.en.complete === true);
check("Hindi is no longer claimed as complete", LOCALE_META.hi.complete === false);
check(
  "no locale without a dictionary claims completeness",
  LOCALES.filter((locale) => locale !== "en" && !dictionaries[locale]).every(
    (locale) => LOCALE_META[locale].complete === false,
  ),
);

/* -------------------------------------------------------------------------- */
/* 2. Capability table                                                        */
/* -------------------------------------------------------------------------- */

section("2. Capability table");

const codes = Object.keys(LANGUAGE_CAPABILITIES).sort();
check("the table covers exactly 22 languages", codes.length === 22, `got ${codes.length}`);
check(
  "the table matches the Eighth Schedule list",
  codes.join(",") === [...LANGUAGE_CODES].sort().join(","),
  LANGUAGE_CODES.filter((code) => !codes.includes(code)).join(", "),
);
check(
  "every row has all four capabilities and evidence",
  codes.every((code) => {
    const row = LANGUAGE_CAPABILITIES[code];
    return (
      CAPABILITY_STATES.includes(row.interfaceTranslation) &&
      CAPABILITY_STATES.includes(row.typedUnderstanding) &&
      CAPABILITY_STATES.includes(row.speechInput) &&
      CAPABILITY_STATES.includes(row.speechOutput) &&
      row.evidence.trim().length > 0
    );
  }),
);
check(
  "no Eighth Schedule language claims a complete interface",
  codes.every((code) => LANGUAGE_CAPABILITIES[code].interfaceTranslation !== "supported"),
);
check(
  "no speech capability is claimed yet",
  codes.every(
    (code) =>
      LANGUAGE_CAPABILITIES[code].speechInput === "unknown" &&
      LANGUAGE_CAPABILITIES[code].speechOutput === "unknown",
  ),
);
const TYPED_TIER_ONE = ["bn", "gu", "hi", "kn", "ml", "mr", "or", "pa", "ta", "te", "ur"];
check(
  "typed understanding is claimed only for the tier-1 ten and Hindi",
  codes
    .filter((code) => LANGUAGE_CAPABILITIES[code].typedUnderstanding !== "unknown")
    .sort()
    .join(",") === [...TYPED_TIER_ONE].sort().join(","),
);
check(
  "every typed claim is partial, never supported",
  codes.every(
    (code) =>
      LANGUAGE_CAPABILITIES[code].typedUnderstanding === "unknown" ||
      LANGUAGE_CAPABILITIES[code].typedUnderstanding === "partial",
  ),
);
check("an unknown code has no capabilities", capabilitiesFor("xx") === null);

/* -------------------------------------------------------------------------- */
/* 3. Labels follow the table                                                 */
/* -------------------------------------------------------------------------- */

section("3. Picker labels");

const label = (code) => {
  const language = INDIAN_LANGUAGES.find((entry) => entry.code === code);
  return languageSupportLabel(language, (key) => key);
};
check(
  "Hindi is labelled partly translated, not ready",
  label("hi") === "language.interfacePartial",
  label("hi"),
);
check(
  "a language with no dictionary is labelled saved only, even when a locale code exists",
  label("ta") === "language.savedOnly" && label("sat") === "language.savedOnly",
  `${label("ta")} / ${label("sat")}`,
);
check(
  "no language is labelled ready while the table has no complete interface",
  INDIAN_LANGUAGES.every((language) => label(language.code) !== "language.ready"),
);
check(
  "each locale mapping agrees with the capability table",
  INDIAN_LANGUAGES.filter((language) => language.interfaceLocale).every(
    (language) =>
      LOCALE_META[language.interfaceLocale].complete ===
      (LANGUAGE_CAPABILITIES[language.code].interfaceTranslation === "supported"),
  ),
);

/* -------------------------------------------------------------------------- */
/* 4. English as an account language                                          */
/* -------------------------------------------------------------------------- */

section("4. English primary language");

check("English may be stored as an account language", isAccountLanguage("en") === true);
check("a scheduled language may still be stored", isAccountLanguage("hi") === true);
check("an unknown code is still refused", isAccountLanguage("xx") === false);
check("an empty value is refused", isAccountLanguage("") === false);
check("English maps to its own dictionary", dictionaryLocaleFor("en") === "en");
check("Tamil still maps to its selectable locale", dictionaryLocaleFor("ta") === "ta");
check("Santali still has no dictionary", dictionaryLocaleFor("sat") === null);
check("Santali still has no interface locale", interfaceLocaleFor("sat") === null);

const serviceSource = fs.readFileSync(path.join(ROOT, "src/lib/languages/service.ts"), "utf8");
check(
  "setPrimaryLanguage accepts every account language",
  /if \(!isAccountLanguage\(code\)\) return false;/.test(serviceSource),
);
const localeActionSource = fs.readFileSync(path.join(ROOT, "src/lib/actions/locale.ts"), "utf8");
check(
  "the quick switcher accepts English",
  /isAccountLanguage\(value\)/.test(localeActionSource),
);

/* -------------------------------------------------------------------------- */
/* Result                                                                     */
/* -------------------------------------------------------------------------- */

fs.rmSync(outDir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log("\nFailures:");
  for (const failure of failures) console.log(`  ✗ ${failure}`);
  process.exit(1);
}
console.log("All language honesty checks passed.");
