/**
 * Phase 2: PDF statement rows become validated, reconciled, reviewable rows.
 *
 * This module sits between the layout reader (`pdf-layout.ts`) and any future
 * importer. It does not post, does not write, and imports no ledger module. Its
 * job is to say, for every row, what the file proves and what it does not:
 *
 *   - every field carries its own confidence and its reasons;
 *   - an amount is only called debit or credit when the file says so, or when
 *     the running balance proves it;
 *   - a missing amount, balance, date or reference is reported, never filled;
 *   - the printed running balance is checked, and the opening balance plus
 *     credits minus debits is checked against the closing balance;
 *   - repeated and look-alike rows are flagged, never merged;
 *   - nothing is discarded: a row that cannot post stays in the list with its
 *     original cells so a person can review it;
 *   - entry to the ledger needs an explicit confirmation and a clean row.
 *
 * All arithmetic is integer paise. No amount passes through a float.
 */
import "server-only";

import type { PdfPageRuns } from "./document";
import {
  assignRowDetailed,
  readLayout,
  type ColumnBound,
  type LayoutRow,
} from "./pdf-layout";
import {
  detectMethod,
  extractCounterparty,
  extractUpiReference,
  extractVpa,
  lineFingerprint,
  parseStatementAmount,
  parseStatementDate,
  type NormalisedStatementLine,
} from "../upi/statements";

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

export type FieldConfidence = "high" | "medium" | "low" | "none";

/** `confirmable` can post after confirmation; the other two cannot. */
export type RowDisposition = "confirmable" | "needs_review" | "blocked";

export interface FieldReading<T> {
  /** The cell text exactly as it was read, for the reviewer. */
  raw: string | null;
  value: T | null;
  confidence: FieldConfidence;
  /** Why the value is trusted, or why it is not. */
  reasons: string[];
}

export type RowIssueCode =
  | "date_missing"
  | "date_invalid"
  | "amount_missing"
  | "amount_invalid"
  | "amount_zero"
  | "direction_unknown"
  | "direction_conflict"
  | "direction_from_balance"
  | "balance_missing"
  | "balance_invalid"
  | "balance_mismatch"
  | "reference_missing"
  | "narration_missing"
  | "ambiguous_column"
  | "duplicate_row"
  | "similar_row"
  | "unplaced_cells";

export interface RowIssue {
  code: RowIssueCode;
  /** `blocking` stops posting; `review` needs a person; `info` is a note. */
  severity: "blocking" | "review" | "info";
  message: string;
}

export interface RawRow {
  page: number;
  y: number;
  text: string;
  cells: { text: string; x: number; right: number }[];
}

export interface StatementRow {
  /** 1-based position among the transaction-like rows of the statement. */
  line: number;
  /** The extracted cells, untouched, so a review can show the source. */
  raw: RawRow;
  date: FieldReading<string>;
  narration: FieldReading<string>;
  reference: FieldReading<string>;
  /** Paise, always positive when present. */
  amount: FieldReading<number>;
  direction: FieldReading<"debit" | "credit">;
  /** Paise, signed: `Dr` on a printed balance makes it negative. */
  balance: FieldReading<number>;
  confidence: FieldConfidence;
  issues: RowIssue[];
  disposition: RowDisposition;
  balanceCheck: "matched" | "mismatch" | "unavailable";
  /** The existing `lineFingerprint`, or null when the row has no usable date. */
  fingerprint: string | null;
  occurrence: number;
  /** The earlier line this row repeats, if any. */
  duplicateOf: number | null;
}

export interface StatementTotals {
  creditsMinor: number;
  debitsMinor: number;
  netMinor: number;
}

export type BalanceSource = "statement" | "derived" | "none";

export interface Reconciliation {
  status: "reconciled" | "mismatch" | "unavailable";
  openingMinor: number | null;
  closingMinor: number | null;
  expectedClosingMinor: number | null;
  differenceMinor: number | null;
  openingSource: BalanceSource;
  closingSource: BalanceSource;
  rowsWithBalance: number;
  rowsChecked: number;
  rowsMatched: number;
  rowsMismatched: number;
  reasons: string[];
}

export interface StatementBatch {
  rows: StatementRow[];
  totals: StatementTotals;
  reconciliation: Reconciliation;
  counts: {
    rows: number;
    confirmable: number;
    needsReview: number;
    blocked: number;
    duplicates: number;
    ambiguous: number;
    highConfidence: number;
    skipped: number;
  };
  layoutNotes: string[];
  /** True when the PDF reader reported an unsupported feature or a partial read. */
  partial: boolean;
  /** A posting gate that is closed by design in Phase 2. */
  posting: { allowed: false; reason: string };
}

export interface StatementOptions {
  pageWidth?: number;
  /** From `pdfToRuns().partial`. */
  partial?: boolean;
  extraNotes?: string[];
}

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

function reading<T>(
  raw: string | null,
  value: T | null,
  confidence: FieldConfidence,
  reasons: string[] = [],
): FieldReading<T> {
  return { raw, value, confidence, reasons };
}

function issue(code: RowIssueCode, severity: RowIssue["severity"], message: string): RowIssue {
  return { code, severity, message };
}

/** Indian grouping: the last three digits, then pairs. */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${rest},${last}`;
}

/** Paise to `₹1,23,456.78`, for messages only. Never used for arithmetic. */
export function formatMinor(minor: number): string {
  const sign = minor < 0 ? "−" : "";
  const abs = Math.abs(Math.round(minor));
  const rupees = groupIndian(String(Math.floor(abs / 100)));
  return `${sign}₹${rupees}.${String(abs % 100).padStart(2, "0")}`;
}

function clean(value: string | undefined | null): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

/** A positive amount in paise from a debit or credit cell, or null. */
function magnitude(text: string | undefined): number | null {
  const parsed = parseStatementAmount(text ?? "");
  if (parsed === null) return null;
  return Math.abs(parsed);
}

/** `Dr`, `CR`, `Debit`, `D` and friends. Nothing else is read as a direction. */
export function directionFromType(text: string | undefined): "debit" | "credit" | null {
  const value = clean(text).toLowerCase();
  if (!value) return null;
  if (/^(?:cr|credit|c)$/.test(value)) return "credit";
  if (/^(?:dr|debit|d|withdrawal|withdrawals)$/.test(value)) return "debit";
  return null;
}

function moneyInText(text: string): number | null {
  const tokens = clean(text).split(" ");
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index].replace(/^[^0-9(.-]+|[^0-9)]+$/g, "");
    if (!/^\(?-?(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?\)?$/.test(token)) continue;
    if (/^\d{6,}$/.test(token.replace(/,/g, ""))) continue;
    const parsed = parseStatementAmount(token);
    if (parsed !== null) return Math.abs(parsed);
  }
  return null;
}

const OPENING_LINE = /^(?:opening\s+balance|balance\s+b\/?f|brought\s+forward|b\/f\b)/i;
const CLOSING_LINE = /^(?:closing\s+balance|balance\s+c\/?f|carried\s+forward|c\/f\b)/i;

/** Opening and closing balances printed as their own summary lines. */
function summaryBalances(rows: LayoutRow[]): {
  opening: number | null;
  closing: number | null;
} {
  let opening: number | null = null;
  let closing: number | null = null;
  for (const row of rows) {
    if (!row.summary) continue;
    const text = clean(row.cells.map((cell) => cell.text).join(" "));
    if (opening === null && OPENING_LINE.test(text)) opening = moneyInText(text);
    if (closing === null && CLOSING_LINE.test(text)) closing = moneyInText(text);
  }
  return { opening, closing };
}

/* -------------------------------------------------------------------------- */
/* Row extraction and field validation                                        */
/* -------------------------------------------------------------------------- */

interface Draft {
  raw: RawRow;
  date: FieldReading<string>;
  narration: FieldReading<string>;
  reference: FieldReading<string>;
  amount: FieldReading<number>;
  direction: FieldReading<"debit" | "credit">;
  balance: FieldReading<number>;
  issues: RowIssue[];
  /** Set when the direction still needs the running balance to decide it. */
  pendingDirection: boolean;
  balanceState: "matched" | "mismatch" | "unchecked";
}

function rawFrom(row: LayoutRow): RawRow {
  return {
    page: row.page,
    y: Math.round(row.y * 100) / 100,
    text: clean(row.cells.map((cell) => cell.text).join(" ")),
    cells: row.cells.map((cell) => ({
      text: cell.text,
      x: Math.round(cell.x * 100) / 100,
      right: Math.round(cell.right * 100) / 100,
    })),
  };
}

function draftFrom(
  row: LayoutRow,
  fields: Record<string, string>,
  notes: string[],
  hasBalanceColumn: boolean,
): Draft {
  const issues: RowIssue[] = [];

  // Date ---------------------------------------------------------------------
  const dateText = clean(fields.date);
  const iso = dateText ? parseStatementDate(dateText) : null;
  const date = reading<string>(
    dateText || null,
    iso,
    iso ? "high" : "none",
    iso ? [`read as ${iso}`] : [],
  );
  if (!dateText) {
    issues.push(issue("date_missing", "blocking", "the row has no date"));
  } else if (!iso) {
    issues.push(issue("date_invalid", "blocking", `"${dateText}" is not a date`));
    date.reasons.push("not a recognised date format");
  }

  // Narration and reference --------------------------------------------------
  const narrationText = clean(fields.narration);
  const referenceText = clean(fields.reference);
  const narration = reading<string>(
    narrationText || null,
    narrationText || null,
    narrationText ? "high" : "none",
    narrationText ? [] : ["no narration column or empty cell"],
  );
  const reference = reading<string>(
    referenceText || null,
    referenceText || null,
    referenceText ? "high" : "none",
    referenceText ? [] : ["no reference in this row"],
  );
  if (!narrationText) {
    issues.push(issue("narration_missing", "review", "the row has no narration"));
  }
  if (!referenceText) {
    issues.push(issue("reference_missing", "info", "the row has no reference"));
  }

  // Money --------------------------------------------------------------------
  const debitCell = clean(fields.debit);
  const creditCell = clean(fields.credit);
  const amountCell = clean(fields.amount);
  const typeCell = clean(fields.type);

  const debit = debitCell ? magnitude(debitCell) : null;
  const credit = creditCell ? magnitude(creditCell) : null;
  const signed = amountCell ? parseStatementAmount(amountCell) : null;
  const typeDirection = directionFromType(typeCell);

  let amountMinor: number | null = null;
  let direction: "debit" | "credit" | null = null;
  let amountConfidence: FieldConfidence = "none";
  let directionConfidence: FieldConfidence = "none";
  const amountReasons: string[] = [];
  const directionReasons: string[] = [];
  let pendingDirection = false;

  if (debit !== null && debit > 0 && credit !== null && credit > 0) {
    // Two sides at once is not a direction to choose; it is a contradiction.
    issues.push(
      issue(
        "direction_conflict",
        "blocking",
        `both debit ${formatMinor(debit)} and credit ${formatMinor(credit)} are filled`,
      ),
    );
    amountMinor = debit;
    amountConfidence = "low";
    amountReasons.push("two money cells in one row");
  } else if (debit !== null && debit > 0) {
    amountMinor = debit;
    direction = "debit";
    amountConfidence = "high";
    directionConfidence = "high";
    amountReasons.push("debit column");
    directionReasons.push("the debit column says debit");
    if (typeDirection === "credit") {
      issues.push(
        issue("direction_conflict", "blocking", "the type cell says credit, the debit column says debit"),
      );
      direction = null;
      directionConfidence = "none";
    }
  } else if (credit !== null && credit > 0) {
    amountMinor = credit;
    direction = "credit";
    amountConfidence = "high";
    directionConfidence = "high";
    amountReasons.push("credit column");
    directionReasons.push("the credit column says credit");
    if (typeDirection === "debit") {
      issues.push(
        issue("direction_conflict", "blocking", "the type cell says debit, the credit column says credit"),
      );
      direction = null;
      directionConfidence = "none";
    }
  } else if (signed !== null && signed !== 0) {
    amountMinor = Math.abs(signed);
    amountConfidence = "high";
    amountReasons.push("amount column");
    if (typeDirection) {
      direction = typeDirection;
      directionConfidence = "high";
      directionReasons.push(`the type cell says ${typeDirection}`);
      if (signed < 0 && typeDirection === "credit") {
        issues.push(
          issue("direction_conflict", "blocking", "a negative amount is marked credit"),
        );
        direction = null;
        directionConfidence = "none";
      }
    } else if (signed < 0) {
      direction = "debit";
      directionConfidence = "medium";
      directionReasons.push("the amount carries a minus sign");
    } else {
      // A bare positive amount does not say which side it is. The running
      // balance may prove it later; until then the row cannot post.
      pendingDirection = true;
      directionReasons.push("a positive amount with no type cell");
    }
  } else if (signed === 0 || debit === 0 || credit === 0) {
    issues.push(issue("amount_zero", "blocking", "the row's amount is zero"));
  }

  if (amountMinor === null) {
    issues.push(issue("amount_missing", "blocking", "the row has no amount"));
  } else if (amountConfidence === "none") {
    amountConfidence = "low";
  }

  if (direction === null && !pendingDirection && amountMinor !== null) {
    issues.push(issue("direction_unknown", "blocking", "the file does not say debit or credit"));
  }

  // A cell that fits two columns, or none, is reported by the layout reader.
  for (const note of notes) {
    issues.push(issue("ambiguous_column", "review", note));
  }

  // Balance ------------------------------------------------------------------
  const balanceText = clean(fields.balance);
  const balanceValue = balanceText ? parseStatementAmount(balanceText) : null;
  const balance = reading<number>(
    balanceText || null,
    balanceValue,
    balanceValue !== null ? "high" : "none",
    balanceValue !== null ? ["printed balance"] : [],
  );
  if (balanceText && balanceValue === null) {
    issues.push(issue("balance_invalid", "review", `"${balanceText}" is not an amount`));
    balance.reasons.push("not a recognised amount");
  } else if (!balanceText && hasBalanceColumn) {
    issues.push(issue("balance_missing", "info", "the balance cell is empty"));
    balance.reasons.push("empty balance cell");
  }

  return {
    raw: rawFrom(row),
    date,
    narration,
    reference,
    amount: reading<number>(
      amountCell || debitCell || creditCell || null,
      amountMinor,
      amountConfidence,
      amountReasons,
    ),
    direction: reading<"debit" | "credit">(
      typeCell || debitCell || creditCell || amountCell || null,
      direction,
      directionConfidence,
      directionReasons,
    ),
    balance,
    issues,
    pendingDirection,
    balanceState: "unchecked",
  };
}

/* -------------------------------------------------------------------------- */
/* Direction from the running balance, and the balance chain                  */
/* -------------------------------------------------------------------------- */

function signedMinor(amount: number, direction: "debit" | "credit"): number {
  return direction === "credit" ? amount : -amount;
}

/**
 * Walks the rows in printed order, proves a pending direction from the balance
 * when the balance moved by exactly the amount, and checks every row whose
 * balance and direction are known.
 *
 * It follows the printed balances, so one wrong balance marks that row and
 * leaves the rest of the chain readable. It never repairs or re-bases a balance.
 */
function checkChain(drafts: Draft[], opening: number | null): void {
  let previous = opening;

  for (const draft of drafts) {
    const amount = draft.amount.value;
    const printed = draft.balance.value;

    if (draft.pendingDirection) {
      if (
        previous !== null &&
        printed !== null &&
        amount !== null &&
        amount > 0 &&
        Math.abs(printed - previous) === amount
      ) {
        const direction: "debit" | "credit" = printed > previous ? "credit" : "debit";
        draft.direction = reading<"debit" | "credit">(
          draft.direction.raw,
          direction,
          "medium",
          [`the running balance ${printed > previous ? "rose" : "fell"} by exactly the amount`],
        );
        draft.issues.push(
          issue(
            "direction_from_balance",
            "info",
            `${direction} was proved from the running balance`,
          ),
        );
        draft.pendingDirection = false;
      } else if (amount !== null) {
        draft.issues.push(
          issue(
            "direction_unknown",
            "blocking",
            previous === null
              ? "no earlier balance to prove the direction"
              : "the balance does not move by exactly the amount",
          ),
        );
      }
    }

    const direction = draft.direction.value;
    if (printed !== null && amount !== null && direction !== null) {
      if (previous === null) {
        draft.issues.push(
          issue("balance_missing", "info", "no earlier balance, so this row's balance is not checked"),
        );
      } else {
        const expected = previous + signedMinor(amount, direction);
        if (expected === printed) {
          draft.balanceState = "matched";
        } else {
          draft.balanceState = "mismatch";
          draft.issues.push(
            issue(
              "balance_mismatch",
              "blocking",
              `the balance should be ${formatMinor(expected)} but the file prints ${formatMinor(printed)}`,
            ),
          );
        }
      }
    }

    // A missing balance breaks the chain: the next row cannot be proved against
    // a number that is not there. The chain resumes at the next printed balance.
    previous = printed;
  }
}

/* -------------------------------------------------------------------------- */
/* Quality, duplicates, disposition                                           */
/* -------------------------------------------------------------------------- */

function hasSeverity(row: { issues: RowIssue[] }, severity: RowIssue["severity"]): boolean {
  return row.issues.some((entry) => entry.severity === severity);
}

function dispositionOf(row: { issues: RowIssue[] }): RowDisposition {
  if (hasSeverity(row, "blocking")) return "blocked";
  if (hasSeverity(row, "review")) return "needs_review";
  return "confirmable";
}

function rowConfidence(row: {
  date: FieldReading<string>;
  amount: FieldReading<number>;
  direction: FieldReading<"debit" | "credit">;
  balance: FieldReading<number>;
  issues: RowIssue[];
  disposition: RowDisposition;
  balanceCheck: "matched" | "mismatch" | "unavailable";
}): FieldConfidence {
  if (row.disposition === "blocked") return "none";
  const critical =
    row.date.confidence === "high" &&
    row.amount.confidence === "high" &&
    row.direction.confidence === "high" &&
    row.balanceCheck !== "mismatch";
  if (!critical) return "low";
  if (row.disposition !== "confirmable") return "low";
  return "high";
}

function statementLineFor(row: StatementRow): NormalisedStatementLine | null {
  if (!row.date.value || !row.amount.value || !row.direction.value) return null;
  const text = `${row.narration.value ?? ""} ${row.reference.value ?? ""}`;
  const vpa = extractVpa(text);
  const upiReference = extractUpiReference(text);
  return {
    valueDate: row.date.value,
    narration: (row.narration.value ?? row.reference.value ?? "Bank statement line").slice(0, 400),
    amountMinor: row.amount.value,
    direction: row.direction.value,
    method: detectMethod(text),
    counterpartyName: extractCounterparty(row.narration.value ?? "", vpa),
    counterpartyVpa: vpa,
    upiReference,
    bankReference: (row.reference.value ?? upiReference)?.slice(0, 80) ?? null,
    balanceMinor: row.balance.value === null ? null : Math.abs(row.balance.value),
  };
}

/** The existing identity, without the occurrence number. */
function identityOf(line: NormalisedStatementLine): string {
  return [
    line.valueDate,
    line.direction,
    String(line.amountMinor),
    line.counterpartyVpa ?? "",
    line.upiReference ?? "",
    line.bankReference ?? "",
    line.narration.toLowerCase().replace(/\s+/g, " ").trim(),
  ].join("|");
}

function markDuplicates(rows: StatementRow[]): void {
  const seen = new Map<string, number>();
  const occurrences = new Map<string, number>();
  const sameDayAmount = new Map<string, number>();

  for (const row of rows) {
    const line = statementLineFor(row);
    if (!line) continue;
    const identity = identityOf(line);
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    row.fingerprint = lineFingerprint(line, occurrence);
    row.occurrence = occurrence;

    const earlier = seen.get(identity);
    if (earlier !== undefined) {
      row.duplicateOf = earlier;
      row.issues.push(
        issue(
          "duplicate_row",
          "review",
          `row ${earlier} has the same date, amount, direction, reference and narration`,
        ),
      );
    } else {
      seen.set(identity, row.line);
    }

    const lookalike = `${line.valueDate}|${line.direction}|${line.amountMinor}`;
    const other = sameDayAmount.get(lookalike);
    if (other !== undefined && row.duplicateOf === null) {
      row.issues.push(
        issue(
          "similar_row",
          "info",
          `row ${other} has the same date, amount and direction; the rows were not merged`,
        ),
      );
    }
    if (other === undefined) sameDayAmount.set(lookalike, row.line);
  }
}

/* -------------------------------------------------------------------------- */
/* Batch                                                                      */
/* -------------------------------------------------------------------------- */

function transactionLike(row: LayoutRow, fields: Record<string, string>): boolean {
  if (row.summary) return false;
  if (row.cells.length === 0) return false;
  // A date or a money value is what makes a line a transaction. A title, an
  // address or a repeated header has neither and is skipped, with a count.
  if (fields.date && parseStatementDate(fields.date)) return true;
  const moneyCells = [fields.debit, fields.credit, fields.amount, fields.balance];
  return moneyCells.some((cell) => cell && parseStatementAmount(cell) !== null);
}

/** Rows and column bands, without the interpretation. Exposed for the harness. */
export function readStatementLayout(pages: PdfPageRuns[], options: StatementOptions = {}) {
  return readLayout(pages, { pageWidth: options.pageWidth });
}

/**
 * Reads a statement PDF's positioned pages into validated rows.
 *
 * The result is evidence, not a posting: `posting.allowed` is false, and a row
 * can reach the ledger only through `canEnterLedger` with an explicit
 * confirmation.
 */
export function readStatementBatch(
  pages: PdfPageRuns[],
  options: StatementOptions = {},
): StatementBatch {
  const layout = readStatementLayout(pages, options);
  const { rows: layoutRows, columns, notes } = layout;
  const hasBalanceColumn = columns.some((column) => column.key === "balance");
  const printed = summaryBalances(layoutRows);

  const drafts: Draft[] = [];
  let skipped = 0;

  for (const row of layoutRows) {
    const assigned = assignRowDetailed(row, columns);
    if (!transactionLike(row, assigned.fields)) {
      if (row.cells.length > 0 && !row.summary) skipped += 1;
      continue;
    }
    drafts.push(draftFrom(row, assigned.fields, assigned.notes, hasBalanceColumn));
  }

  const layoutNotes = [...notes, ...(options.extraNotes ?? [])];
  if (columns.length === 0) layoutNotes.push("no columns were found");

  // Opening balance: printed, else derived from the first row with a proven
  // amount and direction. A derived opening is marked as such, never presented
  // as something the file said.
  let opening: { value: number | null; source: BalanceSource } = {
    value: printed.opening,
    source: printed.opening !== null ? "statement" : "none",
  };
  if (opening.value === null) {
    for (const draft of drafts) {
      if (
        draft.balance.value !== null &&
        draft.amount.value !== null &&
        draft.direction.value !== null
      ) {
        opening = {
          value: draft.balance.value - signedMinor(draft.amount.value, draft.direction.value),
          source: "derived",
        };
        break;
      }
    }
  }

  checkChain(drafts, opening.value);

  const rows: StatementRow[] = drafts.map((draft, index) => {
    const row: StatementRow = {
      line: index + 1,
      raw: draft.raw,
      date: draft.date,
      narration: draft.narration,
      reference: draft.reference,
      amount: draft.amount,
      direction: draft.direction,
      balance: draft.balance,
      confidence: "low",
      issues: draft.issues,
      disposition: dispositionOf(draft),
      balanceCheck: draft.balanceState === "mismatch" ? "mismatch" : draft.balanceState === "matched" ? "matched" : "unavailable",
      fingerprint: null,
      occurrence: 0,
      duplicateOf: null,
    };
    row.confidence = rowConfidence(row);
    return row;
  });

  markDuplicates(rows);
  // Duplicates and look-alikes are decided after the first pass, so the
  // disposition and row confidence are settled once more.
  for (const row of rows) {
    row.disposition = dispositionOf(row);
    row.confidence = rowConfidence(row);
  }

  const totals = rows.reduce<StatementTotals>(
    (sum, row) => {
      if (row.amount.value === null || row.direction.value === null) return sum;
      if (row.direction.value === "credit") sum.creditsMinor += row.amount.value;
      else sum.debitsMinor += row.amount.value;
      sum.netMinor = sum.creditsMinor - sum.debitsMinor;
      return sum;
    },
    { creditsMinor: 0, debitsMinor: 0, netMinor: 0 },
  );

  // Closing balance: printed, else the last balance the file shows.
  let closing: { value: number | null; source: BalanceSource } = {
    value: printed.closing,
    source: printed.closing !== null ? "statement" : "none",
  };
  if (closing.value === null) {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const value = rows[index].balance.value;
      if (value !== null) {
        closing = { value, source: "derived" };
        break;
      }
    }
  }

  const reconciliation = reconcile(rows, { opening, closing }, totals, skipped);

  const counts = {
    rows: rows.length,
    confirmable: rows.filter((row) => row.disposition === "confirmable").length,
    needsReview: rows.filter((row) => row.disposition === "needs_review").length,
    blocked: rows.filter((row) => row.disposition === "blocked").length,
    duplicates: rows.filter((row) => row.duplicateOf !== null).length,
    ambiguous: rows.filter((row) => row.issues.some((entry) => entry.code === "similar_row")).length,
    highConfidence: rows.filter((row) => row.confidence === "high").length,
    skipped,
  };

  return {
    rows,
    totals,
    reconciliation,
    counts,
    layoutNotes,
    partial: Boolean(options.partial),
    posting: {
      allowed: false,
      reason:
        "Phase 2 stops at validated rows. Nothing is posted, and a row needs an explicit confirmation.",
    },
  };
}

function reconcile(
  rows: StatementRow[],
  balances: {
    opening: { value: number | null; source: BalanceSource };
    closing: { value: number | null; source: BalanceSource };
  },
  totals: StatementTotals,
  skipped: number,
): Reconciliation {
  const reasons: string[] = [];
  const withBalance = rows.filter((row) => row.balance.value !== null).length;
  const checked = rows.filter((row) => row.balanceCheck !== "unavailable").length;
  const matched = rows.filter((row) => row.balanceCheck === "matched").length;
  const mismatched = rows.filter((row) => row.balanceCheck === "mismatch").length;

  if (skipped > 0) reasons.push(`${skipped} non-transaction row(s) were skipped`);
  const unusable = rows.filter(
    (row) => row.amount.value === null || row.direction.value === null,
  ).length;
  if (unusable > 0) reasons.push(`${unusable} row(s) have no usable amount or direction`);
  if (mismatched > 0) reasons.push(`${mismatched} row balance(s) do not follow the amount`);
  if (balances.opening.source === "derived") {
    reasons.push("the opening balance was derived from the first checked row");
  }
  if (balances.closing.source === "derived") {
    reasons.push("the closing balance was taken from the last printed balance");
  }

  if (balances.opening.value === null || balances.closing.value === null) {
    reasons.push("opening or closing balance is not available");
    return {
      status: "unavailable",
      openingMinor: balances.opening.value,
      closingMinor: balances.closing.value,
      expectedClosingMinor: null,
      differenceMinor: null,
      openingSource: balances.opening.source,
      closingSource: balances.closing.source,
      rowsWithBalance: withBalance,
      rowsChecked: checked,
      rowsMatched: matched,
      rowsMismatched: mismatched,
      reasons,
    };
  }

  const expected = balances.opening.value + totals.netMinor;
  const difference = expected - balances.closing.value;
  const status = difference === 0 && unusable === 0 ? "reconciled" : "mismatch";
  if (difference !== 0) {
    reasons.push(
      `opening plus credits minus debits is ${formatMinor(expected)}, the closing balance is ${formatMinor(balances.closing.value)}`,
    );
  }

  return {
    status,
    openingMinor: balances.opening.value,
    closingMinor: balances.closing.value,
    expectedClosingMinor: expected,
    differenceMinor: difference,
    openingSource: balances.opening.source,
    closingSource: balances.closing.source,
    rowsWithBalance: withBalance,
    rowsChecked: checked,
    rowsMatched: matched,
    rowsMismatched: mismatched,
    reasons,
  };
}

/* -------------------------------------------------------------------------- */
/* Posting gate                                                               */
/* -------------------------------------------------------------------------- */

export interface Confirmation {
  /** A person has looked at this row and chosen to accept it. */
  confirmed: boolean;
  confirmedBy?: string;
}

/** Why this row cannot enter the ledger, in words a reviewer can act on. */
export function ledgerBlockers(row: StatementRow): string[] {
  const blockers = row.issues
    .filter((entry) => entry.severity === "blocking")
    .map((entry) => entry.message);
  if (row.disposition !== "confirmable") {
    blockers.push(`the row is marked ${row.disposition.replace("_", " ")}`);
  }
  if (row.fingerprint === null) blockers.push("the row has no fingerprint");
  return blockers;
}

/**
 * The only way a row may reach a ledger write. False unless a person confirmed
 * this exact row, the row is clean, and its fingerprint exists.
 */
export function canEnterLedger(row: StatementRow, confirmation: Confirmation | null): boolean {
  if (!confirmation || confirmation.confirmed !== true) return false;
  if (row.disposition !== "confirmable") return false;
  if (hasSeverity(row, "blocking") || hasSeverity(row, "review")) return false;
  return row.fingerprint !== null;
}

/** The same gate for a whole batch: every row clean and confirmed. */
export function batchBlockers(
  batch: StatementBatch,
  confirmation: Confirmation | null,
): string[] {
  const blockers: string[] = [];
  if (!confirmation || confirmation.confirmed !== true) {
    blockers.push("no explicit confirmation");
  }
  if (batch.partial) blockers.push("the PDF was only partly read");
  if (batch.reconciliation.status === "mismatch") {
    blockers.push("the statement's balances do not reconcile");
  }
  const notClean = batch.rows.filter((row) => row.disposition !== "confirmable").length;
  if (notClean > 0) blockers.push(`${notClean} row(s) need review or are blocked`);
  return blockers;
}

export function canBatchEnterLedger(
  batch: StatementBatch,
  confirmation: Confirmation | null,
): boolean {
  return batchBlockers(batch, confirmation).length === 0;
}

/** The normalised line the existing importer expects, for a later phase. */
export function rowToStatementLine(row: StatementRow): NormalisedStatementLine | null {
  return statementLineFor(row);
}
