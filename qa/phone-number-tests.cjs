#!/usr/bin/env node
/**
 * International phone normalization — pure rules, no server and no database.
 *
 * The rule under test: every accepted input becomes one canonical E.164 value
 * under the selected country's numbering plan. Existing Indian forms must keep
 * producing the same stored number, so the same account cannot appear twice.
 *
 * Usage: node qa/phone-number-tests.cjs
 */
require("./lib/ts-hook.cjs");
const phone = require("../src/lib/auth/phone.ts");

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition) });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail && !condition ? ` — ${detail}` : ""}`);
}
function section(name) {
  console.log(`\n— ${name}`);
}

section("India remains the default and keeps every old input form");
const indianForms = [
  "9876543210",
  "09876543210",
  "919876543210",
  "+91 98765 43210",
  "+91-98765-43210",
];
const indianValues = indianForms.map((value) => phone.normalizePhone(value));
check("the default region is India", phone.DEFAULT_PHONE_COUNTRY === "IN");
check(
  "every existing Indian form becomes the same E.164 value",
  indianValues.every((value) => value === "+919876543210"),
  JSON.stringify(indianValues),
);
check(
  "the same Indian number cannot create two canonical values",
  new Set(indianValues).size === 1,
  JSON.stringify([...new Set(indianValues)]),
);
check(
  "an Indian landline is still refused",
  phone.normalizePhone("01123456789", "IN") === null,
);
check(
  "a short Indian number is refused",
  phone.normalizePhone("98765", "IN") === null,
);
check(
  "a foreign number typed with +91 selected is recognized as foreign",
  phone.parsePhone("+14155552671", "IN")?.country === "US",
);
check(
  "the Indian-only helper still refuses a foreign number",
  phone.normalizeIndianMobile("+14155552671") === null,
);

section("At least three other countries");
const international = [
  ["(415) 555-2671", "US", "+14155552671", "US", "4155552671"],
  ["07400 123456", "GB", "+447400123456", "GB", "7400123456"],
  ["50 123 4567", "AE", "+971501234567", "AE", "501234567"],
  ["8123 4567", "SG", "+6581234567", "SG", "81234567"],
];
for (const [input, region, e164, expectedCountry, national] of international) {
  const parsed = phone.parsePhone(input, region);
  check(
    `${region} ${input} becomes ${e164}`,
    parsed?.e164 === e164 && parsed.country === expectedCountry && parsed.nationalNumber === national,
    JSON.stringify(parsed),
  );
}
check(
  "a country-code form without + is accepted",
  phone.normalizePhone("14155552671", "US") === "+14155552671",
);
check(
  "a pasted + number is accepted regardless of the selected country",
  phone.normalizePhone("+447400123456", "US") === "+447400123456",
);
check(
  "a Canadian number under US selection resolves to Canada without a new value",
  phone.normalizePhone("+1 416 555 0100", "US") === "+14165550100",
);

section("Selected-country numbering rules");
check(
  "an Indian mobile is invalid under United States rules",
  phone.normalizePhone("9876543210", "US") === null,
);
check(
  "a short number is invalid under United Kingdom rules",
  phone.normalizePhone("12345", "GB") === null,
);
check(
  "a UK fixed line is refused",
  phone.normalizePhone("020 7946 0958", "GB") === null,
);
check(
  "an empty number is invalid",
  phone.normalizePhone("", "IN") === null && phone.normalizePhone("   ", "US") === null,
);
check(
  "letters and punctuation alone are invalid",
  phone.normalizePhone("not-a-number", "US") === null,
);
check(
  "an unknown region falls back to India rather than accepting anything",
  phone.normalizePhone("9876543210", "ZZ") === "+919876543210" &&
    phone.normalizePhone("+14155552671", "ZZ") === "+14155552671",
);
check(
  "an overlong input is invalid",
  phone.normalizePhone("9".repeat(41), "IN") === null,
);

section("No duplicated dialling codes");
check(
  "a 91-prefixed Indian number is not stored with 9191",
  phone.normalizePhone("919876543210", "IN") === "+919876543210",
);
check(
  "a 1-prefixed US number is not stored with 11",
  phone.normalizePhone("14155552671", "US") === "+14155552671",
);
check(
  "switching the region and reparsing the same digits never adds a second plus",
  phone.normalizePhone(phone.parsePhone("9876543210", "IN").nationalNumber, "IN") ===
    "+919876543210",
);
check(
  "E.164 output has one plus and at most fifteen digits",
  [...indianValues, ...international.map((entry) => entry[2])].every(
    (value) => /^\+\d{6,15}$/.test(value),
  ),
);

section("Country list used by the selector");
const countries = phone.phoneCountries();
const byCode = new Map(countries.map((entry) => [entry.code, entry.dial]));
check("the list contains every supported region", countries.length > 200, String(countries.length));
check("India is present with +91", byCode.get("IN") === "+91");
check("the United States is present with +1", byCode.get("US") === "+1");
check("the United Kingdom is present with +44", byCode.get("GB") === "+44");
check("the UAE is present with +971", byCode.get("AE") === "+971");
check("Singapore is present with +65", byCode.get("SG") === "+65");
check(
  "every option has a unique ISO code and a + dialling code",
  new Set(countries.map((entry) => entry.code)).size === countries.length &&
    countries.every((entry) => /^\+\d{1,4}$/.test(entry.dial)),
);
check(
  "India is a valid selectable region",
  phone.isPhoneCountry("IN") && phone.isPhoneCountry("US") && !phone.isPhoneCountry("ZZ"),
);

section("Masked display");
check(
  "an Indian mask keeps +91 and five digits",
  phone.maskPhone("+919876543210") === "+91 ••••• 43210",
  phone.maskPhone("+919876543210"),
);
check(
  "a US mask shows +1, not +91",
  phone.maskPhone("+14155552671") === "+1 ••••• 52671",
  phone.maskPhone("+14155552671"),
);
check("an empty value renders the dash", phone.maskPhone("") === "—");

const failed = results.filter((result) => !result.pass).length;
console.log(`\n${results.length - failed}/${results.length} checks passed${failed ? `, ${failed} FAILED` : ""}`);
process.exit(failed ? 1 : 0);
