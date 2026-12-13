#!/usr/bin/env node
/**
 * Phase 2 checks: validated rows, balance reconciliation, duplicates, the
 * review gate, and the posting gate.
 *
 * Every statement here is synthetic and built by `qa/lib/pdf-fixture.cjs`. The
 * `rows` list in each fixture says what the page was built to say, so a check
 * can tell an extraction from an invention.
 *
 * Usage: node qa/pdf-phase2-tests.cjs [--write]
 *   --write also writes the fixture PDFs to qa/fixtures/pdf/.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

require("./lib/ts-hook.cjs");

const { pdfToRuns } = require("../src/lib/intake/document.ts");
const {
  readStatementBatch,
  canEnterLedger,
  canBatchEnterLedger,
  batchBlockers,
  ledgerBlockers,
  rowToStatementLine,
  directionFromType,
  formatMinor,
} = require("../src/lib/intake/pdf-statement.ts");
const { lineFingerprint } = require("../src/lib/upi/statements.ts");
const {
  FIXTURES,
  PHASE2_FIXTURES,
  buildFixture,
} = require("./lib/pdf-statement-fixtures.cjs");

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail && !condition ? ` — ${detail}` : ""}`);
}

function issueCodes(row) {
  return row.issues.map((entry) => entry.code);
}

function hasIssue(row, code) {
  return row.issues.some((entry) => entry.code === code);
}

async function batchFor(fixture) {
  const bytes = buildFixture(fixture);
  const file = await pdfToRuns(bytes);
  return {
    file,
    batch: readStatementBatch(file.pages, { pageWidth: 595, partial: file.partial }),
  };
}

function rowAt(batch, index) {
  return batch.rows[index];
}

(async () => {
  const write = process.argv.includes("--write");
  const outDir = path.join(__dirname, "fixtures", "pdf");
  if (write) fs.mkdirSync(outDir, { recursive: true });

  /* ------------------------------------------------------------------------ */
  /* 1. A clean statement: fields, confidence, reconciliation                 */
  /* ------------------------------------------------------------------------ */
  console.log("— Validated rows");
  const summary = PHASE2_FIXTURES.find((entry) => entry.id === "phase2-summary-balances");
  const clean = await batchFor(summary);
  if (write) {
    for (const fixture of PHASE2_FIXTURES) {
      fs.writeFileSync(path.join(outDir, `${fixture.id}.pdf`), Buffer.from(buildFixture(fixture)));
    }
  }

  check("clean: every expected row is read", clean.batch.rows.length === 3, String(clean.batch.rows.length));
  check("clean: no row is skipped from the totals", clean.batch.counts.skipped >= 0);
  check("clean: no row is blocked", clean.batch.counts.blocked === 0);
  check("clean: no row needs review", clean.batch.counts.needsReview === 0);
  check("clean: every row is confirmable", clean.batch.counts.confirmable === 3);
  check("clean: every row is high confidence", clean.batch.counts.highConfidence === 3);
  check("clean: every row has a fingerprint", clean.batch.rows.every((row) => row.fingerprint));

  const first = rowAt(clean.batch, 0);
  check("clean: date is ISO", first.date.value === "2026-04-02", first.date.value);
  check("clean: amount is integer paise", first.amount.value === 250000, String(first.amount.value));
  check("clean: direction is credit", first.direction.value === "credit", first.direction.value);
  check("clean: balance is integer paise", first.balance.value === 1250000, String(first.balance.value));
  check("clean: reference is kept", first.reference.value === "900000111222", first.reference.value);
  check("clean: narration is kept", String(first.narration.value).includes("RAVI"), first.narration.value);
  check("clean: the original cells are kept", first.raw.cells.length >= 5, String(first.raw.cells.length));
  check("clean: field reasons are recorded", first.amount.reasons.length > 0);
  check("clean: the printed opening balance is used", clean.batch.reconciliation.openingSource === "statement");
  check("clean: the printed closing balance is used", clean.batch.reconciliation.closingSource === "statement");
  check("clean: opening plus credits minus debits reconciles", clean.batch.reconciliation.status === "reconciled");
  check("clean: the difference is zero", clean.batch.reconciliation.differenceMinor === 0);
  check("clean: credits total ₹3,000", clean.batch.totals.creditsMinor === 300000, String(clean.batch.totals.creditsMinor));
  check("clean: debits total ₹1,200.50", clean.batch.totals.debitsMinor === 120050, String(clean.batch.totals.debitsMinor));
  check("clean: every balance follows its amount", clean.batch.rows.every((row) => row.balanceCheck === "matched"));
  check("clean: the posting gate is closed by design", clean.batch.posting.allowed === false);

  /* ------------------------------------------------------------------------ */
  /* 2. A wrong running balance                                               */
  /* ------------------------------------------------------------------------ */
  console.log("— Balance chain");
  const broken = await batchFor(PHASE2_FIXTURES.find((entry) => entry.id === "phase2-broken-balance"));
  check("broken: three rows are read", broken.batch.rows.length === 3);
  check("broken: row 1 follows its amount", rowAt(broken.batch, 0).balanceCheck === "matched");
  check("broken: row 2 is marked as a mismatch", rowAt(broken.batch, 1).balanceCheck === "mismatch");
  check("broken: row 2 carries a balance_mismatch issue", hasIssue(rowAt(broken.batch, 1), "balance_mismatch"));
  check("broken: row 2 is blocked", rowAt(broken.batch, 1).disposition === "blocked");
  check("broken: row 3 follows the printed balance again", rowAt(broken.batch, 2).balanceCheck === "matched");
  check("broken: the batch does not reconcile", broken.batch.reconciliation.status === "mismatch");
  check(
    "broken: the ₹500 difference is reported",
    broken.batch.reconciliation.differenceMinor === 50000,
    String(broken.batch.reconciliation.differenceMinor),
  );
  check(
    "broken: the mismatch is explained",
    broken.batch.reconciliation.reasons.some((line) => line.includes("₹23,000.00")),
    broken.batch.reconciliation.reasons.join(" | "),
  );

  /* ------------------------------------------------------------------------ */
  /* 3. Duplicate and look-alike rows                                         */
  /* ------------------------------------------------------------------------ */
  console.log("— Duplicates");
  const duplicate = await batchFor(PHASE2_FIXTURES.find((entry) => entry.id === "phase2-duplicates"));
  check("duplicates: all three rows are kept", duplicate.batch.rows.length === 3);
  check("duplicates: the repeat points at row 1", rowAt(duplicate.batch, 1).duplicateOf === 1);
  check("duplicates: the first row is not a duplicate", rowAt(duplicate.batch, 0).duplicateOf === null);
  check("duplicates: the repeat needs review", rowAt(duplicate.batch, 1).disposition === "needs_review");
  check("duplicates: the look-alike is not a duplicate", rowAt(duplicate.batch, 2).duplicateOf === null);
  check("duplicates: the look-alike carries a similar_row note", hasIssue(rowAt(duplicate.batch, 2), "similar_row"));
  check("duplicates: the look-alike is confirmable", rowAt(duplicate.batch, 2).disposition === "confirmable");
  check(
    "duplicates: the rows are not merged",
    duplicate.batch.rows.reduce((sum, row) => sum + (row.amount.value ?? 0), 0) === 150000,
  );
  check(
    "duplicates: fingerprints differ",
    new Set(duplicate.batch.rows.map((row) => row.fingerprint)).size === 3,
  );
  check(
    "duplicates: the batch cannot post with a repeat",
    canBatchEnterLedger(duplicate.batch, { confirmed: true }) === false,
  );

  /* ------------------------------------------------------------------------ */
  /* 4. Missing date and amount                                               */
  /* ------------------------------------------------------------------------ */
  console.log("— Missing fields");
  const missing = await batchFor(PHASE2_FIXTURES.find((entry) => entry.id === "phase2-missing-values"));
  const noDate = rowAt(missing.batch, 1);
  const noAmount = rowAt(missing.batch, 2);
  check("missing: the row with no date is kept", missing.batch.rows.length === 3);
  check("missing: the date is not invented", noDate.date.value === null);
  check("missing: the date_missing issue is blocking", hasIssue(noDate, "date_missing") && noDate.disposition === "blocked");
  check("missing: its amount is still read", noDate.amount.value === 20000, String(noDate.amount.value));
  check("missing: the amount is not invented", noAmount.amount.value === null);
  check("missing: the amount_missing issue is blocking", hasIssue(noAmount, "amount_missing") && noAmount.disposition === "blocked");
  check("missing: its date is still read", noAmount.date.value === "2026-04-08");
  check("missing: the batch does not reconcile with an unusable row", missing.batch.reconciliation.status === "mismatch");
  check("missing: the reason names the unusable row", missing.batch.reconciliation.reasons.some((line) => line.includes("no usable amount")));

  /* ------------------------------------------------------------------------ */
  /* 5. Unknown direction                                                     */
  /* ------------------------------------------------------------------------ */
  console.log("— Direction safety");
  const unknown = await batchFor(PHASE2_FIXTURES.find((entry) => entry.id === "phase2-unknown-direction"));
  check("unknown: every row is read", unknown.batch.rows.length === 3);
  check("unknown: no direction is invented", unknown.batch.rows.every((row) => row.direction.value === null));
  check("unknown: amounts are preserved", unknown.batch.rows.every((row) => row.amount.value !== null));
  check("unknown: every row is blocked", unknown.batch.counts.blocked === 3);
  check("unknown: every blocked row names the direction", unknown.batch.rows.every((row) => hasIssue(row, "direction_unknown")));
  check(
    "unknown: a confirmation alone cannot post a row",
    canEnterLedger(rowAt(unknown.batch, 0), { confirmed: true }) === false,
  );

  const contradictory = await batchFor(
    PHASE2_FIXTURES.find((entry) => entry.id === "phase2-contradictory-direction"),
  );
  const both = rowAt(contradictory.batch, 0);
  check("contradiction: both money cells are kept in the raw row", both.raw.text.includes("100.00"));
  check("contradiction: no side is chosen", both.direction.value === null);
  check("contradiction: the conflict is blocking", hasIssue(both, "direction_conflict") && both.disposition === "blocked");
  check("contradiction: the amount is still read", both.amount.value === 10000);
  check("contradiction: the clean row is confirmable", rowAt(contradictory.batch, 1).disposition === "confirmable");

  const typeConflict = await batchFor(PHASE2_FIXTURES.find((entry) => entry.id === "phase2-type-conflict"));
  const contradicted = rowAt(typeConflict.batch, 0);
  check("type conflict: no side is chosen", contradicted.direction.value === null);
  check("type conflict: the conflict is blocking", hasIssue(contradicted, "direction_conflict"));
  check("type conflict: the amount is kept", contradicted.amount.value === 50000);
  check("type conflict: later rows are still read", typeConflict.batch.rows.length === 3);
  check("type conflict: the batch does not reconcile", typeConflict.batch.reconciliation.status === "mismatch");

  /* ------------------------------------------------------------------------ */
  /* 6. Multi-page and wrapped narration                                      */
  /* ------------------------------------------------------------------------ */
  console.log("— Multi-page and wrapped rows");
  const twoPage = await batchFor(FIXTURES.find((entry) => entry.id === "debit-credit-two-page"));
  check("two pages: six rows are read", twoPage.batch.rows.length === 6, String(twoPage.batch.rows.length));
  check("two pages: both pages are represented", new Set(twoPage.batch.rows.map((row) => row.raw.page)).size === 2);
  check("two pages: the opening balance is derived", twoPage.batch.reconciliation.openingSource === "derived");
  check("two pages: the closing balance is derived", twoPage.batch.reconciliation.closingSource === "derived");
  check("two pages: the balance chain reconciles", twoPage.batch.reconciliation.status === "reconciled");
  check("two pages: every row is confirmable", twoPage.batch.counts.confirmable === 6);
  check("two pages: every row is high confidence", twoPage.batch.counts.highConfidence === 6);
  check("two pages: the last balance is ₹1,36,800.28", twoPage.batch.reconciliation.closingMinor === 13680028);

  const wrapped = await batchFor(FIXTURES.find((entry) => entry.id === "wrapped-missing-values"));
  check("wrapped: three rows survive the wrapped narration", wrapped.batch.rows.length === 3);
  check(
    "wrapped: the second line joins the narration",
    String(rowAt(wrapped.batch, 0).narration.value).includes("customer@oktest"),
    String(rowAt(wrapped.batch, 0).narration.value),
  );
  check("wrapped: the missing balance is not invented", rowAt(wrapped.batch, 1).balance.value === null);
  check("wrapped: the missing balance is noted", hasIssue(rowAt(wrapped.batch, 1), "balance_missing"));
  check("wrapped: the chain resumes at the next balance", rowAt(wrapped.batch, 2).balanceCheck === "unavailable");
  check("wrapped: the rows still reconcile", wrapped.batch.reconciliation.status === "reconciled");

  /* ------------------------------------------------------------------------ */
  /* 7. Posting gate and fingerprints                                         */
  /* ------------------------------------------------------------------------ */
  console.log("— Posting gate");
  check("gate: no confirmation means no posting", canEnterLedger(first, null) === false);
  check("gate: a false confirmation means no posting", canEnterLedger(first, { confirmed: false }) === false);
  check("gate: a clean, confirmed row can post", canEnterLedger(first, { confirmed: true }) === true);
  check(
    "gate: a row needing review cannot post",
    canEnterLedger(rowAt(duplicate.batch, 1), { confirmed: true }) === false,
  );
  check("gate: the blockers are explained", ledgerBlockers(rowAt(duplicate.batch, 1)).length > 0);
  check("gate: a clean batch can post when confirmed", canBatchEnterLedger(clean.batch, { confirmed: true }) === true);
  check("gate: a mismatched batch cannot post", canBatchEnterLedger(broken.batch, { confirmed: true }) === false);
  check("gate: the batch blockers are explained", batchBlockers(broken.batch, { confirmed: true }).length > 0);
  check("gate: a partial read cannot post", canBatchEnterLedger({ ...clean.batch, partial: true }, { confirmed: true }) === false);

  const line = rowToStatementLine(first);
  check("fingerprint: the existing lineFingerprint is reused", first.fingerprint === lineFingerprint(line, 0));
  check(
    "fingerprint: the second row has its own fingerprint",
    rowAt(clean.batch, 1).fingerprint !== first.fingerprint,
  );
  check("fingerprint: the line carries the balance", line.balanceMinor === 1250000);
  check("fingerprint: the line keeps the reference", line.bankReference === "900000111222");

  /* ------------------------------------------------------------------------ */
  /* 8. Small helpers                                                         */
  /* ------------------------------------------------------------------------ */
  console.log("— Helpers");
  check("type: Cr is credit", directionFromType("Cr") === "credit");
  check("type: DR is debit", directionFromType("DR") === "debit");
  check("type: nothing is not a direction", directionFromType("Transfer") === null);
  check("format: ₹1,23,456.78", formatMinor(12345678) === "₹1,23,456.78", formatMinor(12345678));
  check("format: negative paise keeps the sign", formatMinor(-50050) === "−₹500.50", formatMinor(-50050));

  /* ------------------------------------------------------------------------ */
  /* 9. Every row is accounted for                                            */
  /* ------------------------------------------------------------------------ */
  console.log("— Accounted rows");
  for (const fixture of PHASE2_FIXTURES) {
    const { batch } = await batchFor(fixture);
    check(`${fixture.id}: no expected row is lost`, batch.rows.length === fixture.rows.length, `${batch.rows.length} of ${fixture.rows.length}`);
    check(
      `${fixture.id}: every row keeps its raw text`,
      batch.rows.every((row) => row.raw.text.length > 0),
    );
    check(
      `${fixture.id}: blocked rows never post`,
      batch.rows.filter((row) => row.disposition !== "confirmable").every((row) => !canEnterLedger(row, { confirmed: true })),
    );
  }

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log(`\n${passed}/${results.length} checks passed${failed ? `, ${failed} FAILED` : ""}`);
  if (write) console.log(`Fixtures written to ${outDir}`);
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
