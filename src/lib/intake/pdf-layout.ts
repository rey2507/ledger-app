/**
 * Phase 1 layout reader: positioned runs to statement rows and cells.
 *
 * This is still a measurement tool, not an importer. It groups the runs that
 * `pdfToRuns` returns into rows, splits a row into cells, and names the cells
 * from a header row or from the shape of the data. It never posts, never writes
 * a row, and nothing in the application calls it yet.
 *
 * Two rules matter more than accuracy, because a bank statement that is read
 * wrongly is worse than one that is rejected:
 *
 *   - a summary line ("Closing Balance", "Total", "Page 2 of 5") is never a
 *     transaction and never joins one;
 *   - debit and credit are only named when the file says which is which, or when
 *     the running balance proves it. Otherwise the money is left unassigned and
 *     the row is marked low confidence.
 */
import "server-only";

import type { PdfPageRuns } from "./document";

export interface LayoutCell {
  /** Left edge in points, from the left of the page. */
  x: number;
  /** Right edge: the font's own advance when known, otherwise an estimate. */
  right: number;
  text: string;
  size: number;
  /** True when `right` came from the font metrics. */
  measured?: boolean;
}

export interface LayoutRow {
  page: number;
  /** Baseline in points, from the bottom of the page. */
  y: number;
  /** The largest type size in the row; the row's visual weight. */
  size: number;
  cells: LayoutCell[];
  /** A total, a brought-forward balance or a page footer, not a transaction. */
  summary?: boolean;
}

export interface ColumnBound {
  key: string;
  start: number;
  end: number;
  numeric: boolean;
  /** Named from the data shape, not from a header. */
  derived?: boolean;
}

export interface LayoutOptions {
  /** Extra gap allowed between two runs of one cell, in points. */
  cellGap?: number;
  /** Multiplier on type size for the row band. */
  rowTolerance?: number;
}

export type RowConfidence = "high" | "low" | "none";

export interface AssignedRow {
  fields: Record<string, string>;
  confidence: RowConfidence;
  /** What made a row less than certain, in words a reviewer can read. */
  notes: string[];
}

const MONEY = /^\(?-?(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?\)?(?:\s*(?:dr|cr))?$/i;

export function looksLikeMoney(text: string): boolean {
  const value = text.trim();
  if (!MONEY.test(value)) return false;
  // A bare run of six or more digits is an account, a cheque or a UTR number,
  // not an amount: statements group amounts or give them paise.
  if (/^\d{6,}$/.test(value)) return false;
  return true;
}

/** A date in a cell: `01/04/2026`, `1-Apr-2026`, `01 Apr 2026`, `20260401`. */
export function looksLikeDate(text: string): boolean {
  const value = text.trim();
  return (
    /^\d{1,2}[/-][A-Za-z0-9]{1,3}[/-]\d{2,4}$/.test(value) ||
    /^\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4}$/.test(value) ||
    /^\d{8}$/.test(value)
  );
}

function hasDate(cell: LayoutCell): boolean {
  return looksLikeDate(cell.text) || cell.text.split(/\s+/).some((word) => looksLikeDate(word));
}

/** Amount as a number, for the balance check only. */
export function moneyValue(text: string): number | null {
  const cleaned = text.replace(/[,\s]/g, "").replace(/(?:dr|cr)$/i, "");
  const negative = /^\(.*\)$/.test(cleaned) || cleaned.startsWith("-");
  const number = Number(cleaned.replace(/[()]/g, ""));
  if (!Number.isFinite(number)) return null;
  return negative ? -number : number;
}

const SUMMARY_START =
  /^(?:opening\s+balance|closing\s+balance|balance\s+[bc]\/?f|brought\s+forward|carried\s+forward|total|sub\s*-?\s*total|grand\s+total|summary|statement\s+summary|page\s+\d+\s+of\s+\d+|generated\s+on|this\s+is\s+a\s+computer|end\s+of\s+statement|continued\s+on)/i;

/** True for a row that is a total, a balance line or a footer. */
export function isSummaryRow(row: LayoutRow): boolean {
  const text = row.cells.map((cell) => cell.text).join(" ").replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (!SUMMARY_START.test(text)) return false;
  // A narration can begin with a word like "TOTAL" and still be a payment. A
  // row with its own date is a transaction; a balance line has no date.
  return !row.cells.some(hasDate);
}

/* -------------------------------------------------------------------------- */
/* Runs → rows → cells                                                        */
/* -------------------------------------------------------------------------- */

function runWidth(cell: { text: string; size: number; width?: number }): number {
  return cell.width && cell.width > 0 ? cell.width : cell.text.length * cell.size * 0.5;
}

/**
 * The distance between the closest two rows of a page.
 *
 * A dense statement sets its lines closer, and a fixed ratio of the type size
 * would then join two rows. The page's own line spacing is the better number, so
 * it is measured, then bounded so a page with one line does not collapse.
 */
function rowTolerance(ys: number[], size: number, factor: number): number {
  const ordered = [...new Set(ys.map((value) => Math.round(value * 4) / 4))].sort((a, b) => b - a);
  const gaps: number[] = [];
  for (let index = 1; index < ordered.length; index += 1) {
    const gap = ordered[index - 1] - ordered[index];
    if (gap > 0.5) gaps.push(gap);
  }
  gaps.sort((a, b) => a - b);
  const median = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : size * 1.2;
  const fromSpacing = median * 0.35;
  return Math.min(size * 0.45, Math.max(Math.max(1.5, fromSpacing), factor));
}

/** Groups the runs of every page into rows, and each row into cells. */
export function rowsFromRuns(pages: PdfPageRuns[], options: LayoutOptions = {}): LayoutRow[] {
  const rows: LayoutRow[] = [];

  for (const page of pages) {
    const sorted = [...page.runs].sort((a, b) => b.y - a.y || a.x - b.x);
    const tolerance = rowTolerance(
      sorted.map((run) => run.y),
      sorted[0]?.size ?? 9,
      options.rowTolerance ?? 0,
    );
    const bands: { y: number; size: number; runs: typeof sorted }[] = [];

    for (const run of sorted) {
      if (!run.text.trim()) continue;
      // The page's own line spacing decides the band, so a dense page keeps its
      // rows apart instead of merging them by type size alone.
      const band = bands.find((entry) => Math.abs(entry.y - run.y) <= Math.max(1.5, tolerance));
      if (band) {
        band.runs.push(run);
        band.y = (band.y * (band.runs.length - 1) + run.y) / band.runs.length;
        band.size = Math.max(band.size, run.size);
      } else {
        bands.push({ y: run.y, size: run.size, runs: [run] });
      }
    }

    for (const band of bands.sort((a, b) => b.y - a.y)) {
      const row: LayoutRow = {
        page: page.page,
        y: band.y,
        size: band.size,
        cells: cellsFromRuns(band.runs, band.size, options),
      };
      row.summary = isSummaryRow(row);
      rows.push(row);
    }
  }

  return rows;
}

function cellsFromRuns(
  runs: { x: number; y: number; size: number; text: string; width?: number; measured?: boolean }[],
  rowSize: number,
  options: LayoutOptions,
): LayoutCell[] {
  const ordered = [...runs].sort((a, b) => a.x - b.x);
  const gapLimit = Math.max(6, (options.cellGap ?? 0.9) * rowSize);
  const cells: LayoutCell[] = [];
  let current: LayoutCell | null = null;

  for (const run of ordered) {
    const text = run.text.trim();
    if (!text) continue;
    const width = runWidth({ ...run, text });

    if (!current) {
      current = { x: run.x, right: run.x + width, text, size: run.size, measured: run.measured };
      continue;
    }

    const gap = run.x - current.right;
    if (gap > gapLimit) {
      cells.push(current);
      current = { x: run.x, right: run.x + width, text, size: run.size, measured: run.measured };
      continue;
    }

    // Runs inside one cell are joined with a space only when they are apart
    // enough to have been separate words.
    current.text += gap > Math.max(1.2, run.size * 0.25) ? ` ${text}` : text;
    current.right = Math.max(current.right, run.x + width);
    current.size = Math.max(current.size, run.size);
    current.measured = Boolean(current.measured && run.measured);
  }

  if (current) cells.push(current);
  return cells;
}

/**
 * Joins a wrapped line into the row above it.
 *
 * A line with no date and no money is a continuation only when it sits within
 * `2.5 * size` points of a row that is not a summary. That guard keeps a footer,
 * a total or the next page's headings from being glued to a transaction.
 */
export function joinContinuationRows(rows: LayoutRow[]): LayoutRow[] {
  const result: LayoutRow[] = [];
  for (const row of rows) {
    const previous = result[result.length - 1];
    const anchored = row.cells.some((cell) => hasDate(cell) || looksLikeMoney(cell.text));
    const close =
      previous &&
      !previous.summary &&
      !row.summary &&
      previous.page === row.page &&
      previous.y - row.y <= Math.max(12, row.size * 2.5);

    if (!anchored && close) {
      for (const cell of row.cells) {
        const target = previous.cells.reduce<LayoutCell | null>((best, candidate) => {
          const overlap = Math.min(candidate.right, cell.right) - Math.max(candidate.x, cell.x);
          if (overlap <= 0) return best;
          if (!best) return candidate;
          const bestOverlap = Math.min(best.right, cell.right) - Math.max(best.x, cell.x);
          return overlap > bestOverlap ? candidate : best;
        }, null);
        if (target) {
          target.text = `${target.text} ${cell.text}`.replace(/\s+/g, " ").trim();
          target.right = Math.max(target.right, cell.right);
        } else {
          previous.cells.push(cell);
        }
      }
      previous.cells.sort((a, b) => a.x - b.x);
      continue;
    }

    result.push(row);
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Header → columns                                                           */
/* -------------------------------------------------------------------------- */

const KEY_WORDS: [string, string][] = [
  ["closingbalance", "balance"],
  ["runningbalance", "balance"],
  ["availablebalance", "balance"],
  ["balance", "balance"],
  ["withdrawalamt", "debit"],
  ["withdrawals", "debit"],
  ["withdrawal", "debit"],
  ["debit", "debit"],
  ["paidout", "debit"],
  ["depositamt", "credit"],
  ["deposits", "credit"],
  ["deposit", "credit"],
  ["credit", "credit"],
  ["paidin", "credit"],
  ["chqrefno", "reference"],
  ["chequerefno", "reference"],
  ["chequeno", "reference"],
  ["referenceno", "reference"],
  ["reference", "reference"],
  ["refno", "reference"],
  ["utr", "reference"],
  ["narration", "narration"],
  ["description", "narration"],
  ["particulars", "narration"],
  ["transactiondate", "date"],
  ["valuedate", "date"],
  ["txndate", "date"],
  ["postingdate", "date"],
  ["date", "date"],
  ["type", "type"],
  ["drcr", "type"],
  ["amount", "amount"],
];

const NUMERIC_KEYS = new Set(["debit", "credit", "amount", "balance"]);

function keyFor(label: string): string | null {
  const normal = label.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const [word, key] of KEY_WORDS) {
    if (normal.includes(word)) return key;
  }
  return null;
}

/** Header words, longest first, used to reopen a header drawn as one run. */
const HEADER_LABELS = [
  "withdrawal amt",
  "deposit amt",
  "closing balance",
  "running balance",
  "available balance",
  "transaction date",
  "chq/ref no",
  "cheque no",
  "value date",
  "txn date",
  "narration",
  "description",
  "particulars",
  "ref no",
  "balance",
  "amount",
  "debit",
  "credit",
  "date",
  "type",
];

/**
 * Reopens a header cell that holds more than one label.
 *
 * A bank header is often set tighter than its body, so "Withdrawal Amt Deposit
 * Amt" arrives as one cell. The labels are found in the text, and each is placed
 * inside the cell's own width. When the cell came from the font metrics that
 * placement is proportional and close to exact; without them it falls back to
 * half an em per character, which is the estimate the report measures.
 */
export function splitHeaderCell(cell: LayoutCell): LayoutCell[] {
  const lower = cell.text.toLowerCase();
  const hits: { index: number; label: string }[] = [];
  let index = 0;
  while (index < lower.length) {
    const label = HEADER_LABELS.find((entry) => lower.startsWith(entry, index));
    if (label) {
      hits.push({ index, label });
      index += label.length;
    } else {
      index += 1;
    }
  }
  if (hits.length < 2) return [cell];

  const span = Math.max(cell.right - cell.x, cell.text.length * cell.size * 0.5);
  const perCharacter = cell.measured ? span / Math.max(1, cell.text.length) : cell.size * 0.5;

  return hits
    .map((hit, position) => {
      const end = position + 1 < hits.length ? hits[position + 1].index : cell.text.length;
      const text = cell.text.slice(hit.index, end).trim();
      const x = cell.x + hit.index * perCharacter;
      return {
        x,
        right: x + text.length * perCharacter,
        text,
        size: cell.size,
        measured: cell.measured,
      };
    })
    .filter((entry) => entry.text.length > 0);
}

/**
 * Turns a header row into column bands.
 *
 * A band starts at its header cell and ends where the next header cell starts,
 * so a cell that is missing from a row does not shift the columns. The last band
 * ends at the page width.
 */
export function columnBounds(header: LayoutRow, pageWidth = 760): ColumnBound[] {
  const ordered = header.cells
    .flatMap((cell) => splitHeaderCell(cell))
    .sort((a, b) => a.x - b.x);
  return ordered.map((cell, index) => {
    const next = ordered[index + 1];
    const key = keyFor(cell.text) ?? `column${index + 1}`;
    return {
      key,
      start: Math.max(0, cell.x - 2),
      end: next ? next.x - 2 : pageWidth,
      numeric: NUMERIC_KEYS.has(key),
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Data-derived columns                                                       */
/* -------------------------------------------------------------------------- */

interface Cluster {
  start: number;
  end: number;
  texts: string[];
}

/** Groups the cell positions of the data rows into column clusters. */
function clustersFrom(rows: LayoutRow[], pageWidth: number): Cluster[] {
  const clusters: (Cluster & { anchor: number })[] = [];
  const dataRows = rows.filter((row) => !row.summary && row.cells.length > 1);

  for (const row of dataRows) {
    for (const cell of row.cells) {
      // Money is right-aligned, so its left edge moves with the amount; its
      // right edge is the column. Text is left-aligned and clusters on its left.
      const anchor = looksLikeMoney(cell.text) ? cell.right : cell.x;
      const tolerance = Math.max(5, cell.size * 0.5);
      const found = clusters.find((entry) => Math.abs(entry.anchor - anchor) <= tolerance);
      if (found) {
        found.texts.push(cell.text);
        found.start = Math.min(found.start, cell.x);
        found.end = Math.max(found.end, cell.right);
      } else {
        clusters.push({ start: cell.x, end: cell.right, anchor, texts: [cell.text] });
      }
    }
  }

  return clusters
    .filter((entry) => entry.texts.length >= Math.max(2, Math.ceil(dataRows.length * 0.4)))
    .sort((a, b) => a.start - b.start)
    .map((entry) => ({ start: entry.start, end: Math.min(pageWidth, entry.end), texts: entry.texts }));
}

function mostly(cluster: Cluster, test: (text: string) => boolean): boolean {
  return cluster.texts.filter(test).length >= Math.ceil(cluster.texts.length * 0.6);
}

function moneyBounds(clusters: Cluster[]): Cluster[] {
  return clusters.filter((cluster) => mostly(cluster, looksLikeMoney));
}

/**
 * Names debit and credit from the running balance.
 *
 * A column that makes the balance fall is a debit column; one that makes it rise
 * is a credit column. The name is only given when every usable row agrees: two
 * votes for each column might still be a coincidence, one contradiction is
 * enough to refuse. Returning null means "the file did not say", and the caller
 * must then leave the money unassigned.
 */
function inferDebitCredit(
  rows: LayoutRow[],
  columns: ColumnBound[],
  balance: ColumnBound | null,
  money: ColumnBound[],
): { debit: string; credit: string } | null {
  if (!balance) return null;
  if (money.length !== 2) return null;

  const votes = new Map<string, { down: number; up: number }>([
    [money[0].key, { down: 0, up: 0 }],
    [money[1].key, { down: 0, up: 0 }],
  ]);
  let previous: number | null = null;

  for (const row of rows) {
    const fields = assignRow(row, columns);
    const current = fields.balance ? moneyValue(fields.balance) : null;
    if (current === null) continue;
    if (previous !== null) {
      const delta = current - previous;
      for (const column of money) {
        const value = fields[column.key];
        if (!value || Math.abs(delta) < 0.005) continue;
        const vote = votes.get(column.key);
        if (!vote) continue;
        if (delta < 0) vote.down += 1;
        else vote.up += 1;
      }
    }
    previous = current;
  }

  const entries = [...votes.entries()];
  const debit = entries.find(([, vote]) => vote.down >= 2 && vote.up === 0);
  const credit = entries.find(([, vote]) => vote.up >= 2 && vote.down === 0);
  if (!debit || !credit || debit[0] === credit[0]) return null;
  return { debit: debit[0], credit: credit[0] };
}

/**
 * Builds column bands from the data when the page has no usable header.
 *
 * Dates and the running balance are recognised from their content. Money columns
 * are named only with evidence: one amount column is `amount`; two are debit and
 * credit only when the balance proves which is which, else they stay unknown.
 */
export function deriveColumns(
  rows: LayoutRow[],
  pageWidth = 760,
): { columns: ColumnBound[]; notes: string[] } {
  const notes: string[] = [];
  const clusters = clustersFrom(rows, pageWidth);
  if (clusters.length < 2) return { columns: [], notes: ["no header and no column shape"] };

  const columns: ColumnBound[] = clusters.map((cluster, index) => {
    const next = clusters[index + 1];
    return {
      key: `column${index + 1}`,
      start: Math.max(0, cluster.start - 2),
      end: next ? next.start - 2 : pageWidth,
      numeric: false,
      derived: true,
    };
  });

  clusters.forEach((cluster, index) => {
    if (mostly(cluster, looksLikeDate)) columns[index].key = "date";
    if (mostly(cluster, looksLikeMoney)) {
      columns[index].numeric = true;
      columns[index].key = `money${index + 1}`;
    }
  });

  const moneyIndexes = columns.map((column, index) => (column.numeric ? index : -1)).filter((index) => index >= 0);
  // The rightmost money column of a statement is its running balance, and the
  // balance is what lets the balance check name the sides.
  const balanceIndex = moneyIndexes.length >= 2 ? moneyIndexes[moneyIndexes.length - 1] : undefined;
  if (balanceIndex !== undefined) columns[balanceIndex].key = "balance";

  // Text columns left over from the money rule: the first is the description and
  // the next is the reference, which is the order a statement prints them in.
  let textColumns = 0;
  columns.forEach((column) => {
    if (column.numeric || column.key === "date") return;
    textColumns += 1;
    column.key = textColumns === 1 ? "narration" : textColumns === 2 ? "reference" : column.key;
  });

  const sides = moneyIndexes.filter((index) => index !== balanceIndex);
  if (sides.length === 1) {
    columns[sides[0]].key = "amount";
    notes.push("one money column, named amount");
  } else if (sides.length === 2) {
    const inferred = inferDebitCredit(
      rows,
      columns,
      balanceIndex !== undefined ? columns[balanceIndex] : null,
      [columns[sides[0]], columns[sides[1]]],
    );
    if (inferred) {
      // `inferred` names the keys it voted for; the columns take the real names.
      const firstIsDebit = inferred.debit === columns[sides[0]].key;
      columns[sides[0]].key = firstIsDebit ? "debit" : "credit";
      columns[sides[1]].key = firstIsDebit ? "credit" : "debit";
      notes.push("debit and credit named by the running balance");
    } else {
      notes.push("two money columns, side not proven: debit/credit left unassigned");
    }
  }

  return { columns, notes };
}

/* -------------------------------------------------------------------------- */
/* Assignment                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Puts each cell of a row under the column it belongs to.
 *
 * Two readings compete for each cell: its left edge against the column start,
 * and, for a money column, its right edge against the column end. The smaller
 * distance wins. That keeps a 12-digit reference in the reference column and a
 * wide right-aligned amount in its own money column.
 */
export function assignRow(row: LayoutRow, bounds: ColumnBound[]): Record<string, string> {
  return assignRowDetailed(row, bounds).fields;
}

/** `assignRow`, with the doubts written down. */
export function assignRowDetailed(row: LayoutRow, bounds: ColumnBound[]): AssignedRow {
  const fields: Record<string, string> = {};
  const notes: string[] = [];
  let low = false;

  for (const cell of row.cells) {
    const scored = bounds
      .map((bound) => {
        const byStart = Math.abs(cell.x - bound.start);
        const byEnd = bound.numeric ? Math.abs(cell.right - bound.end) : Number.POSITIVE_INFINITY;
        return { bound, score: Math.min(byStart, byEnd) };
      })
      .sort((a, b) => a.score - b.score);

    const best = scored[0];
    if (!best) continue;

    const runnerUp = scored[1];
    // A cell that is nearly as close to a second column is not placed: a wrong
    // money column is a wrong balance, which is worse than a blank one.
    if (runnerUp && runnerUp.score - best.score < Math.max(3, cell.size * 0.5)) {
      low = true;
      notes.push(`"${cell.text}" fits ${best.bound.key} and ${runnerUp.bound.key} equally`);
    }

    if (best.bound.key.startsWith("column") || best.bound.key.startsWith("money")) {
      low = true;
      notes.push(`"${cell.text}" went to an unnamed column`);
    }

    fields[best.bound.key] = fields[best.bound.key] ? `${fields[best.bound.key]} ${cell.text}` : cell.text;
  }

  if (fields.debit && fields.credit) {
    low = true;
    notes.push("debit and credit both filled");
  }

  const confidence: RowConfidence = row.summary ? "high" : low ? "low" : bounds.length > 0 ? "high" : "none";
  return { fields, confidence: row.summary ? "none" : confidence, notes };
}

/** One call for a whole document: rows, continuations, then columns. */
export function readLayout(
  pages: PdfPageRuns[],
  options: LayoutOptions & { pageWidth?: number } = {},
): {
  rows: LayoutRow[];
  header: LayoutRow | null;
  columns: ColumnBound[];
  notes: string[];
  pageWidth: number;
} {
  const pageWidth =
    options.pageWidth ?? (Math.max(0, ...pages.map((page) => page.width ?? 0)) || 595);
  const rows = joinContinuationRows(rowsFromRuns(pages, options));
  const header =
    rows.find((row) => {
      // A header is a row of labels, so it has more than one cell. A one-cell
      // title such as "Statement for the date and amount period" would
      // otherwise match the words and steal the header role from the labels
      // below it.
      if (row.cells.length < 2) return false;
      const keys = row.cells
        .flatMap((cell) => splitHeaderCell(cell))
        .map((cell) => keyFor(cell.text))
        .filter(Boolean);
      return (
        keys.includes("date") &&
        keys.some((key) => key === "debit" || key === "credit" || key === "amount") &&
        !row.summary
      );
    }) ?? null;

  const notes: string[] = [];
  let columns = header ? columnBounds(header, pageWidth) : [];
  if (header) {
    const unnamed = columns.filter((column) => column.key.startsWith("column")).length;
    if (unnamed > 0) notes.push(`${unnamed} header column(s) not named`);
    const moneyColumns = columns.filter((column) => column.numeric && column.key !== "balance");
    if (moneyColumns.length === 2) {
      notes.push("debit and credit taken from the header");
    } else if (moneyColumns.length === 1) {
      notes.push("one money column in the header");
    }
  } else {
    const derived = deriveColumns(rows, pageWidth);
    columns = derived.columns;
    notes.push(...derived.notes);
  }

  return { rows, header, columns, notes, pageWidth };
}
