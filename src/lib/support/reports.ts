import "server-only";

import { randomInt } from "node:crypto";
import { consume } from "../auth/throttle";
import { one, run, transaction } from "../db";
import { insertAudit } from "../db/events";
import { getAttachmentStore } from "../attachments/store";
import { REPORT_CATEGORIES, REPORT_SCREENS } from "./report-options";
import {
  newSupportScreenshotName,
  normalizeSupportScreenshot,
  type NormalizedSupportScreenshot,
  type SupportScreenshotError,
} from "./screenshot";

export { REPORT_CATEGORIES, REPORT_SCREENS } from "./report-options";
export type { ReportCategory, ReportScreen } from "./report-options";

/**
 * Problem reports, stage one: creation only.
 *
 * A report is the account a person gives of something that went wrong. The
 * service below is the single place a report can be written. It takes identity
 * from the caller, and the caller takes it from the session: nothing in the
 * request body can choose the business, the person, the report id, the status
 * or the timestamps.
 *
 * There is deliberately no read, list or status-change function here. Those
 * belong to the operator stage, and a function that does not exist cannot be
 * called without a permission check.
 */

export const REPORT_MESSAGE_MAX = 2_000;
export const REPORTS_PER_USER_PER_DAY = 5;
export const REPORT_WINDOW_SECONDS = 24 * 60 * 60;
const REPORT_ID_ATTEMPTS = 3;

/**
 * Crockford-style alphabet: no I, L, O or 0/1. A person may read an id over the
 * phone or copy it by hand, and the characters that look alike are the ones
 * people get wrong.
 */
const ID_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const LOCALE = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/;
const APP_VERSION = /^[0-9a-z][0-9a-z._+-]{0,39}$/i;
const SUBMISSION_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** A report id for the given day, from a cryptographic source. */
export function generateReportId(at: Date = new Date()): string {
  const stamp = [
    String(at.getUTCFullYear() % 100).padStart(2, "0"),
    String(at.getUTCMonth() + 1).padStart(2, "0"),
    String(at.getUTCDate()).padStart(2, "0"),
  ].join("");
  let suffix = "";
  for (let index = 0; index < 6; index += 1) {
    suffix += ID_ALPHABET[randomInt(0, ID_ALPHABET.length)];
  }
  return `RPT-${stamp}-${suffix}`;
}

/** The server decides the browser from the request, not from the body. */
export function browserFromUserAgent(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const probe = userAgent.toLowerCase();
  if (probe.includes("edg/")) return "edge";
  if (probe.includes("opr/")) return "opera";
  if (probe.includes("samsungbrowser")) return "samsung";
  if (probe.includes("crios") || probe.includes("chrome")) return "chrome";
  if (probe.includes("fxios") || probe.includes("firefox")) return "firefox";
  if (probe.includes("safari")) return "safari";
  return "other";
}

export interface ReportIdentity {
  businessId: string;
  userId: string;
}

export type ReportError =
  | "invalid_screen"
  | "invalid_category"
  | "invalid_message"
  | "message_too_long"
  | "invalid_submission"
  | "limit"
  | "storage"
  | "screenshot_type"
  | "screenshot_large"
  | "screenshot_malformed"
  | "screenshot_dimensions"
  | "screenshot_encode"
  | "error";

export type CreateReportResult =
  | { ok: true; reportId: string; screenshot: boolean; replayed: boolean }
  | { ok: false; reason: ReportError; retryAfterSeconds?: number };

interface ReportFields {
  screen: string;
  category: string;
  message: string;
  appVersion: string | null;
  browser: string | null;
  locale: string | null;
  submissionId: string | null;
}

type Parsed = { ok: true; value: ReportFields } | { ok: false; reason: ReportError };

function stringField(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Removes control characters, normalises line endings and trims. */
function cleanMessage(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
}

/**
 * Validates the request body.
 *
 * Only the content fields are read. Every other key — business_id, user_id,
 * report_id, status, timestamps — is ignored, so a client that sends one cannot
 * change what is stored.
 */
export function parseReportInput(input: unknown): Parsed {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, reason: "invalid_message" };
  }
  const body = input as Record<string, unknown>;

  const screen = (stringField(body.screen) ?? "").trim().toLowerCase();
  if (!(REPORT_SCREENS as readonly string[]).includes(screen)) {
    return { ok: false, reason: "invalid_screen" };
  }

  const category = (stringField(body.category) ?? "").trim().toLowerCase();
  if (!(REPORT_CATEGORIES as readonly string[]).includes(category)) {
    return { ok: false, reason: "invalid_category" };
  }

  const rawMessage = stringField(body.message);
  if (rawMessage === null) return { ok: false, reason: "invalid_message" };
  const message = cleanMessage(rawMessage);
  if (!message) return { ok: false, reason: "invalid_message" };
  // Count characters, not UTF-16 units, so the limit means the same thing here
  // and in the table's CHECK constraint.
  if ([...message].length > REPORT_MESSAGE_MAX) return { ok: false, reason: "message_too_long" };

  const version = (stringField(body.appVersion) ?? "").trim();
  const locale = (stringField(body.locale) ?? "").trim().toLowerCase();
  const browser = (stringField(body.browser) ?? "").trim().toLowerCase();
  const submissionId = (stringField(body.submissionId) ?? "").trim();

  if (submissionId && !SUBMISSION_ID.test(submissionId)) {
    return { ok: false, reason: "invalid_submission" };
  }

  return {
    ok: true,
    value: {
      screen,
      category,
      message,
      // Metadata never blocks a report: an unrecognised value is stored as null.
      appVersion: APP_VERSION.test(version) ? version : null,
      locale: LOCALE.test(locale) && locale.length <= 16 ? locale : null,
      browser: /^[a-z]{2,20}$/.test(browser) ? browser : null,
      submissionId: submissionId || null,
    },
  };
}

/** A duplicate report id is the only failure that is worth another attempt. */
function isReportIdCollision(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique/i.test(message) && /problem_reports\.report_id/i.test(message);
}

/**
 * Two requests with the same submission token raced. One report exists; the
 * other request must return that report, not create a second one.
 */
function isSubmissionCollision(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique/i.test(message) && /submission_id/i.test(message);
}

function screenshotReason(reason: SupportScreenshotError): ReportError {
  switch (reason) {
    case "large":
      return "screenshot_large";
    case "type":
      return "screenshot_type";
    case "malformed":
      return "screenshot_malformed";
    case "dimensions":
      return "screenshot_dimensions";
    case "encode":
      return "screenshot_encode";
    default:
      return "screenshot_malformed";
  }
}

interface ExistingSubmission {
  reportId: string;
  screenshot: boolean;
}

async function findExistingSubmission(
  identity: ReportIdentity,
  submissionId: string,
): Promise<ExistingSubmission | null> {
  const report = await one<{ report_id: string }>(
    `SELECT report_id FROM problem_reports
     WHERE business_id = ? AND user_id = ? AND submission_id = ?`,
    [identity.businessId, identity.userId, submissionId],
  );
  if (!report) return null;

  const attachment = await one<{ report_id: string }>(
    `SELECT report_id FROM problem_report_attachments WHERE report_id = ?`,
    [report.report_id],
  );
  return { reportId: report.report_id, screenshot: Boolean(attachment) };
}

/**
 * Deletes a just-written object after the database refused the report. The
 * delete is best effort: the object is already private and unreferenced, and a
 * storage outage must not turn the original database error into a success.
 */
async function removeStoredScreenshot(identity: ReportIdentity, storedName: string): Promise<void> {
  try {
    const store = await getAttachmentStore();
    await store.deleteSupportScreenshot(identity.businessId, storedName);
  } catch {
    // No key, filename or image byte is logged.
    console.warn("[khata] support screenshot cleanup failed");
  }
}

export interface CreateReportOptions {
  /** Test seam: lets a test force a colliding id. Production uses the default. */
  idFactory?: () => string;
  now?: () => Date;
  /** Raw uploaded bytes. The service validates and re-encodes them. */
  screenshot?: Uint8Array;
  /** Test seam: runs inside the database transaction, before any insert. */
  beforeWrite?: () => void;
}

/**
 * Writes one report and returns its id.
 *
 * The success value is produced only after `transaction()` has resolved, which
 * happens after the database has committed the report, its attachment and its
 * audit row. A failed insert therefore can never be reported as a success.
 *
 * The daily limit is a fixed 24-hour window per user, counted in the shared
 * throttle table. It is checked before the insert because that table's upsert is
 * atomic; counting rows would let concurrent requests all see the same count
 * and all pass. The window is never looser than a calendar day.
 */
export async function createProblemReport(
  identity: ReportIdentity,
  input: unknown,
  options: CreateReportOptions = {},
): Promise<CreateReportResult> {
  if (!identity.businessId || !identity.userId) return { ok: false, reason: "error" };

  const parsed = parseReportInput(input);
  if (!parsed.ok) return parsed;
  const fields = parsed.value;

  // A screenshot can only be retried safely when the client sends the same
  // token. Legacy JSON reports have no screenshot and need no token.
  if (options.screenshot && !fields.submissionId) {
    return { ok: false, reason: "invalid_submission" };
  }

  // Checked before the quota so a lost response can be retried without using a
  // second report slot. Scoped to this person and business.
  if (fields.submissionId) {
    const existing = await findExistingSubmission(identity, fields.submissionId);
    if (existing) {
      return { ok: true, ...existing, replayed: true };
    }
  }

  // Validate and normalise before spending a daily slot: a customer who picks
  // the wrong file should be able to try another one, and a malformed upload
  // must not make the form unusable for the rest of the day.
  let screenshot: NormalizedSupportScreenshot | null = null;
  if (options.screenshot) {
    const normalized = normalizeSupportScreenshot(options.screenshot);
    if (!normalized.ok) return { ok: false, reason: screenshotReason(normalized.reason) };
    screenshot = normalized.value;
  }

  const quota = await consume(
    `support:report:${identity.userId}`,
    REPORTS_PER_USER_PER_DAY,
    REPORT_WINDOW_SECONDS,
  );
  if (!quota.allowed) {
    return { ok: false, reason: "limit", retryAfterSeconds: quota.retryAfterSeconds };
  }

  const idFactory = options.idFactory ?? generateReportId;
  const now = options.now ?? (() => new Date());

  // The object name is random and carries no customer filename. Writing before
  // the row means a storage failure leaves no report claiming a screenshot.
  const storedName = screenshot ? newSupportScreenshotName() : null;
  if (screenshot && storedName) {
    try {
      const store = await getAttachmentStore();
      await store.writeSupportScreenshot(identity.businessId, storedName, screenshot.bytes);
    } catch {
      return { ok: false, reason: "storage" };
    }
  }

  for (let attempt = 0; attempt < REPORT_ID_ATTEMPTS; attempt += 1) {
    const reportId = idFactory();
    const stamp = now().toISOString();
    try {
      await transaction(() => {
        // Test-only hook; a throw rolls back before anything is inserted.
        options.beforeWrite?.();

        run(
          `INSERT INTO problem_reports
             (report_id, business_id, user_id, screen, category, message, status,
              app_version, browser, locale, submission_id, created_at, updated_at, resolved_at)
           VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, NULL)`,
          [
            reportId,
            identity.businessId,
            identity.userId,
            fields.screen,
            fields.category,
            fields.message,
            fields.appVersion,
            fields.browser,
            fields.locale,
            fields.submissionId,
            stamp,
            stamp,
          ],
        );

        if (screenshot && storedName) {
          run(
            `INSERT INTO problem_report_attachments
               (report_id, business_id, stored_name, mime, size_bytes, width, height, created_at)
             VALUES (?, ?, ?, 'image/jpeg', ?, ?, ?, ?)`,
            [
              reportId,
              identity.businessId,
              storedName,
              screenshot.bytes.length,
              screenshot.width,
              screenshot.height,
              stamp,
            ],
          );
        }

        // Same batch as the report: an audit row without the report it describes
        // cannot exist, and a report cannot land without its audit row. The
        // summary names what happened, never what the person wrote or the image.
        void insertAudit(
          identity.businessId,
          "problem_report",
          reportId,
          "problem_report_created",
          identity.userId,
          "Problem report submitted",
          {
            screen: fields.screen,
            category: fields.category,
            status: "new",
            screenshot: Boolean(screenshot),
          },
        );
      });
      return { ok: true, reportId, screenshot: Boolean(screenshot), replayed: false };
    } catch (error) {
      if (fields.submissionId && isSubmissionCollision(error)) {
        if (storedName) await removeStoredScreenshot(identity, storedName);
        const existing = await findExistingSubmission(identity, fields.submissionId);
        if (existing) return { ok: true, ...existing, replayed: true };
        return { ok: false, reason: "error" };
      }
      if (!isReportIdCollision(error)) {
        if (storedName) await removeStoredScreenshot(identity, storedName);
        return { ok: false, reason: "error" };
      }
      // Only the report id collided. The transaction rolled back; the stored
      // object can be reused with the next generated id.
    }
  }

  if (storedName) await removeStoredScreenshot(identity, storedName);
  // Three separate ids collided. That is not a success, and the caller gets no
  // internal detail beyond "it did not work".
  return { ok: false, reason: "error" };
}
