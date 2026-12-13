#!/usr/bin/env node
/**
 * Phase 2 comparison harness.
 *
 * Compares what the PDF reader extracted against results a person verified by
 * hand. It is the same harness for a synthetic fixture and for a real, redacted
 * bank statement: point it at a PDF and its expected JSON.
 *
 * Usage:
 *   node qa/pdf-statement-compare.cjs --pdf <file.pdf> --expected <file.json>
 *   node qa/pdf-statement-compare.cjs --dir <folder> [--json <out.json>]
 *   node qa/pdf-statement-compare.cjs --template <file.pdf>
 *   node qa/pdf-statement-compare.cjs --help
 *
 * In `--dir` mode, every `*.pdf` is compared with `<same-name>.expected.json`
 * beside it, or with `expected/<same-name>.expected.json`.
 *
 * Expected JSON:
 *   {
 *     "bank": "Bank name",
 *     "account": "XX1234",
 *     "openingBalance": "10,000.00",
 *     "closingBalance": "11,799.50",
 *     "rows": [
 *       { "date": "02/04/2026", "direction": "credit", "amount": "2,500.00",
 *         "balance": "12,500.00", "reference": "900000111222",
 *         "narration": "UPI/RAVI KUMAR" }
 *     ]
 *   }
 *
 * `date` accepts any format the importer reads; `amount` and `balance` are
 * rupees as printed; `reference` is compared exactly (ignoring punctuation and
 * case) and `narration` as a case-insensitive phrase.
 *
 * A template is extraction output, not truth. A person must check every line
 * before the file is used as an expected result.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

require("./lib/ts-hook.cjs");

const { pdfToRuns } = require("../src/lib/intake/document.ts");
const { readStatementBatch, rowToStatementLine } = require("../src/lib/intake/pdf-statement.ts");
const { parseStatementAmount, parseStatementDate } = require("../src/lib/upi/statements.ts");

const USAGE = `Usage:
  node qa/pdf-statement-compare.cjs --pdf <file.pdf> --expected <file.json>
  node qa/pdf-statement-compare.cjs --dir <folder> [--json <out.json>]
  node qa/pdf-statement-compare.cjs --template <file.pdf>
`;

function arg(name, fallback = null) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const FIELD_NAMES = ["date", "direction", "amount", "balance", "reference", "narration"];

function normaliseDate(value) {
  if (!value) return null;
  return parseStatementDate(String(value));
}

function normaliseDirection(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (/^(?:cr|credit|c)$/.test(text)) return "credit";
  if (/^(?:dr|debit|d)$/.test(text)) return "debit";
  return null;
}

function normaliseMinor(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Math.round(value);
  return parseStatementAmount(String(value));
}

function normaliseReference(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
  return text || null;
}

/** One compared field: true, false, or null when the row does not test it. */
function compareField(field, expected, row) {
  if (!row) return false;
  const line = rowToStatementLine(row);

  if (field === "date") {
    if (!expected) return null;
    return row.date.value === normaliseDate(expected) && row.date.value !== null;
  }
  if (field === "direction") {
    if (!expected) return null;
    return row.direction.value === normaliseDirection(expected);
  }
  if (field === "amount") {
    if (expected === null || expected === undefined || expected === "") return null;
    return row.amount.value === normaliseMinor(expected);
  }
  if (field === "balance") {
    if (expected === null || expected === undefined || expected === "") {
      return row.balance.value === null;
    }
    return row.balance.value === normaliseMinor(expected);
  }
  if (field === "reference") {
    if (!expected) return null;
    // Read from the row, not from the normalised line: a row with no date has
    // no line, but its reference is still real evidence.
    return normaliseReference(row.reference.value) === normaliseReference(expected);
  }
  if (field === "narration") {
    if (!expected) return null;
    return String(row.narration.value ?? "")
      .toLowerCase()
      .includes(String(expected).toLowerCase());
  }
  return null;
}

function compareStatement(batch, expected) {
  const wanted = Array.isArray(expected.rows) ? expected.rows : [];
  const found = batch.rows;
  const fields = {};
  for (const name of FIELD_NAMES) fields[name] = { compared: 0, correct: 0, misses: [] };

  let directionErrors = 0;
  let missingRows = 0;
  let extraRows = 0;

  const pairs = Math.max(wanted.length, found.length);
  for (let index = 0; index < pairs; index += 1) {
    const want = wanted[index];
    const row = found[index];
    if (!want) {
      extraRows += 1;
      continue;
    }
    if (!row) {
      missingRows += 1;
      for (const name of FIELD_NAMES) {
        if (want[name] !== undefined) fields[name].compared += 1;
      }
      continue;
    }
    for (const name of FIELD_NAMES) {
      const result = compareField(name, want[name], row);
      if (result === null) continue;
      fields[name].compared += 1;
      if (result) fields[name].correct += 1;
      else {
        const line = rowToStatementLine(row);
        const actual =
          name === "date"
            ? row.date.value
            : name === "direction"
              ? row.direction.value
              : name === "amount"
                ? row.amount.value
                : name === "balance"
                  ? row.balance.value
                  : name === "reference"
                    ? row.reference.value
                    : row.narration.value;
        fields[name].misses.push({ line: row.line, expected: want[name], actual });
        if (name === "direction") directionErrors += 1;
      }
    }
  }

  let compared = 0;
  let correct = 0;
  for (const name of FIELD_NAMES) {
    compared += fields[name].compared;
    correct += fields[name].correct;
  }

  const opening = normaliseMinor(expected.openingBalance);
  const closing = normaliseMinor(expected.closingBalance);
  const reconciliation = batch.reconciliation;
  const balanceReconciled =
    opening !== null &&
    closing !== null &&
    reconciliation.openingMinor === opening &&
    reconciliation.closingMinor === closing &&
    reconciliation.status === "reconciled";

  return {
    bank: expected.bank ?? "unknown",
    account: expected.account ?? null,
    file: expected.file ?? null,
    rowsExpected: wanted.length,
    rowsFound: found.length,
    missingRows,
    extraRows,
    fields,
    fieldsCompared: compared,
    fieldsCorrect: correct,
    accuracy: compared === 0 ? null : (correct / compared) * 100,
    directionErrors,
    expectedOpening: opening,
    expectedClosing: closing,
    reconciliation,
    balanceReconciled,
    highConfidence: found.filter((row) => row.confidence === "high").length,
    confirmable: batch.counts.confirmable,
    needsReview: batch.counts.needsReview,
    blocked: batch.counts.blocked,
    duplicates: batch.counts.duplicates,
    postingGateOpen: false,
  };
}

function printStatement(result) {
  console.log(`\n${result.bank} — ${result.file ?? "(no file name)"}`);
  console.log(
    `  rows: ${result.rowsFound} found, ${result.rowsExpected} expected` +
      (result.missingRows ? `, ${result.missingRows} missing` : "") +
      (result.extraRows ? `, ${result.extraRows} extra` : ""),
  );
  console.log(
    `  fields: ${result.fieldsCorrect}/${result.fieldsCompared}` +
      (result.accuracy === null ? "" : ` (${result.accuracy.toFixed(1)}%)`),
  );
  console.log(
    `  direction errors: ${result.directionErrors} | high confidence: ${result.highConfidence}/${result.rowsFound}` +
      ` | confirmable: ${result.confirmable} | review: ${result.needsReview} | blocked: ${result.blocked}`,
  );
  console.log(
    `  balances: opening ${result.reconciliation.openingMinor ?? "?"}, closing ${result.reconciliation.closingMinor ?? "?"}` +
      ` | chain ${result.reconciliation.rowsMatched}/${result.reconciliation.rowsChecked} matched,` +
      ` ${result.reconciliation.rowsMismatched} wrong` +
      ` | ${result.reconciliation.status}${result.balanceReconciled ? " (expected balances confirmed)" : ""}`,
  );
  if (result.duplicates) console.log(`  duplicates flagged: ${result.duplicates}`);

  for (const name of FIELD_NAMES) {
    const field = result.fields[name];
    if (field.misses.length === 0) continue;
    for (const miss of field.misses.slice(0, 5)) {
      console.log(
        `    row ${miss.line} ${name}: expected ${JSON.stringify(miss.expected)}, got ${JSON.stringify(miss.actual)}`,
      );
    }
    if (field.misses.length > 5) console.log(`    … ${field.misses.length - 5} more ${name} misses`);
  }
}

async function readOne(pdfPath, expectedPath) {
  const expected = JSON.parse(fs.readFileSync(expectedPath, "utf8"));
  const bytes = new Uint8Array(fs.readFileSync(pdfPath));
  const file = await pdfToRuns(bytes);
  const batch = readStatementBatch(file.pages, { partial: file.partial });
  return { expected, result: compareStatement(batch, { ...expected, file: expected.file ?? path.basename(pdfPath) }) };
}

async function main() {
  if (process.argv.includes("--help") || process.argv.length <= 2) {
    console.log(USAGE);
    process.exit(process.argv.length <= 2 ? 1 : 0);
  }

  const templatePath = arg("--template");
  if (templatePath) {
    const bytes = new Uint8Array(fs.readFileSync(templatePath));
    const file = await pdfToRuns(bytes);
    const batch = readStatementBatch(file.pages, { partial: file.partial });
    const template = {
      bank: "UNVERIFIED — replace with the bank name",
      account: "UNVERIFIED — redacted account",
      file: path.basename(templatePath),
      verified: false,
      note: "Extraction output. A person must check every row before this is truth.",
      openingBalance:
        batch.reconciliation.openingMinor === null ? null : (batch.reconciliation.openingMinor / 100).toFixed(2),
      closingBalance:
        batch.reconciliation.closingMinor === null ? null : (batch.reconciliation.closingMinor / 100).toFixed(2),
      rows: batch.rows.map((row) => ({
        date: row.date.raw,
        direction: row.direction.value,
        amount: row.amount.value === null ? null : (row.amount.value / 100).toFixed(2),
        balance: row.balance.value === null ? null : (row.balance.value / 100).toFixed(2),
        reference: row.reference.value,
        narration: row.narration.value,
        review: row.disposition === "confirmable" ? undefined : row.issues.map((entry) => entry.code),
      })),
    };
    console.log(JSON.stringify(template, null, 2));
    return 0;
  }

  const results = [];
  const pdf = arg("--pdf");
  const expected = arg("--expected");
  const dir = arg("--dir");

  if (pdf && expected) {
    results.push(await readOne(pdf, expected));
  } else if (dir) {
    const files = fs
      .readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith(".pdf"))
      .sort();
    for (const name of files) {
      const base = name.replace(/\.pdf$/i, "");
      const beside = path.join(dir, `${base}.expected.json`);
      const nested = path.join(dir, "expected", `${base}.expected.json`);
      if (!fs.existsSync(beside) && !fs.existsSync(nested)) continue;
      results.push(await readOne(path.join(dir, name), fs.existsSync(beside) ? beside : nested));
    }
    if (results.length === 0) {
      console.error(`No PDF with an expected result was found in ${dir}`);
      return 1;
    }
  } else {
    console.log(USAGE);
    return 1;
  }

  for (const entry of results) printStatement(entry.result);

  const totals = results.reduce(
    (sum, entry) => {
      sum.statements += 1;
      sum.rowsExpected += entry.result.rowsExpected;
      sum.rowsFound += entry.result.rowsFound;
      sum.fieldsCompared += entry.result.fieldsCompared;
      sum.fieldsCorrect += entry.result.fieldsCorrect;
      sum.directionErrors += entry.result.directionErrors;
      sum.highConfidence += entry.result.highConfidence;
      sum.reconciled += entry.result.balanceReconciled ? 1 : 0;
      return sum;
    },
    {
      statements: 0,
      rowsExpected: 0,
      rowsFound: 0,
      fieldsCompared: 0,
      fieldsCorrect: 0,
      directionErrors: 0,
      highConfidence: 0,
      reconciled: 0,
    },
  );

  console.log("\n— Summary");
  console.log(`statements: ${totals.statements}`);
  console.log(`rows: ${totals.rowsFound} found, ${totals.rowsExpected} expected`);
  console.log(
    `field accuracy: ${totals.fieldsCorrect}/${totals.fieldsCompared}` +
      (totals.fieldsCompared ? ` (${((totals.fieldsCorrect / totals.fieldsCompared) * 100).toFixed(1)}%)` : ""),
  );
  console.log(`direction errors: ${totals.directionErrors}`);
  console.log(
    `high confidence rows: ${totals.highConfidence}/${totals.rowsFound}` +
      (totals.rowsFound ? ` (${((totals.highConfidence / totals.rowsFound) * 100).toFixed(1)}%)` : ""),
  );
  console.log(`balances confirmed: ${totals.reconciled}/${totals.statements}`);
  console.log("posting: disabled by design in Phase 2");

  const jsonPath = arg("--json");
  if (jsonPath) {
    fs.writeFileSync(jsonPath, JSON.stringify({ totals, statements: results.map((entry) => entry.result) }, null, 2));
    console.log(`wrote ${jsonPath}`);
  }

  const clean =
    totals.directionErrors === 0 &&
    totals.fieldsCorrect === totals.fieldsCompared &&
    totals.rowsFound === totals.rowsExpected;
  return clean ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
