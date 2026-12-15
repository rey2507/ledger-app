/**
 * Date ranges for Ledger AI questions.
 *
 * A period is a pair of business-local calendar dates, inclusive. The module is
 * pure and never reads the clock: the caller passes the business's today, so a
 * server in another timezone cannot answer "this month" for the wrong month.
 */

export type PeriodKind =
  | "today"
  | "yesterday"
  | "week"
  | "last_week"
  | "month"
  | "last_month"
  | "year"
  | "all"
  | "default"
  /** A date range the person said, or a count of days. */
  | "custom";

export interface DateRange {
  from: string;
  to: string;
  kind: PeriodKind;
}

/** Days since 1970-01-01 for a YYYY-MM-DD date. */
function dayNumber(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function dateFromDayNumber(value: number): string {
  return new Date(value * 86_400_000).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return dateFromDayNumber(dayNumber(date) + days);
}

export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

function firstOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function lastOfMonth(date: string): string {
  const [year, month] = date.split("-").map(Number);
  return dateFromDayNumber(Math.floor(Date.UTC(year, month, 0) / 86_400_000));
}

/**
 * The range a question asked about. `default` is the current month to date,
 * which is the range the dashboard calls "this month".
 *
 * `all` has no real start; the caller substitutes a date earlier than the first
 * entry, so a single SQL BETWEEN still works.
 */
export function rangeFor(kind: PeriodKind, today: string): DateRange {
  switch (kind) {
    case "today":
      return { from: today, to: today, kind };
    case "yesterday": {
      const day = addDays(today, -1);
      return { from: day, to: day, kind };
    }
    case "week":
      return { from: addDays(today, -6), to: today, kind };
    case "last_week": {
      const end = addDays(today, -7);
      return { from: addDays(end, -6), to: end, kind };
    }
    case "last_month": {
      const end = addDays(firstOfMonth(today), -1);
      return { from: firstOfMonth(end), to: end, kind };
    }
    case "year":
      return { from: `${today.slice(0, 4)}-01-01`, to: today, kind };
    case "all":
      return { from: "1900-01-01", to: today, kind };
    case "month":
    case "default":
    default:
      return { from: firstOfMonth(today), to: today, kind: "month" };
  }
}

/** The same length of time immediately before `range`. */
export function previousRange(range: DateRange): DateRange {
  if (range.kind === "month") {
    const end = addDays(range.from, -1);
    return { from: firstOfMonth(end), to: end, kind: "last_month" };
  }
  const length = daysBetween(range.from, range.to) + 1;
  const end = addDays(range.from, -1);
  return { from: addDays(end, -(length - 1)), to: end, kind: "last_week" };
}

export function periodLabel(kind: PeriodKind): string {
  switch (kind) {
    case "today":
      return "today";
    case "yesterday":
      return "yesterday";
    case "week":
      return "the last 7 days";
    case "last_week":
      return "the 7 days before that";
    case "month":
      return "this month";
    case "last_month":
      return "last month";
    case "year":
      return "this year";
    case "all":
      return "all recorded entries";
    case "custom":
      return "that period";
    default:
      return "this month";
  }
}
