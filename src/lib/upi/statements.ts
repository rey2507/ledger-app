/**
 * Bank statement parsing and UPI line normalisation.
 *
 * The merchant exports the file themselves from their own bank; nothing here
 * logs in to a bank, reads an SMS, or touches a notification. A row becomes a
 * `statement_lines` record with the fields that matter for reconciliation:
 * value date, amount, direction, a UPI handle and a UPI reference.
 *
 * Every heuristic produces a hint, never a claim. Whether a line settles an
 * invoice is decided later, by a person or by an explicit rule, and only an
 * imported line can support `matched` (see verification.ts).
 */

import { normaliseVpa } from "./upi";
import { readXlsxRows } from "./xlsx";

export type StatementFormat = "csv" | "tsv" | "xlsx";

export interface NormalisedStatementLine {
  valueDate: string;
  narration: string;
  amountMinor: number;
  direction: "credit" | "debit";
  method: "upi" | "bank_transfer" | "card" | "cheque" | "other";
  counterpartyName: string | null;
  counterpartyVpa: string | null;
  upiReference: string | null;
  bankReference: string | null;
  balanceMinor: number | null;
}

export interface ColumnMap {
  date: number;
  description: number | null;
  debit: number | null;
  credit: number | null;
  amount: number | null;
  type: number | null;
  reference: number | null;
  balance: number | null;
  vpa: number | null;
}

/* -------------------------------------------------------------------------- */
/* Table readers                                                              */
/* -------------------------------------------------------------------------- */

/** RFC 4180-style rows, tolerant of quoted commas, quotes and CRLF. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  const source = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char === "\r") {
      // handled with the following \n
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((cells) => cells.map((cell) => cell.trim()));
}

export function detectFormat(filename: string, bytes: Uint8Array): StatementFormat {
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) return "xlsx";
  if (/\.xlsx$/i.test(filename)) return "xlsx";
  if (/\.tsv$/i.test(filename)) return "tsv";
  // A .csv that is actually tab separated is common from Indian bank portals.
  const sample = new TextDecoder().decode(bytes.subarray(0, 4096));
  const firstLine = sample.split(/\r?\n/)[0] ?? "";
  if (!firstLine.includes(",") && firstLine.includes("\t")) return "tsv";
  return "csv";
}

export async function readStatementRows(
  format: StatementFormat,
  bytes: Uint8Array,
): Promise<string[][]> {
  if (format === "xlsx") return readXlsxRows(bytes);
  const text = new TextDecoder().decode(bytes);
  return parseDelimited(text, format === "tsv" ? "\t" : ",");
}

/* -------------------------------------------------------------------------- */
/* Header detection                                                           */
/* -------------------------------------------------------------------------- */

function normaliseHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const COLUMNS: Record<keyof ColumnMap, string[]> = {
  date: [
    "date", "txndate", "transactiondate", "valuedate", "valuedt", "postingdate",
    "trandate", "bookingdate", "dateoftransaction", "valuedatepostingdate",
  ],
  description: [
    "narration", "description", "particulars", "details", "remarks",
    "transactionremarks", "transactiondetails", "narrative", "transactiondescription",
    "transactionnarration", "transactionparticulars",
  ],
  debit: [
    "debit", "debitamount", "debitamt", "withdrawal", "withdrawalamt", "withdrawals",
    "dr", "paidout", "moneyout", "amountdebited",
  ],
  credit: [
    "credit", "creditamount", "creditamt", "deposit", "depositamt", "deposits",
    "cr", "paidin", "moneyin", "amountcredited",
  ],
  amount: ["amount", "transactionamount", "amt", "amountinr", "amountrs", "amountinrupees"],
  type: ["type", "drcr", "crdr", "transactiontype", "debitcredit", "debitcreditindicator"],
  reference: [
    "refno", "reference", "referenceno", "refnumber", "chequeno", "chqno", "utr", "rrn",
    "transactionid", "txnid", "upirefno", "upireference", "instrumentno", "chequerefno",
  ],
  balance: ["balance", "closingbalance", "availablebalance", "runningbalance", "balanceamount"],
  vpa: ["upiid", "vpa", "payervpa", "payeevpa", "upiidvpa", "upihandle"],
};

/**
 * Maps a header row onto the columns this importer understands.
 *
 * Requires a date and at least one amount column; anything else is optional.
 * Returns null rather than guessing when the row is not a statement header.
 */
export function mapColumns(header: string[]): ColumnMap | null {
  const normalised = header.map(normaliseHeader);
  const used = new Set<number>();
  const map: ColumnMap = {
    date: -1,
    description: null,
    debit: null,
    credit: null,
    amount: null,
    type: null,
    reference: null,
    balance: null,
    vpa: null,
  };

  const assign = (key: keyof ColumnMap, allowExactOnly = false) => {
    const wanted = COLUMNS[key];
    for (let index = 0; index < normalised.length; index += 1) {
      if (used.has(index) || !normalised[index]) continue;
      if (wanted.includes(normalised[index])) {
        (map[key] as number | null) = index;
        used.add(index);
        return;
      }
    }
    if (allowExactOnly) return;
    // Fall back to a contained key ("Debit Amount (INR)" → debitamountinr).
    for (let index = 0; index < normalised.length; index += 1) {
      if (used.has(index) || !normalised[index]) continue;
      if (wanted.some((candidate) => candidate.length > 4 && normalised[index].includes(candidate))) {
        (map[key] as number | null) = index;
        used.add(index);
        return;
      }
    }
  };

  assign("date");
  assign("debit");
  assign("credit");
  assign("amount");
  assign("description");
  assign("type");
  assign("reference");
  assign("balance");
  assign("vpa");

  if (map.date < 0) return null;
  if (map.debit === null && map.credit === null && map.amount === null) return null;
  return map;
}

export function findHeaderRow(rows: string[][]): number {
  const limit = Math.min(rows.length, 20);
  for (let index = 0; index < limit; index += 1) {
    if (mapColumns(rows[index])) return index;
  }
  return -1;
}

/* -------------------------------------------------------------------------- */
/* Values                                                                     */
/* -------------------------------------------------------------------------- */

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function isoFromParts(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function fullYear(value: number): number {
  if (value >= 100) return value;
  return value >= 70 ? 1900 + value : 2000 + value;
}

/** Excel stores dates as days since 1899-12-30. */
function fromExcelSerial(serial: number): string | null {
  const millis = Date.UTC(1899, 11, 30) + Math.round(serial) * 86_400_000;
  const date = new Date(millis);
  return isoFromParts(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/**
 * Parses the date formats Indian banks export, without a date library.
 *
 * DD/MM is assumed for an ambiguous slash date, which is the convention here;
 * if the first part is greater than 12 the reading is unambiguous anyway.
 */
export function parseStatementDate(raw: string): string | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  const datePart = value.split(/[T\s]/)[0].replace(/,/g, "");

  if (/^\d{5}$/.test(datePart)) {
    const serial = Number(datePart);
    if (serial > 20000 && serial < 80000) return fromExcelSerial(serial);
  }
  if (/^\d{8}$/.test(datePart)) {
    return isoFromParts(Number(datePart.slice(0, 4)), Number(datePart.slice(4, 6)), Number(datePart.slice(6, 8)));
  }

  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(datePart);
  if (match) return isoFromParts(Number(match[1]), Number(match[2]), Number(match[3]));

  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(datePart);
  if (match) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    const year = fullYear(Number(match[3]));
    // A part above 12 identifies itself; otherwise day-first.
    if (first > 12 && second <= 12) return isoFromParts(year, second, first);
    if (second > 12 && first <= 12) return isoFromParts(year, first, second);
    return isoFromParts(year, second, first);
  }

  match = /^(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s](\d{2,4})$/.exec(datePart);
  if (match) {
    const month = MONTHS[match[2].toLowerCase()];
    if (month) return isoFromParts(fullYear(Number(match[3])), month, Number(match[1]));
  }

  match = /^([A-Za-z]{3,9})[-\s](\d{1,2}),?[-\s](\d{4})$/.exec(datePart);
  if (match) {
    const month = MONTHS[match[1].toLowerCase()];
    if (month) return isoFromParts(Number(match[3]), month, Number(match[2]));
  }

  return null;
}

/**
 * Parses a statement amount into signed paise.
 *
 * Negative means money left the account. Accepts ₹, Rs., commas, parentheses
 * and a Dr/Cr suffix. Returns null for an empty or non-numeric cell (which is
 * how a blank debit/credit column reads).
 */
export function parseStatementAmount(raw: string): number | null {
  let value = String(raw ?? "").trim();
  if (!value) return null;

  const negativeByWord = /\bdr\.?$/i.test(value);
  const positiveByWord = /\bcr\.?$/i.test(value);
  value = value.replace(/\b(dr|cr)\.?$/i, "").trim();

  let negative = negativeByWord;
  if (/^\(.*\)$/.test(value)) {
    negative = true;
    value = value.slice(1, -1);
  }
  value = value
    .replace(/[₹$]/g, "")
    .replace(/\b(inr|rs\.?|rupees)\b/gi, "")
    .replace(/[\s,]/g, "");
  if (value.startsWith("-")) {
    negative = true;
    value = value.slice(1);
  } else if (value.startsWith("+")) {
    value = value.slice(1);
  }
  if (!/^\d+(\.\d+)?$/.test(value)) return null;
  if (positiveByWord) negative = false;

  const [whole, fraction = ""] = value.split(".");
  const minor = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  if (!Number.isSafeInteger(minor)) return null;
  return negative ? -minor : minor;
}

function resolveAmount(
  row: string[],
  map: ColumnMap,
): { amountMinor: number; direction: "credit" | "debit" } | null {
  const debit = map.debit === null ? null : parseStatementAmount(row[map.debit] ?? "");
  const credit = map.credit === null ? null : parseStatementAmount(row[map.credit] ?? "");

  if (debit !== null && Math.abs(debit) > 0) {
    return { amountMinor: Math.abs(debit), direction: "debit" };
  }
  if (credit !== null && Math.abs(credit) > 0) {
    return { amountMinor: Math.abs(credit), direction: "credit" };
  }
  // A mapped debit/credit pair with both empty is a blank row, not an amount.
  if (map.debit !== null && map.credit !== null) return null;

  if (map.amount === null) return null;
  const amount = parseStatementAmount(row[map.amount] ?? "");
  if (amount === null || amount === 0) return null;

  const typeCell = map.type === null ? "" : String(row[map.type] ?? "").toLowerCase();
  if (/\bcr\b|credit|^c$/.test(typeCell)) {
    return { amountMinor: Math.abs(amount), direction: "credit" };
  }
  if (/\bdr\b|debit|^d$/.test(typeCell)) {
    return { amountMinor: Math.abs(amount), direction: "debit" };
  }
  return { amountMinor: Math.abs(amount), direction: amount < 0 ? "debit" : "credit" };
}

/* -------------------------------------------------------------------------- */
/* UPI extraction                                                             */
/* -------------------------------------------------------------------------- */

const VPA_IN_TEXT = /\b([a-z0-9][a-z0-9._-]{1,60}@[a-z][a-z0-9]{1,30})\b/i;

export function extractVpa(text: string): string | null {
  const match = VPA_IN_TEXT.exec(String(text ?? ""));
  if (!match) return null;
  const checked = normaliseVpa(match[1]);
  return checked.ok ? checked.vpa : null;
}

/** UPI's 12-digit RRN/UTR. Prefers a labelled value over a bare number. */
export function extractUpiReference(text: string): string | null {
  const value = String(text ?? "");
  const labelled =
    /(?:utr|rrn|upi\s*ref(?:erence)?|ref(?:erence)?\s*no|txn\s*id)[^\d]{0,6}(\d{12})/i.exec(value);
  if (labelled) return labelled[1];
  const bare = /\b(\d{12})\b/.exec(value);
  return bare ? bare[1] : null;
}

function titleish(value: string): string {
  return value
    .toLowerCase()
    .split(/\s+/)
    .map((word) => (word.length > 2 ? word[0].toUpperCase() + word.slice(1) : word.toUpperCase()))
    .join(" ");
}

/**
 * Pulls a possible counterparty name out of a bank narration. It is only a
 * suggestion: the person confirming the line decides who it belongs to.
 */
export function extractCounterparty(narration: string, vpa: string | null): string | null {
  const segments = String(narration ?? "")
    .split(/[/|]+/)
    .map((segment) => segment.trim())
    .filter(Boolean);

  for (const segment of segments) {
    if (segment.length < 3 || segment.length > 60) continue;
    if (/^(upi|neft|imps|rtgs|dr|cr|p2a|p2m|pos|atm|ach|nach|ref|utr|rrn)$/i.test(segment)) continue;
    if (/^\d+$/.test(segment)) continue;
    if (segment.includes("@")) continue;
    if (vpa && segment.toLowerCase() === vpa) continue;
    if (!/[a-z]/i.test(segment)) continue;
    return titleish(segment.replace(/\s{2,}/g, " "));
  }
  return null;
}

export function detectMethod(text: string): NormalisedStatementLine["method"] {
  const value = String(text ?? "");
  if (/\b(chq|cheque)\b/i.test(value)) return "cheque";
  if (/@[a-z][a-z0-9]{1,30}\b/i.test(value) || /\bupi\b/i.test(value)) return "upi";
  if (/\b(neft|imps|rtgs)\b/i.test(value)) return "bank_transfer";
  if (/\b(pos|card|visa|mastercard|rupay)\b/i.test(value)) return "card";
  return "other";
}

/* -------------------------------------------------------------------------- */
/* Row normalisation and duplicate fingerprints                               */
/* -------------------------------------------------------------------------- */

export type RowResult =
  | { ok: true; line: NormalisedStatementLine }
  | { ok: false; reason: "date" | "amount" | "zero" };

export function normaliseStatementRow(row: string[], map: ColumnMap): RowResult {
  const valueDate = parseStatementDate(row[map.date] ?? "");
  if (!valueDate) return { ok: false, reason: "date" };

  const money = resolveAmount(row, map);
  if (!money) return { ok: false, reason: "amount" };
  if (money.amountMinor <= 0) return { ok: false, reason: "zero" };

  const description = map.description === null ? "" : String(row[map.description] ?? "");
  const referenceCell = map.reference === null ? "" : String(row[map.reference] ?? "");
  const vpaCell = map.vpa === null ? "" : String(row[map.vpa] ?? "");
  const text = `${description} ${referenceCell}`;

  const declaredVpa = vpaCell ? normaliseVpa(vpaCell) : null;
  const counterpartyVpa = declaredVpa?.ok ? declaredVpa.vpa : extractVpa(text);
  const upiReference = extractUpiReference(text);
  const bankReference = referenceCell.trim() || upiReference;
  const balance = map.balance === null ? null : parseStatementAmount(row[map.balance] ?? "");
  const narration = description.replace(/\s+/g, " ").trim();

  return {
    ok: true,
    line: {
      valueDate,
      narration: (narration || bankReference || "Bank statement line").slice(0, 400),
      amountMinor: money.amountMinor,
      direction: money.direction,
      method: detectMethod(text),
      counterpartyName: extractCounterparty(description, counterpartyVpa),
      counterpartyVpa,
      upiReference,
      bankReference: bankReference ? bankReference.slice(0, 80) : null,
      balanceMinor: balance === null ? null : Math.abs(balance),
    },
  };
}

/**
 * A stable identity for a statement line.
 *
 * `occurrence` distinguishes genuinely repeated rows inside one file (two
 * identical ₹500 credits on the same day), while keeping the same file's rows
 * identical across re-imports, which is what makes duplicate detection work.
 */
export function lineFingerprint(
  line: NormalisedStatementLine,
  occurrence: number,
): string {
  return [
    line.valueDate,
    line.direction,
    String(line.amountMinor),
    line.counterpartyVpa ?? "",
    line.upiReference ?? "",
    line.bankReference ?? "",
    line.narration.toLowerCase().replace(/\s+/g, " ").trim(),
    String(occurrence),
  ].join("|");
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const source = typeof data === "string" ? new TextEncoder().encode(data) : data;
  // Copy into a fresh buffer: digest() wants an ArrayBuffer-backed view, and a
  // subarray of an uploaded file is not one.
  const bytes = new Uint8Array(source.length);
  bytes.set(source);
  const digest = await crypto.subtle.digest("SHA-256", bytes.buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
