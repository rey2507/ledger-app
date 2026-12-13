#!/usr/bin/env node
/**
 * Synthetic Indian bank statement layouts for the Phase 0 geometry proof.
 *
 * Every name, account, UPI handle, amount and reference below is invented. The
 * pages are built at known coordinates so the test can state what each row
 * should say and where each cell should sit.
 *
 * Layouts are chosen to test the shapes a real export presents, not to imitate
 * one bank exactly:
 *
 *   1. debit / credit columns, two pages, repeated header, lakh grouping
 *   2. one signed amount column plus a Dr/Cr type column
 *   3. wrapped narration, a missing balance, a missing reference
 *   4. tight columns, 7 pt, wide amounts 2 pt apart
 *   5. every character placed separately (no space glyphs)
 *   6. a Flate-compressed statement
 */
"use strict";

const { buildPdf, textAt, textRightAt, textWidth } = require("./pdf-fixture.cjs");

const HEADER_SIZE = 8;
const BODY_SIZE = 9;
const HEADER_Y = 790;
const FIRST_ROW_Y = 768;
const ROW_STEP = 18;

/**
 * Renders a header and a list of rows.
 *
 * `columns` is the layout: each has a header label, a left edge `x`, and, for a
 * money column, a `right` edge the amount is aligned to.
 */
function page({ columns, rows, title, width = 595, footer }) {
  const ops = [];
  if (title) ops.push(textAt(40, 815, 10, title));
  ops.push(columns.map((column) => textAt(column.x, HEADER_Y, HEADER_SIZE, column.header)).join("\n"));

  rows.forEach((row, index) => {
    const y = FIRST_ROW_Y - index * ROW_STEP;
    columns.forEach((column, columnIndex) => {
      const value = row.cells[columnIndex];
      if (value === null || value === undefined || value === "") return;
      ops.push(
        column.numeric
          ? textRightAt(column.right, y, BODY_SIZE, value)
          : textAt(column.x, y, BODY_SIZE, value),
      );
    });
    for (const line of row.extra ?? []) {
      ops.push(textAt(line.x, y - (line.drop ?? 11), BODY_SIZE, line.text));
    }
  });

  if (footer) ops.push(textAt(40, 60, 8, footer));
  return { content: ops.join("\n"), width };
}

/* -------------------------------------------------------------------------- */
/* 1. Debit and credit columns, two pages                                     */
/* -------------------------------------------------------------------------- */

const debitCreditColumns = [
  { key: "date", header: "Date", x: 40 },
  { key: "narration", header: "Narration", x: 105 },
  { key: "reference", header: "Chq/Ref No", x: 305 },
  { key: "debit", header: "Withdrawal Amt", x: 390, right: 435, numeric: true },
  { key: "credit", header: "Deposit Amt", x: 450, right: 495, numeric: true },
  { key: "balance", header: "Closing Balance", x: 510, right: 570, numeric: true },
];

const debitCreditPage1 = page({
  title: "Statement of Account - A/c XX1234",
  columns: debitCreditColumns,
  footer: "Page 1 of 2 - computer generated, no signature required",
  rows: [
    { cells: ["01/04/2026", "UPI/RAVI KUMAR/customer@oktest", "900000111222", "", "2,500.00", "18,400.00"] },
    { cells: ["02/04/2026", "NEFT CR ABC TRADERS", "N123456789", "", "1,23,456.78", "1,41,856.78"] },
    { cells: ["03/04/2026", "UPI/SUPPLIER CO/pay@oktest", "900000222333", "486.00", "", "1,41,370.78"] },
    { cells: ["04/04/2026", "ATM WDL CASH", "", "5,000.00", "", "1,36,370.78"] },
  ],
});

const debitCreditPage2 = page({
  title: "Statement of Account - A/c XX1234",
  columns: debitCreditColumns,
  footer: "Page 2 of 2 - computer generated, no signature required",
  rows: [
    { cells: ["05/04/2026", "IMPS/RAVI KUMAR", "900000333444", "", "750.00", "1,37,120.78"] },
    { cells: ["06/04/2026", "UPI/SWIGGY/merchant@oktest", "900000444555", "320.50", "", "1,36,800.28"] },
  ],
});

/* -------------------------------------------------------------------------- */
/* 2. One signed amount column plus Dr/Cr                                     */
/* -------------------------------------------------------------------------- */

const signedColumns = [
  { key: "date", header: "Txn Date", x: 40 },
  { key: "narration", header: "Description", x: 120 },
  { key: "type", header: "Type", x: 340 },
  { key: "amount", header: "Amount", x: 380, right: 460, numeric: true },
  { key: "balance", header: "Balance", x: 500, right: 560, numeric: true },
];

const signedPage = page({
  title: "Account Statement",
  columns: signedColumns,
  rows: [
    { cells: ["01-Apr-2026", "UPI RECEIPT FROM RAVI KUMAR", "Cr", "1,500.00", "21,500.00"] },
    { cells: ["02-Apr-2026", "VENDOR PAYMENT SUPPLIER CO", "Dr", "2,250.75", "19,249.25"] },
    { cells: ["03-Apr-2026", "INTEREST CREDIT", "Cr", "125.00", "19,374.25"] },
  ],
});

/* -------------------------------------------------------------------------- */
/* 3. Wrapped narration, missing balance, missing reference                   */
/* -------------------------------------------------------------------------- */

const wrappedColumns = [
  { key: "date", header: "Value Date", x: 40 },
  { key: "narration", header: "Narration", x: 110 },
  { key: "reference", header: "Ref No", x: 320 },
  { key: "debit", header: "Debit", x: 380, right: 430, numeric: true },
  { key: "credit", header: "Credit", x: 445, right: 490, numeric: true },
  { key: "balance", header: "Running Balance", x: 505, right: 570, numeric: true },
];

const wrappedPage = page({
  title: "Statement of Account",
  columns: wrappedColumns,
  rows: [
    {
      cells: ["07/04/2026", "UPI/RAVI KUMAR/", "900000555666", "", "1,000.00", "22,500.00"],
      extra: [{ x: 110, text: "customer@oktest", drop: 11 }],
    },
    {
      cells: ["08/04/2026", "NEFT CR ABC TRADERS", "N987654321", "", "12,345.00", ""],
      extra: [{ x: 110, text: "INVOICE SETTLEMENT MARCH", drop: 11 }],
    },
    { cells: ["09/04/2026", "CHQ PAID", "", "3,000.00", "", "31,845.00"] },
  ],
});

/* -------------------------------------------------------------------------- */
/* 4. Tight columns, small type, wide amounts                                 */
/* -------------------------------------------------------------------------- */

const tightColumns = [
  { key: "date", header: "Date", x: 30 },
  { key: "narration", header: "Narration", x: 80 },
  { key: "debit", header: "Debit", x: 250, right: 298, numeric: true },
  { key: "credit", header: "Credit", x: 300, right: 358, numeric: true },
  { key: "balance", header: "Balance", x: 370, right: 430, numeric: true },
];

function tightPage() {
  const ops = [];
  ops.push(textAt(30, 815, 8, "Compact statement layout"));
  ops.push(tightColumns.map((column) => textAt(column.x, HEADER_Y, 7, column.header)).join("\n"));
  const rows = [
    ["01/04/2026", "UPI/ABC TRADERS/PAYMENT FOR APRIL", "1,23,456.78", "", "5,67,890.12"],
    ["02/04/2026", "UPI/ABC TRADERS/REFUND", "", "1,23,456.78", "6,91,346.90"],
    ["03/04/2026", "BANK CHARGES", "118.00", "", "6,91,228.90"],
  ];
  rows.forEach((cells, index) => {
    const y = FIRST_ROW_Y - index * ROW_STEP;
    tightColumns.forEach((column, columnIndex) => {
      const value = cells[columnIndex];
      if (!value) return;
      ops.push(
        column.numeric
          ? textRightAt(column.right, y, 7, value)
          : textAt(column.x, y, 7, value),
      );
    });
  });
  return ops.join("\n");
}

/* -------------------------------------------------------------------------- */
/* 5. Every character placed separately                                       */
/* -------------------------------------------------------------------------- */

function charByCharPage() {
  const size = 9;
  const ops = [];
  ops.push(textAt(40, 815, 10, "Statement with per-character positioning"));
  // The header sits over its own column, as a real generator would place it.
  tightChar(ops, 40, HEADER_Y, 8, "Txn Date");
  tightChar(ops, 120, HEADER_Y, 8, "Description");
  tightChar(ops, 340, HEADER_Y, 8, "Type");
  tightChar(ops, 380, HEADER_Y, 8, "Amount");
  tightChar(ops, 500, HEADER_Y, 8, "Balance");
  const rows = [
    "01/04/2026 | UPI RECEIPT RAVI | Cr | 1,500.00 | 21,500.00",
    "02/04/2026 | VENDOR PAYMENT SUPPLIER | Dr | 2,250.75 | 19,249.25",
  ];
  rows.forEach((row, index) => {
    const y = FIRST_ROW_Y - index * ROW_STEP;
    // Each field is placed at its own x; inside a field, every glyph is its own
    // text object, which is how some statement generators emit text.
    tightChar(ops, 40, y, size, index === 0 ? "01/04/2026" : "02/04/2026");
    tightChar(ops, 120, y, size, index === 0 ? "UPI RECEIPT RAVI" : "VENDOR PAYMENT SUPPLIER");
    tightChar(ops, 340, y, size, index === 0 ? "Cr" : "Dr");
    tightChar(ops, 380, y, size, index === 0 ? "1,500.00" : "2,250.75");
    tightChar(ops, 500, y, size, index === 0 ? "21,500.00" : "19,249.25");
  });
  return ops.join("\n");
}

/** Places each character with its own Tm, advancing by the real glyph width. */
function tightChar(ops, x, y, size, value) {
  let cursor = x;
  for (const char of value) {
    if (char !== " ") ops.push(textAt(cursor, y, size, char));
    cursor += textWidth(char, size);
  }
}

/* -------------------------------------------------------------------------- */
/* 6. A page with no column headings at all                                   */
/* -------------------------------------------------------------------------- */

function noHeaderPage() {
  const ops = [textAt(40, 800, 9, "Continued statement - no column headings on this page")];
  const rows = [
    ["12/04/2026", "UPI/RAVI KUMAR", "900000888999", "", "1,250.00", "1,37,938.28"],
    ["13/04/2026", "NEFT CR ABC TRADERS", "N111222333", "", "4,000.00", "1,41,938.28"],
    ["14/04/2026", "CHQ PAID SHARMA", "000451", "2,500.00", "", "1,39,438.28"],
    ["15/04/2026", "ATM WDL SELF", "", "938.28", "", "1,38,500.00"],
    ["16/04/2026", "NEFT CR DIVIDEND", "700000222444", "", "500.00", "1,39,000.00"],
  ];
  rows.forEach((cells, index) => {
    const y = FIRST_ROW_Y - index * ROW_STEP;
    debitCreditColumns.forEach((column, columnIndex) => {
      const value = cells[columnIndex];
      if (!value) return;
      ops.push(
        column.numeric
          ? textRightAt(column.right, y, BODY_SIZE, value)
          : textAt(column.x, y, BODY_SIZE, value),
      );
    });
  });
  return ops.join("\n");
}

/* -------------------------------------------------------------------------- */
/* 6b. Two money columns, one side only (no proof of which is which)          */
/* -------------------------------------------------------------------------- */

function oneSidedPage() {
  const ops = [textAt(40, 800, 9, "Statement without headings - credits only")];
  const rows = [
    ["20/04/2026", "NEFT CR DEPOSIT", "700000111222", "", "1,500.00", "1,40,000.00"],
    ["21/04/2026", "UPI CR DEPOSIT", "700000111333", "", "2,500.00", "1,42,500.00"],
  ];
  rows.forEach((cells, index) => {
    const y = FIRST_ROW_Y - index * ROW_STEP;
    debitCreditColumns.forEach((column, columnIndex) => {
      const value = cells[columnIndex];
      if (!value) return;
      ops.push(
        column.numeric
          ? textRightAt(column.right, y, BODY_SIZE, value)
          : textAt(column.x, y, BODY_SIZE, value),
      );
    });
  });
  return ops.join("\n");
}

/* -------------------------------------------------------------------------- */
/* 7. Compressed                                                              */
/* -------------------------------------------------------------------------- */

const compressedPage = page({
  title: "Statement of Account - compressed",
  columns: debitCreditColumns,
  rows: [
    { cells: ["10/04/2026", "UPI/RAVI KUMAR", "900000666777", "", "999.00", "1,37,799.28"] },
    { cells: ["11/04/2026", "UPI/SUPPLIER CO", "900000777888", "1,111.00", "", "1,36,688.28"] },
  ],
});

/* -------------------------------------------------------------------------- */
/* The fixtures                                                               */
/* -------------------------------------------------------------------------- */

const FIXTURES = [
  {
    id: "debit-credit-two-page",
    title: "Debit and credit columns, two pages, repeated header, lakh grouping",
    pages: [debitCreditPage1.content, debitCreditPage2.content],
    compress: false,
    columns: debitCreditColumns.map(({ key, numeric }) => ({ key, numeric: Boolean(numeric) })),
    expectations: [
      { page: 1, date: "01/04/2026", debit: null, credit: "2,500.00", balance: "18,400.00", has: "RAVI KUMAR" },
      { page: 1, date: "02/04/2026", debit: null, credit: "1,23,456.78", balance: "1,41,856.78", has: "ABC TRADERS" },
      { page: 1, date: "03/04/2026", debit: "486.00", credit: null, balance: "1,41,370.78", has: "SUPPLIER" },
      { page: 1, date: "04/04/2026", debit: "5,000.00", credit: null, balance: "1,36,370.78", has: "ATM" },
      { page: 2, date: "05/04/2026", debit: null, credit: "750.00", balance: "1,37,120.78", has: "IMPS" },
      { page: 2, date: "06/04/2026", debit: "320.50", credit: null, balance: "1,36,800.28", has: "SWIGGY" },
    ],
    rowCount: 6,
  },
  {
    id: "signed-amount-drcr",
    title: "One amount column with a Dr/Cr type column",
    pages: [signedPage.content],
    compress: false,
    columns: signedColumns.map(({ key, numeric }) => ({ key, numeric: Boolean(numeric) })),
    expectations: [
      { page: 1, date: "01-Apr-2026", amount: "1,500.00", type: "Cr", balance: "21,500.00", has: "UPI RECEIPT" },
      { page: 1, date: "02-Apr-2026", amount: "2,250.75", type: "Dr", balance: "19,249.25", has: "VENDOR" },
      { page: 1, date: "03-Apr-2026", amount: "125.00", type: "Cr", balance: "19,374.25", has: "INTEREST" },
    ],
    rowCount: 3,
  },
  {
    id: "wrapped-missing-values",
    title: "Wrapped narration, a missing balance and a missing reference",
    pages: [wrappedPage.content],
    compress: false,
    columns: wrappedColumns.map(({ key, numeric }) => ({ key, numeric: Boolean(numeric) })),
    expectations: [
      { page: 1, date: "07/04/2026", debit: null, credit: "1,000.00", balance: "22,500.00", has: "customer@oktest" },
      { page: 1, date: "08/04/2026", debit: null, credit: "12,345.00", balance: null, has: "INVOICE SETTLEMENT" },
      { page: 1, date: "09/04/2026", debit: "3,000.00", credit: null, balance: "31,845.00", has: "CHQ PAID" },
    ],
    rowCount: 3,
    continuationLines: 2,
  },
  {
    id: "tight-columns",
    title: "7 pt type with wide right-aligned amounts close to the next column",
    pages: [tightPage()],
    compress: false,
    columns: tightColumns.map(({ key, numeric }) => ({ key, numeric: Boolean(numeric) })),
    expectations: [
      { page: 1, date: "01/04/2026", debit: "1,23,456.78", credit: null, balance: "5,67,890.12", has: "PAYMENT FOR APRIL" },
      { page: 1, date: "02/04/2026", debit: null, credit: "1,23,456.78", balance: "6,91,346.90", has: "REFUND" },
      { page: 1, date: "03/04/2026", debit: "118.00", credit: null, balance: "6,91,228.90", has: "BANK CHARGES" },
    ],
    rowCount: 3,
  },
  {
    id: "char-by-char",
    title: "Every character placed separately, with no space glyphs",
    pages: [charByCharPage()],
    compress: false,
    columns: signedColumns.map(({ key, numeric }) => ({ key, numeric: Boolean(numeric) })),
    expectations: [
      { page: 1, date: "01/04/2026", amount: "1,500.00", type: "Cr", balance: "21,500.00", has: "RECEIPT" },
      { page: 1, date: "02/04/2026", amount: "2,250.75", type: "Dr", balance: "19,249.25", has: "VENDOR" },
    ],
    rowCount: 2,
    spacesLost: true,
  },
  {
    id: "no-header",
    title: "A page with data rows and no column headings",
    pages: [noHeaderPage()],
    compress: false,
    columns: debitCreditColumns.map(({ key, numeric }) => ({ key, numeric: Boolean(numeric) })),
    expectations: [
      { page: 1, date: "12/04/2026", debit: null, credit: "1,250.00", balance: "1,37,938.28", has: "RAVI" },
      { page: 1, date: "13/04/2026", debit: null, credit: "4,000.00", balance: "1,41,938.28", has: "ABC" },
      { page: 1, date: "14/04/2026", debit: "2,500.00", credit: null, balance: "1,39,438.28", has: "SHARMA" },
      { page: 1, date: "15/04/2026", debit: "938.28", credit: null, balance: "1,38,500.00", has: "ATM" },
      { page: 1, date: "16/04/2026", debit: null, credit: "500.00", balance: "1,39,000.00", has: "DIVIDEND" },
    ],
    rowCount: 5,
    derived: true,
  },
  {
    id: "one-sided-money",
    title: "No header, and only one side of the money is ever used",
    pages: [oneSidedPage()],
    compress: false,
    columns: debitCreditColumns.map(({ key, numeric }) => ({ key, numeric: Boolean(numeric) })),
    expectations: [
      { page: 1, date: "20/04/2026", debit: null, credit: null, amount: "1,500.00", balance: "1,40,000.00", has: "DEPOSIT" },
      { page: 1, date: "21/04/2026", debit: null, credit: null, amount: "2,500.00", balance: "1,42,500.00", has: "DEPOSIT" },
    ],
    rowCount: 2,
    stress: true,
    expectSidesUnknown: true,
  },
  {
    id: "compressed",
    title: "A Flate-compressed statement",
    pages: [compressedPage.content],
    compress: true,
    columns: debitCreditColumns.map(({ key, numeric }) => ({ key, numeric: Boolean(numeric) })),
    expectations: [
      { page: 1, date: "10/04/2026", debit: null, credit: "999.00", balance: "1,37,799.28", has: "RAVI" },
      { page: 1, date: "11/04/2026", debit: "1,111.00", credit: null, balance: "1,36,688.28", has: "SUPPLIER" },
    ],
    rowCount: 2,
  },
];

/* -------------------------------------------------------------------------- */
/* Phase 2 fixtures: balances, duplicates, missing fields, contradictions     */
/* -------------------------------------------------------------------------- */

/** A page with an optional opening line above the rows and a closing line below. */
function phase2Page({ title, columns, rows, opening, closing, omitHeader = false }) {
  const ops = [];
  if (title) ops.push(textAt(40, 815, 10, title));
  if (!omitHeader) {
    ops.push(columns.map((column) => textAt(column.x, HEADER_Y, HEADER_SIZE, column.header)).join("\n"));
  }
  if (opening) {
    ops.push(textAt(40, 780, BODY_SIZE, "Opening Balance"));
    ops.push(textRightAt(570, 780, BODY_SIZE, opening));
  }

  rows.forEach((row, index) => {
    const y = FIRST_ROW_Y - index * ROW_STEP;
    columns.forEach((column, columnIndex) => {
      const value = row[columnIndex];
      if (value === null || value === undefined || value === "") return;
      ops.push(
        column.numeric
          ? textRightAt(column.right, y, BODY_SIZE, value)
          : textAt(column.x, y, BODY_SIZE, value),
      );
    });
  });

  if (closing) {
    const y = FIRST_ROW_Y - rows.length * ROW_STEP;
    ops.push(textAt(40, y, BODY_SIZE, "Closing Balance"));
    ops.push(textRightAt(570, y, BODY_SIZE, closing));
  }
  return ops.join("\n");
}

const summaryPage = phase2Page({
  title: "Statement - April 2026",
  columns: debitCreditColumns,
  opening: "10,000.00",
  closing: "11,799.50",
  rows: [
    ["02/04/2026", "UPI/RAVI KUMAR/customer@oktest", "900000111222", "", "2,500.00", "12,500.00"],
    ["03/04/2026", "VENDOR PAYMENT SUPPLIER CO", "N123456789", "1,200.50", "", "11,299.50"],
    ["04/04/2026", "INTEREST CREDIT", "", "", "500.00", "11,799.50"],
  ],
});

const brokenBalancePage = phase2Page({
  title: "Statement with one wrong running balance",
  columns: debitCreditColumns,
  opening: "20,000.00",
  closing: "22,500.00",
  rows: [
    ["02/04/2026", "SALARY CREDIT", "SAL001", "", "5,000.00", "25,000.00"],
    ["03/04/2026", "RENT PAYMENT", "N555", "1,500.00", "", "23,000.00"],
    ["04/04/2026", "ATM WDL", "", "500.00", "", "22,500.00"],
  ],
});

const duplicatePage = phase2Page({
  title: "Statement with a repeated row and a look-alike row",
  columns: debitCreditColumns,
  opening: "5,000.00",
  closing: "6,500.00",
  rows: [
    ["05/04/2026", "UPI/RAVI KUMAR/customer@oktest", "900000111222", "", "500.00", "5,500.00"],
    ["05/04/2026", "UPI/RAVI KUMAR/customer@oktest", "900000111222", "", "500.00", "6,000.00"],
    ["05/04/2026", "UPI/PRIYA/customer2@oktest", "900000999888", "", "500.00", "6,500.00"],
  ],
});

const missingValuesPage = phase2Page({
  title: "Statement with a missing date and a missing amount",
  columns: debitCreditColumns,
  opening: "1,000.00",
  closing: "850.00",
  rows: [
    ["07/04/2026", "CHQ PAID SHARMA", "000451", "300.00", "", "700.00"],
    ["", "CHQ RETURN", "000452", "", "200.00", "900.00"],
    ["08/04/2026", "BANK CHARGE", "", "", "", "850.00"],
  ],
});

/** No header, one amount column, no balance: the side of the money is unknown. */
function unknownDirectionPage() {
  const ops = [textAt(40, 800, 9, "Statement without headings or balances")];
  const rows = [
    ["10/04/2026", "UPI/RAVI KUMAR/customer@oktest", "1,500.00"],
    ["11/04/2026", "SUPPLIER PAYMENT", "700.00"],
    ["12/04/2026", "BANK CHARGE", "25.00"],
  ];
  rows.forEach((cells, index) => {
    const y = FIRST_ROW_Y - index * ROW_STEP;
    ops.push(textAt(40, y, BODY_SIZE, cells[0]));
    ops.push(textAt(110, y, BODY_SIZE, cells[1]));
    ops.push(textRightAt(400, y, BODY_SIZE, cells[2]));
  });
  return ops.join("\n");
}

const contradictionPage = phase2Page({
  title: "Statement with both debit and credit filled on one row",
  columns: debitCreditColumns,
  opening: "10,000.00",
  closing: "10,400.00",
  rows: [
    ["13/04/2026", "AMBIGUOUS ENTRY", "900000123123", "100.00", "200.00", "9,900.00"],
    ["14/04/2026", "UPI RECEIPT", "900000321321", "", "500.00", "10,400.00"],
  ],
});

const typeConflictPage = phase2Page({
  title: "Statement whose type cell contradicts the amount sign",
  columns: signedColumns,
  rows: [
    ["15/04/2026", "REFUND", "Cr", "-500.00", "9,500.00"],
    ["16/04/2026", "PAYMENT", "Dr", "700.00", "8,800.00"],
    ["17/04/2026", "PAYMENT", "Dr", "200.00", "8,600.00"],
  ],
});

const PHASE2_FIXTURES = [
  {
    id: "phase2-summary-balances",
    title: "Opening and closing balance summary lines with a clean chain",
    pages: [summaryPage],
    compress: false,
    rows: [
      { date: "02/04/2026", direction: "credit", amount: "2,500.00", balance: "12,500.00", reference: "900000111222", has: "RAVI" },
      { date: "03/04/2026", direction: "debit", amount: "1,200.50", balance: "11,299.50", reference: "N123456789", has: "VENDOR" },
      { date: "04/04/2026", direction: "credit", amount: "500.00", balance: "11,799.50", reference: null, has: "INTEREST" },
    ],
    opening: "10,000.00",
    closing: "11,799.50",
    expectReconciled: true,
    expectHighConfidence: 3,
  },
  {
    id: "phase2-broken-balance",
    title: "One running balance that does not follow its amount",
    pages: [brokenBalancePage],
    compress: false,
    rows: [
      { date: "02/04/2026", direction: "credit", amount: "5,000.00", balance: "25,000.00", has: "SALARY" },
      { date: "03/04/2026", direction: "debit", amount: "1,500.00", balance: "23,000.00", has: "RENT" },
      { date: "04/04/2026", direction: "debit", amount: "500.00", balance: "22,500.00", has: "ATM" },
    ],
    opening: "20,000.00",
    closing: "22,500.00",
    expectReconciled: false,
    brokenRow: 2,
  },
  {
    id: "phase2-duplicates",
    title: "A repeated row and a look-alike row that must not be merged",
    pages: [duplicatePage],
    compress: false,
    rows: [
      { date: "05/04/2026", direction: "credit", amount: "500.00", balance: "5,500.00", reference: "900000111222", has: "RAVI" },
      { date: "05/04/2026", direction: "credit", amount: "500.00", balance: "6,000.00", reference: "900000111222", has: "RAVI" },
      { date: "05/04/2026", direction: "credit", amount: "500.00", balance: "6,500.00", reference: "900000999888", has: "PRIYA" },
    ],
    opening: "5,000.00",
    closing: "6,500.00",
    expectReconciled: true,
    expectDuplicateOf: [null, 1, null],
  },
  {
    id: "phase2-missing-values",
    title: "A missing date and a missing amount are reported, not invented",
    pages: [missingValuesPage],
    compress: false,
    rows: [
      { date: "07/04/2026", direction: "debit", amount: "300.00", balance: "700.00", has: "CHQ PAID" },
      { date: null, direction: "credit", amount: "200.00", balance: "900.00", has: "RETURN" },
      { date: "08/04/2026", direction: null, amount: null, balance: "850.00", has: "CHARGE" },
    ],
    opening: "1,000.00",
    closing: "850.00",
    expectReconciled: false,
  },
  {
    id: "phase2-unknown-direction",
    title: "One amount column and no balance, so the side is unknown",
    pages: [unknownDirectionPage()],
    compress: false,
    rows: [
      { date: "10/04/2026", direction: null, amount: "1,500.00", balance: null, has: "RAVI" },
      { date: "11/04/2026", direction: null, amount: "700.00", balance: null, has: "SUPPLIER" },
      { date: "12/04/2026", direction: null, amount: "25.00", balance: null, has: "CHARGE" },
    ],
    expectReconciled: false,
    expectNoDirection: true,
  },
  {
    id: "phase2-contradictory-direction",
    title: "A row with both debit and credit filled is not guessed",
    pages: [contradictionPage],
    compress: false,
    rows: [
      { date: "13/04/2026", direction: null, amount: "100.00", balance: "9,900.00", has: "AMBIGUOUS" },
      { date: "14/04/2026", direction: "credit", amount: "500.00", balance: "10,400.00", has: "RECEIPT" },
    ],
    opening: "10,000.00",
    closing: "10,400.00",
    expectReconciled: false,
  },
  {
    id: "phase2-type-conflict",
    title: "A credit type on a negative amount is a conflict",
    pages: [typeConflictPage],
    compress: false,
    rows: [
      { date: "15/04/2026", direction: null, amount: "500.00", balance: "9,500.00", has: "REFUND" },
      { date: "16/04/2026", direction: "debit", amount: "700.00", balance: "8,800.00", has: "PAYMENT" },
      { date: "17/04/2026", direction: "debit", amount: "200.00", balance: "8,600.00", has: "PAYMENT" },
    ],
    expectReconciled: false,
  },
];

function buildFixture(fixture) {
  return buildPdf(fixture.pages, { compress: fixture.compress });
}

module.exports = {
  FIXTURES,
  PHASE2_FIXTURES,
  buildFixture,
  debitCreditColumns,
  signedColumns,
  wrappedColumns,
  tightColumns,
};
