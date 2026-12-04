/**
 * Business-local time.
 *
 * Timestamps are stored in UTC. A business is anchored to one IANA timezone
 * (`business.timezone`, Asia/Kolkata by default), and every date the books talk
 * about — "today", the day a sale belongs to, a report boundary — is that
 * business's local calendar date.
 *
 * Legacy rows written before this module existed store a naive local timestamp
 * ("2026-12-02T10:40", no zone). Those are read as already-local and are never
 * rewritten.
 */
export const DEFAULT_TIMEZONE = "Asia/Kolkata";

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  formatterCache.set(timeZone, formatter);
  return formatter;
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function isValidTimeZone(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Falls back to Asia/Kolkata for a missing or unrecognised zone. */
export function resolveTimeZone(value: string | null | undefined): string {
  return isValidTimeZone(value) ? value : DEFAULT_TIMEZONE;
}

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = partsFormatter(resolveTimeZone(timeZone)).formatToParts(date);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    // Some engines report midnight as hour 24 under hour12: false.
    hour: pick("hour") % 24,
    minute: pick("minute"),
    second: pick("second"),
  };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** YYYY-MM-DD as seen on the business's wall clock. */
export function businessDate(date: Date, timeZone: string): string {
  const parts = zonedParts(date, timeZone);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

/** HH:MM as seen on the business's wall clock. */
export function businessTime(date: Date, timeZone: string): string {
  const parts = zonedParts(date, timeZone);
  return `${pad(parts.hour)}:${pad(parts.minute)}`;
}

/** Offset of the zone from UTC, in minutes, at that instant (east is positive). */
function offsetMinutes(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const whole = date.getTime() - (date.getTime() % 1000);
  return Math.round((asUtc - whole) / 60_000);
}

/**
 * Turns a business-local date and time into the UTC instant it names.
 * India has no daylight saving, but the offset is resolved twice so zones that
 * do still land on the right side of a transition.
 */
export function zonedToUtc(date: string, time: string, timeZone: string): string {
  const zone = resolveTimeZone(timeZone);
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = (time || "00:00").split(":").map(Number);
  const naive = Date.UTC(year, month - 1, day, hour || 0, minute || 0, 0);
  let utc = naive - offsetMinutes(new Date(naive), zone) * 60_000;
  utc = naive - offsetMinutes(new Date(utc), zone) * 60_000;
  return new Date(utc).toISOString();
}

const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/** True for the pre-migration "YYYY-MM-DDTHH:MM" local timestamps. */
export function isLegacyLocalTimestamp(value: string): boolean {
  return !!value && !HAS_ZONE.test(value);
}

/** Business-local date of a stored timestamp, whatever shape it is in. */
export function toBusinessDate(value: string, timeZone: string): string {
  if (!value) return "";
  if (isLegacyLocalTimestamp(value)) return value.slice(0, 10);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value.slice(0, 10) : businessDate(date, timeZone);
}

/** Business-local time of a stored timestamp. */
export function toBusinessTime(value: string, timeZone: string): string {
  if (!value) return "";
  if (isLegacyLocalTimestamp(value)) return value.length >= 16 ? value.slice(11, 16) : "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : businessTime(date, timeZone);
}

/** Inclusive UTC bounds of a business-local day, for range queries. */
export function businessDayBounds(date: string, timeZone: string): { startUtc: string; endUtc: string } {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const nextDate = `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
  return {
    startUtc: zonedToUtc(date, "00:00", timeZone),
    endUtc: zonedToUtc(nextDate, "00:00", timeZone),
  };
}
