#!/usr/bin/env node
/**
 * Can positioned PDF text be grouped into statement rows and debit / credit /
 * balance / narration columns, and does the reader measure the glyphs?
 *
 * Every statement used here is synthetic and built by `qa/lib/pdf-fixture.cjs`.
 * The test states the expected value of each field, so an accuracy number means
 * something: a field is correct when the reading equals what the page was built
 * to say.
 *
 * A layout marked as stress is measured and reported but does not fail the run:
 * the point is to find where the rules stop working, not to hide it.
 *
 * The Phase 1 sections check the reader itself: `/Widths`, rotation, `CropBox`,
 * `cm`, form XObjects, the page tree, dense rows, summary lines and malformed
 * files.
 *
 * Usage: node qa/pdf-layout-tests.cjs [--write]
 *   --write also writes the fixture PDFs to qa/fixtures/pdf/.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

require("./lib/ts-hook.cjs");

const { pdfToRuns } = require("../src/lib/intake/document.ts");
const {
  readLayout,
  assignRow,
  assignRowDetailed,
  looksLikeDate,
} = require("../src/lib/intake/pdf-layout.ts");
const { FIXTURES, buildFixture } = require("./lib/pdf-statement-fixtures.cjs");
const { readDocumentFile } = require("../src/lib/intake/document.ts");
const {
  buildPdf,
  buildCustomPdf,
  streamObject,
  fontDict,
  textAt,
  textRightAt,
  textWidth,
} = require("./lib/pdf-fixture.cjs");

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail && !condition ? ` — ${detail}` : ""}`);
}

/** A measured observation on a stress layout: reported, never a pass or fail. */
function inform(name, value, detail = "") {
  console.log(`INFO  ${name}: ${value}${detail ? ` — ${detail}` : ""}`);
}

const FIELD_ORDER = ["date", "debit", "credit", "amount", "type", "balance"];

function equalField(expected, actual) {
  if (expected === null || expected === undefined) return actual === undefined || actual === "";
  return String(actual ?? "").trim() === String(expected);
}

(async () => {
  const write = process.argv.includes("--write");
  const outDir = path.join(__dirname, "fixtures", "pdf");
  if (write) fs.mkdirSync(outDir, { recursive: true });

  const summary = [];

  for (const fixture of FIXTURES) {
    const bytes = buildFixture(fixture);
    if (write) {
      fs.writeFileSync(path.join(outDir, `${fixture.id}.pdf`), Buffer.from(bytes));
    }

    const started = performance.now();
    const file = await pdfToRuns(bytes);
    for (let run = 0; run < 2; run += 1) await pdfToRuns(bytes);
    const millis = Math.round(((performance.now() - started) / 3) * 100) / 100;
    check(`${fixture.id}: every page is read`, file.pages.length === fixture.pages.length, `${file.pages.length} of ${fixture.pages.length}`);
    check(`${fixture.id}: no page is partial`, file.partial === false);
    check(
      `${fixture.id}: every run keeps a position`,
      file.pages.every((page) => page.runs.every((run) => Number.isFinite(run.x) && Number.isFinite(run.y))),
    );

    const { rows, header, columns } = readLayout(file.pages, { pageWidth: 595 });
    const dataRows = rows.filter((row) => {
      const assigned = columns.length > 0 ? assignForTest(row, columns) : {};
      return looksLikeDate(assigned.date ?? "") || row.cells.some((cell) => looksLikeDate(cell.text));
    });

    const mapped = dataRows.map((row) => ({ page: row.page, ...assignForTest(row, columns) }));
    let correct = 0;
    let total = 0;
    const misses = [];

    for (const expected of fixture.expectations) {
      const found = mapped.find(
        (row) => row.page === expected.page && String(row.date ?? "").trim() === expected.date,
      );
      if (!found) {
        for (const key of FIELD_ORDER) if (expected[key] !== undefined) total += 1;
        total += 1;
        misses.push(`${expected.date}: row not found`);
        continue;
      }

      for (const key of FIELD_ORDER) {
        if (expected[key] === undefined) continue;
        total += 1;
        if (equalField(expected[key], found[key])) correct += 1;
        else misses.push(`${expected.date} ${key}: expected ${expected[key]}, got ${found[key] ?? "nothing"}`);
      }

      total += 1;
      const narration = found.narration ?? "";
      if (expected.has && narration.includes(expected.has)) correct += 1;
      else misses.push(`${expected.date} narration: expected to contain "${expected.has}", got "${narration}"`);
    }

    const accuracy = total === 0 ? 0 : Math.round((correct / total) * 1000) / 10;
    const allRuns = file.pages.reduce((sum, page) => sum + page.runs.length, 0);
    const measured = file.pages.reduce(
      (sum, page) => sum + page.runs.filter((run) => run.measured).length,
      0,
    );
    const lowRows = dataRows.filter(
      (row) => assignRowDetailed(row, columns).confidence !== "high",
    ).length;
    summary.push({
      id: fixture.id,
      stress: Boolean(fixture.stress),
      millis,
      pages: file.pages.length,
      runs: allRuns,
      measured: allRuns === 0 ? 0 : Math.round((measured / allRuns) * 1000) / 10,
      lowRows,
      rows: dataRows.length,
      expectedRows: fixture.rowCount,
      columns: columns.map((column) => column.key),
      accuracy,
      misses,
    });

    if (fixture.stress) {
      inform(`${fixture.id}: rows found`, `${dataRows.length} of ${fixture.rowCount}`);
      inform(`${fixture.id}: header cell`, header ? `${header.cells.length} cell(s)` : "none");
      inform(`${fixture.id}: field accuracy`, `${accuracy}%`);
      inform(`${fixture.id}: columns`, columns.map((column) => column.key).join(", "));
    } else {
      check(`${fixture.id}: the expected number of rows is found`, dataRows.length === fixture.rowCount, `${dataRows.length} of ${fixture.rowCount}`);
      if (fixture.derived) {
        check(
          `${fixture.id}: columns are derived from the data`,
          columns.length > 0 && columns.every((column) => !/^(?:column|money)\d/.test(column.key)),
          columns.map((column) => column.key).join(", "),
        );
      } else {
        check(`${fixture.id}: a header row is recognised`, header !== null);
      }
      check(
        `${fixture.id}: every expected column is named`,
        fixture.columns.every((column) => columns.some((bound) => bound.key === column.key)),
        columns.map((column) => column.key).join(", "),
      );
      check(`${fixture.id}: every field is read correctly`, accuracy === 100, misses.slice(0, 3).join(" | "));
    }
  }

  /* ------------------------------------------------------------------------ */
  /* The text reader must still behave exactly as before.                      */
  /* ------------------------------------------------------------------------ */
  console.log("\n— The existing text reader is unchanged");
  const fixture = FIXTURES[0];
  const bytes = buildFixture(fixture);
  const plain = await readDocumentFile(bytes, "statement.pdf");
  check("a statement PDF is still read as text", plain.ok === true);
  check("the page marker is still in the text", plain.ok && plain.text.startsWith("[Page 1]"));
  check("both pages are still reported", plain.ok && plain.pages === 2, plain.ok ? String(plain.pages) : "");
  check("the text still carries a row", plain.ok && plain.text.includes("01/04/2026"));
  check("the text still carries a lakh amount", plain.ok && plain.text.includes("1,23,456.78"));

  /* ------------------------------------------------------------------------ */
  /* Continuation lines and footers                                            */
  /* ------------------------------------------------------------------------ */
  console.log("\n— Wrapped lines, footers and page breaks");
  const wrapped = FIXTURES.find((entry) => entry.id === "wrapped-missing-values");
  const wrappedRows = await pdfToRuns(buildFixture(wrapped));
  const wrappedLayout = readLayout(wrappedRows.pages, { pageWidth: 595 });
  const continuationRow = wrappedLayout.rows.find((row) => row.cells.some((cell) => cell.text.includes("customer@oktest")));
  check(
    "a wrapped narration joins its row",
    Boolean(continuationRow) &&
      continuationRow.cells.some((cell) => cell.text.includes("UPI/RAVI KUMAR/") && cell.text.includes("customer@oktest")),
    continuationRow ? continuationRow.cells.map((cell) => cell.text).join(" | ") : "no row",
  );
  check(
    "a page footer does not join the last transaction",
    wrappedLayout.rows.every((row) => row.cells.every((cell) => !cell.text.includes("computer generated"))),
  );

  const twoPage = FIXTURES.find((entry) => entry.id === "debit-credit-two-page");
  const twoPageLayout = readLayout((await pdfToRuns(buildFixture(twoPage))).pages, { pageWidth: 595 });
  const pageTwoRows = twoPageLayout.rows.filter(
    (row) => row.page === 2 && row.cells.some((cell) => looksLikeDate(cell.text)),
  );
  check("the second page keeps its own rows", pageTwoRows.length === 2, String(pageTwoRows.length));

  const repeatedHeader = twoPageLayout.rows.find(
    (row) => row.page === 2 && row.cells.some((cell) => cell.text.includes("Withdrawal")),
  );
  check("the repeated page header is a header, not a row", Boolean(repeatedHeader));
  check(
    "the repeated header does not become a transaction",
    !pageTwoRows.some((row) => row.cells.some((cell) => cell.text.includes("Withdrawal"))),
  );

  /* ------------------------------------------------------------------------ */
  /* Difficult positioning                                                     */
  /* ------------------------------------------------------------------------ */
  console.log("\n— Difficult positioning");
  const charFixture = FIXTURES.find((entry) => entry.id === "char-by-char");
  const charRuns = await pdfToRuns(buildFixture(charFixture));
  const charCount = charRuns.pages[0].runs.length;
  check("per-character text arrives as separate runs", charCount > 100, String(charCount));

  const charLayout = readLayout(charRuns.pages, { pageWidth: 595 });
  const charHeaderCells = charLayout.header?.cells.length ?? 0;
  check(
    "per-character header columns are still separated",
    charHeaderCells === 5,
    `${charHeaderCells} header cell(s)`,
  );
  const charRow = charLayout.rows.find((row) => row.cells.some((cell) => looksLikeDate(cell.text)));
  const charFields = charRow ? assignRow(charRow, charLayout.columns) : {};
  // No space glyph is drawn, so word boundaries come only from the estimated
  // advance between runs. On this fixture they survive; the report says why
  // that is luck as much as method.
  check(
    "per-character narration keeps readable words",
    typeof charFields.narration === "string" &&
      charFields.narration.includes("UPI") &&
      charFields.narration.includes("RECEIPT"),
    String(charFields.narration ?? "nothing"),
  );
  inform("per-character narration reads as", String(charFields.narration ?? "nothing"));

  const tight = FIXTURES.find((entry) => entry.id === "tight-columns");
  const tightLayout = readLayout((await pdfToRuns(buildFixture(tight))).pages, { pageWidth: 595 });
  const tightRows = tightLayout.rows.filter((row) =>
    row.cells.some((cell) => looksLikeDate(cell.text)),
  );
  check("tight columns still split into separate rows", tightRows.length === 3, String(tightRows.length));

  /* ------------------------------------------------------------------------ */
  /* Phase 1: the font dictionary sets the advance                             */
  /* ------------------------------------------------------------------------ */
  console.log("\n— Phase 1: font widths");
  const digitFont = wideDigitFont();
  const widthPage = customPdf([{ content: textAt(100, 400, 10, "1234") }], { font: digitFont });
  const widthRun = (await pdfToRuns(widthPage)).pages[0]?.runs.find((run) => run.text === "1234");
  check(
    "a /Widths array sets the run width",
    Boolean(widthRun) && Math.abs((widthRun.width ?? 0) - 40) < 0.05,
    widthRun ? `${widthRun.width} pt, expected 40` : "no run",
  );
  check("a measured run is marked measured", widthRun?.measured === true);

  const standardPage = customPdf([{ content: textAt(100, 400, 10, "1234") }], { font: fontDict() });
  const standardRun = (await pdfToRuns(standardPage)).pages[0]?.runs.find((run) => run.text === "1234");
  check(
    "a standard Helvetica width table is used when /Widths is absent",
    Boolean(standardRun) && Math.abs((standardRun.width ?? 0) - 22.24) < 0.05,
    standardRun ? `${standardRun.width} pt, expected 22.24` : "no run",
  );

  const unknownPage = customPdf([{ content: textAt(100, 400, 10, "1234") }], {
    font: fontDict({ widths: false, baseFont: "BankGothic" }),
  });
  const unknownRun = (await pdfToRuns(unknownPage)).pages[0]?.runs.find((run) => run.text === "1234");
  check(
    "an unknown font without widths falls back to an estimate",
    Boolean(unknownRun) && unknownRun.measured === false && Math.abs((unknownRun.width ?? 0) - 20) < 0.05,
    unknownRun ? `${unknownRun.width} pt, measured ${unknownRun.measured}` : "no run",
  );

  // A Type0 (CID) font: two-byte codes, widths from /W, text from /ToUnicode.
  const cidPdf = buildCustomPdf([
    { dict: "<< /Type /Catalog /Pages 2 0 R >>" },
    { dict: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
    {
      dict:
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] " +
        "/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    },
    streamObject("", "BT /F1 10 Tf 1 0 0 1 100 400 Tm <0001000200030001> Tj ET", false),
    {
      dict:
        "<< /Type /Font /Subtype /Type0 /BaseFont /TestCID /Encoding /Identity-H " +
        "/DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
    },
    {
      dict:
        "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /TestCID /DW 1000 " +
        "/W [1 [600 700 300]] >>",
    },
    streamObject(
      "",
      "begincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n" +
        "3 beginbfchar\n<0001> <0041>\n<0002> <0042>\n<0003> <0020>\nendbfchar\nendcmap",
      true,
    ),
  ]);
  const cidRun = (await pdfToRuns(cidPdf)).pages[0]?.runs.find((run) => run.text === "AB A");
  check(
    "a CID font reads its two-byte codes",
    Boolean(cidRun),
    (await pdfToRuns(cidPdf)).pages[0]?.runs.map((run) => run.text).join(" | "),
  );
  check(
    "a CID font measures from /W",
    Boolean(cidRun) && Math.abs((cidRun.width ?? 0) - 22) < 0.05 && cidRun.measured === true,
    cidRun ? `${cidRun.width} pt, expected 22` : "no run",
  );

  const widthsStatement = buildPdf(FIXTURES[0].pages, { compress: false, widths: true });
  const widthsRuns = await pdfToRuns(widthsStatement);
  check(
    "a statement with /Widths is read fully measured",
    widthsRuns.pages.every((page) => page.runs.every((run) => run.measured === true)),
  );
  const widthsLayout = readLayout(widthsRuns.pages);
  check(
    "the measured statement still names every column",
    widthsLayout.columns.every((column) => !column.key.startsWith("column")),
    widthsLayout.columns.map((column) => column.key).join(", "),
  );

  /* ------------------------------------------------------------------------ */
  /* Phase 1: page tree, rotation, crop box and transforms                     */
  /* ------------------------------------------------------------------------ */
  console.log("\n— Phase 1: page structure");

  // /Rotate 90 and a text matrix turned with the page: the page is landscape on
  // screen, so a point at user (195, 100) is shown at display (100, 400).
  const rotatedPage = customPdf([
    { rotate: 90, content: "BT /F1 9 Tf 0 1 -1 0 195 100 Tm (ROTATED) Tj ET" },
  ]);
  const rotated = await pdfToRuns(rotatedPage);
  const rotatedRun = rotated.pages[0]?.runs.find((run) => run.text === "ROTATED");
  check(
    "a rotated page maps text into display space",
    Boolean(rotatedRun) && Math.abs(rotatedRun.x - 100) < 0.5 && Math.abs(rotatedRun.y - 400) < 0.5,
    rotatedRun ? `${rotatedRun.x.toFixed(2)}, ${rotatedRun.y.toFixed(2)}` : "no run",
  );
  check(
    "a rotated page reports its display size",
    rotated.pages[0]?.width === 842 && rotated.pages[0]?.height === 595,
    `${rotated.pages[0]?.width} x ${rotated.pages[0]?.height}`,
  );

  // CropBox [50 50 545 792] and a 2x `cm`: user (50, 750) is display (0, 700).
  const scaledPage = customPdf([
    {
      cropBox: [50, 50, 545, 792],
      content: "q 2 0 0 2 0 0 cm BT /F1 9 Tf 1 0 0 1 25 375 Tm (CROPPED) Tj ET Q",
    },
  ]);
  const scaled = await pdfToRuns(scaledPage);
  const scaledRun = scaled.pages[0]?.runs.find((run) => run.text === "CROPPED");
  check(
    "the crop box and a cm scale move and resize the run",
    Boolean(scaledRun) &&
      Math.abs(scaledRun.x - 0) < 0.5 &&
      Math.abs(scaledRun.y - 700) < 0.5 &&
      Math.abs(scaledRun.size - 18) < 0.05 &&
      Math.abs((scaledRun.width ?? 0) - textWidth("CROPPED", 9) * 2) < 0.1,
    scaledRun ? `${scaledRun.x.toFixed(2)}, ${scaledRun.y.toFixed(2)}, size ${scaledRun.size}` : "no run",
  );

  const formPage = customPdf(
    [
      {
        content: "q /Fm1 Do Q",
        forms: [{ name: "Fm1", content: textAt(60, 700, 9, "FORM TEXT"), matrix: [1, 0, 0, 1, 10, 20] }],
      },
    ],
  );
  const formRun = (await pdfToRuns(formPage)).pages[0]?.runs.find((run) => run.text === "FORM TEXT");
  check(
    "text inside a form XObject is read at its drawn position",
    Boolean(formRun) && Math.abs(formRun.x - 70) < 0.5 && Math.abs(formRun.y - 720) < 0.5,
    formRun ? `${formRun.text} at ${formRun.x.toFixed(2)}, ${formRun.y.toFixed(2)}` : "no run",
  );

  const multiPage = customPdf([
    { content: [textAt(60, 700, 9, "STREAM ONE"), textAt(60, 680, 9, "STREAM TWO")] },
  ]);
  const multiRun = await pdfToRuns(multiPage);
  check(
    "every content stream of a page is read",
    ["STREAM ONE", "STREAM TWO"].every((text) => multiRun.pages[0]?.runs.some((run) => run.text === text)),
    multiRun.pages[0]?.runs.map((run) => run.text).join(" | "),
  );

  // The page tree lists page 4 before page 3, and page 4 holds "FIRST PAGE".
  const treeOrder = buildCustomPdf([
    { dict: "<< /Type /Catalog /Pages 2 0 R >>" },
    // Resources on the /Pages node must be inherited by both pages.
    {
      dict:
        "<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 2 " +
        "/Resources << /Font << /F1 7 0 R >> >> >>",
    },
    { dict: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 5 0 R >>" },
    { dict: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 6 0 R >>" },
    streamObject("", textAt(60, 700, 9, "SECOND PAGE"), false),
    streamObject("", textAt(60, 700, 9, "FIRST PAGE"), false),
    { dict: fontDict() },
  ]);
  const ordered = await pdfToRuns(treeOrder);
  check(
    "pages follow the page tree, not the file order",
    ordered.pages[0]?.runs.some((run) => run.text === "FIRST PAGE"),
    ordered.pages[0]?.runs.map((run) => run.text).join(" | "),
  );

  /* ------------------------------------------------------------------------ */
  /* Phase 1: dense rows, summaries and confidence                             */
  /* ------------------------------------------------------------------------ */
  console.log("\n— Phase 1: layout rules");
  const denseOps = [];
  for (let index = 0; index < 5; index += 1) {
    const y = 760 - index * 4;
    denseOps.push(textAt(40, y, 14, `0${index + 1}/04/2026`));
    denseOps.push(textRightAt(300, y, 14, "1,000.00"));
  }
  const denseLayout = readLayout((await pdfToRuns(customPdf([{ content: denseOps.join("\n") }]))).pages);
  const denseRows = denseLayout.rows.filter((row) => row.cells.some((cell) => looksLikeDate(cell.text)));
  check("rows four points apart stay separate at 14 pt type", denseRows.length === 5, String(denseRows.length));

  const summaryOps = [
    textAt(40, 768, 9, "01/04/2026"),
    textAt(110, 768, 9, "UPI/RAVI KUMAR"),
    textRightAt(495, 768, 9, "2,500.00"),
    textRightAt(568, 768, 9, "1,37,938.28"),
    textAt(40, 758, 9, "Closing Balance"),
    textRightAt(568, 758, 9, "1,37,938.28"),
  ];
  const summaryLayout = readLayout((await pdfToRuns(customPdf([{ content: summaryOps.join("\n") }]))).pages);
  const closing = summaryLayout.rows.find((row) => row.cells.some((cell) => /closing balance/i.test(cell.text)));
  const transaction = summaryLayout.rows.find((row) => row.cells.some((cell) => looksLikeDate(cell.text)));
  check("a closing balance is marked as a summary", closing?.summary === true);
  check(
    "a closing balance does not join the transaction above it",
    Boolean(transaction) && transaction.cells.every((cell) => !/closing balance/i.test(cell.text)),
    transaction ? transaction.cells.map((cell) => cell.text).join(" | ") : "no row",
  );

  const sided = FIXTURES.find((entry) => entry.id === "one-sided-money");
  const sidedLayout = readLayout((await pdfToRuns(buildFixture(sided))).pages);
  const sidedRow = sidedLayout.rows.find((row) => row.cells.some((cell) => cell.text === "20/04/2026"));
  const sidedFields = sidedRow ? assignRowDetailed(sidedRow, sidedLayout.columns) : null;
  check(
    "debit and credit are not named when the side is unproven",
    Boolean(sidedFields) && !sidedFields.fields.debit && !sidedFields.fields.credit,
    sidedFields ? JSON.stringify(sidedFields.fields) : "no row",
  );
  check(
    "an unproven side is reported, not hidden",
    sidedLayout.notes.some((note) => /amount|unassigned|not proven/i.test(note)),
    sidedLayout.notes.join("; "),
  );

  const headerLayout = twoPageLayout;
  const headerMoney = headerLayout.columns.filter((column) => /^(debit|credit)$/.test(column.key));
  check(
    "a header that names both sides is trusted",
    headerMoney.length === 2 && !headerLayout.notes.some((note) => /not proven|unassigned/.test(note)),
    headerLayout.notes.join("; "),
  );

  /* ------------------------------------------------------------------------ */
  /* Phase 1: malformed files                                                  */
  /* ------------------------------------------------------------------------ */
  console.log("\n— Phase 1: malformed input");
  const intact = buildFixture(FIXTURES[0]);
  const withoutXref = Buffer.from(intact).subarray(0, Buffer.from(intact).indexOf("xref"));
  let brokenRead = null;
  try {
    brokenRead = await pdfToRuns(new Uint8Array(withoutXref));
  } catch (error) {
    brokenRead = { error: error.code ?? error.message };
  }
  check(
    "a file with no cross-reference table still reads",
    Array.isArray(brokenRead?.pages) && brokenRead.pages.length === 2,
    brokenRead?.error ? String(brokenRead.error) : String(brokenRead?.pages?.length),
  );

  const truncated = intact.subarray(0, Math.floor(intact.length * 0.3));
  let truncatedResult = null;
  try {
    truncatedResult = { pages: (await pdfToRuns(truncated)).pages.length };
  } catch (error) {
    truncatedResult = { error: error.code ?? error.message };
  }
  check(
    "a truncated file fails with a typed reason, not a crash",
    truncatedResult.pages !== undefined || truncatedResult.error === "corrupt_pdf",
    JSON.stringify(truncatedResult),
  );

  const badOperators = customPdf([{ content: "BT /F1 9 Tf (unbalanced string" }]);
  let operatorResult = null;
  try {
    operatorResult = (await pdfToRuns(badOperators)).pages[0]?.runs.length ?? 0;
  } catch (error) {
    operatorResult = `threw ${error.message}`;
  }
  check("a broken content stream does not throw", typeof operatorResult === "number", String(operatorResult));

  /* ------------------------------------------------------------------------ */
  /* The measured accuracy                                                     */
  /* ------------------------------------------------------------------------ */
  console.log("\n— Measured accuracy");
  const header = ["fixture", "pages", "runs", "rows", "fields %", "widths %", "low rows", "ms", "notes"];
  console.log(header.join("\t"));
  for (const entry of summary) {
    console.log(
      [
        `${entry.id}${entry.stress ? " (stress)" : ""}`,
        entry.pages,
        entry.runs,
        `${entry.rows}/${entry.expectedRows}`,
        entry.accuracy,
        entry.measured,
        entry.lowRows,
        entry.millis,
        entry.misses.length === 0 ? "clean" : `${entry.misses.length} miss(es)`,
      ].join("\t"),
    );
    for (const miss of entry.misses) console.log(`\t\t  - ${miss}`);
  }

  const reliable = summary.filter((entry) => !entry.stress);
  const reliableAverage =
    reliable.reduce((sum, entry) => sum + entry.accuracy, 0) / Math.max(1, reliable.length);
  console.log(`\nReliable layouts: ${reliable.length}, average field accuracy ${reliableAverage.toFixed(1)}%`);

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log(`\n${passed}/${results.length} checks passed${failed ? `, ${failed} FAILED` : ""}`);
  if (write) console.log(`Fixtures written to ${outDir}`);
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

/** Local copy of the assignment rule, so the report measures the real function. */
function assignForTest(row, columns) {
  return assignRow(row, columns);
}

/** A font whose digits are one em wide, so a width can be checked exactly. */
function wideDigitFont() {
  const widths = [];
  for (let code = 32; code <= 126; code += 1) {
    widths.push(code >= 48 && code <= 57 ? 1000 : 556);
  }
  return (
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 32 /LastChar 126 " +
    `/Widths [${widths.join(" ")}] >>`
  );
}

/**
 * Builds a one-font PDF with page attributes and form XObjects.
 *
 * `specs` entries: `{ content, rotate, cropBox, mediaBox, forms }`, where
 * `content` is a string or a list of streams and `forms` entries are
 * `{ name, content, matrix }`.
 */
function customPdf(specs, options = {}) {
  const objects = [];
  const add = (object) => {
    objects.push(object);
    return objects.length;
  };

  add({ dict: "<< /Type /Catalog /Pages 2 0 R >>" });
  const pagesSlot = add({ dict: "" });
  const fontId = add({ dict: options.font ?? fontDict() });
  const pageIds = [];

  for (const spec of specs) {
    const formEntries = [];
    for (const form of spec.forms ?? []) {
      const matrix = (form.matrix ?? [1, 0, 0, 1, 0, 0]).join(" ");
      const id = add(
        streamObject(
          `/Type /XObject /Subtype /Form /BBox [0 0 700 1000] /Matrix [${matrix}] ` +
            `/Resources << /Font << /F1 ${fontId} 0 R >> >>`,
          form.content,
          false,
        ),
      );
      formEntries.push(`/${form.name} ${id} 0 R`);
    }

    const streams = Array.isArray(spec.content) ? spec.content : [spec.content];
    const contentIds = streams.map((content) => add(streamObject("", content, false)));
    const pageId = add({ dict: "" });
    const contents =
      contentIds.length === 1
        ? `/Contents ${contentIds[0]} 0 R`
        : `/Contents [${contentIds.map((id) => `${id} 0 R`).join(" ")}]`;
    const xobjects = formEntries.length > 0 ? ` /XObject << ${formEntries.join(" ")} >>` : "";

    objects[pageId - 1].dict =
      `<< /Type /Page /Parent 2 0 R /MediaBox [${(spec.mediaBox ?? [0, 0, 595, 842]).join(" ")}]` +
      (spec.cropBox ? ` /CropBox [${spec.cropBox.join(" ")}]` : "") +
      (spec.rotate ? ` /Rotate ${spec.rotate}` : "") +
      ` /Resources << /Font << /F1 ${fontId} 0 R >>${xobjects} >> ${contents} >>`;
    pageIds.push(pageId);
  }

  objects[pagesSlot - 1].dict =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  return buildCustomPdf(objects);
}
