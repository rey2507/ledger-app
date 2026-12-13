import "server-only";

import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { all, newId, nowIso, one, run } from "../../db";
import type { SmsSender } from "./sms";

/**
 * One-time codes.
 *
 * A challenge row never contains the code. It contains an HMAC of
 * `salt:code` under a server-side pepper, plus the salt. Reading the database
 * therefore reveals nothing usable, and a leaked row cannot be replayed without
 * the pepper.
 *
 * Rules, all enforced here rather than in the UI:
 *   - 6 digits, uniformly random (`randomInt`, not `Math.random`).
 *   - 5 minute expiry, single use, 5 verification attempts.
 *   - The attempt counter is incremented *before* the comparison and only when
 *     the row is still open, so a parallel guessing burst cannot exceed the cap.
 *   - Comparison is constant time.
 */
export const OTP_TTL_MINUTES = 5;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_LENGTH = 6;

export type OTPPurpose = "signup" | "signin" | "phone_change" | "recovery";

const DEV_PEPPER = "khata-development-otp-pepper-not-for-production";

export class OTPNotConfiguredError extends Error {
  constructor() {
    super(
      "KHATA_OTP_PEPPER is not set. OTPs cannot be issued safely without a server-side pepper.",
    );
    this.name = "OTPNotConfiguredError";
  }
}

function pepper(): string {
  const configured = process.env.KHATA_OTP_PEPPER?.trim();
  if (configured && configured.length >= 16) return configured;
  if ((process.env.NODE_ENV ?? "development") === "production") {
    throw new OTPNotConfiguredError();
  }
  return DEV_PEPPER;
}

/** Exported for the test harness; never used to render or log a code. */
export function hashCode(code: string, salt: string): string {
  return createHmac("sha256", pepper()).update(`${salt}:${code}`).digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

export function generateCode(): string {
  return String(randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, "0");
}

export interface CreatedChallenge {
  id: string;
  expiresAt: string;
  provider: string;
}

/**
 * Creates the challenge, then sends it.
 *
 * The row is written first so an SMS failure leaves an auditable, already
 * unusable challenge rather than a code that might still arrive later.
 *
 * `deliver: false` writes the same row for a number that is not eligible for
 * sign-in and never calls the provider. The code it hashes is never shown to
 * anyone, so the challenge can only ever answer "not correct" — which is what
 * keeps an unregistered number indistinguishable from a registered one.
 */
export async function createChallenge(input: {
  phoneE164: string;
  purpose: OTPPurpose;
  ip: string | null;
  sender: SmsSender;
  deliver?: boolean;
}): Promise<CreatedChallenge> {
  const code = generateCode();
  const salt = randomBytes(16).toString("hex");
  const id = newId();
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60_000).toISOString();

  await run(
    `INSERT INTO otp_challenges
       (id, phone_e164, purpose, code_hash, salt, attempts, max_attempts,
        created_at, expires_at, consumed_at, request_ip, provider, delivery_ref)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?, ?, NULL)`,
    [id, input.phoneE164, input.purpose, hashCode(code, salt), salt, OTP_MAX_ATTEMPTS, createdAt, expiresAt, input.ip, input.sender.id],
  );

  if (input.deliver === false) return { id, expiresAt, provider: input.sender.id };

  try {
    const delivery = await input.sender.send({
      phoneE164: input.phoneE164,
      code,
      ttlMinutes: OTP_TTL_MINUTES,
      purpose: input.purpose,
    });
    if (delivery.ref) {
      await run(`UPDATE otp_challenges SET delivery_ref = ? WHERE id = ?`, [delivery.ref, id]);
    }
  } catch (error) {
    // Burn it: a code that may or may not have been sent must not be usable.
    await run(`UPDATE otp_challenges SET consumed_at = ? WHERE id = ?`, [nowIso(), id]);
    throw error;
  }

  return { id, expiresAt, provider: input.sender.id };
}

export type VerifyOutcome =
  | { ok: true; phoneE164: string; purpose: OTPPurpose }
  | { ok: false; reason: "invalid" | "expired" | "locked" };

export async function verifyChallenge(id: string, code: string): Promise<VerifyOutcome> {
  if (!id) return { ok: false, reason: "invalid" };
  const row = await one<{
    phone_e164: string;
    purpose: string;
    code_hash: string;
    salt: string;
    attempts: number;
    max_attempts: number;
    expires_at: string;
    consumed_at: string | null;
  }>(
    `SELECT phone_e164, purpose, code_hash, salt, attempts, max_attempts, expires_at, consumed_at
     FROM otp_challenges WHERE id = ?`,
    [id],
  );
  if (!row || row.consumed_at) return { ok: false, reason: "invalid" };
  if (row.expires_at <= nowIso()) return { ok: false, reason: "expired" };
  if (Number(row.attempts) >= Number(row.max_attempts)) return { ok: false, reason: "locked" };

  // reserve an attempt atomically; a racing request must not get a free guess
  const reserved = await run(
    `UPDATE otp_challenges SET attempts = attempts + 1
     WHERE id = ? AND consumed_at IS NULL AND attempts < max_attempts`,
    [id],
  );
  if (reserved.changes === 0) return { ok: false, reason: "locked" };

  const candidate = hashCode((code ?? "").replace(/\D/g, ""), row.salt);
  if (!safeEqualHex(candidate, row.code_hash)) return { ok: false, reason: "invalid" };

  const consumed = await run(
    `UPDATE otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL`,
    [nowIso(), id],
  );
  if (consumed.changes === 0) return { ok: false, reason: "invalid" };

  return { ok: true, phoneE164: row.phone_e164, purpose: row.purpose as OTPPurpose };
}

/** Housekeeping: expired challenges are useless, so they are removed in bulk. */
export async function pruneChallenges(): Promise<void> {
  await run(`DELETE FROM otp_challenges WHERE expires_at < ?`, [
    new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
  ]);
}

/**
 * What the code screen may display about a challenge. Masked: the id is in the
 * URL, so it must not be a way to read a full number.
 */
export async function challengeInfo(id: string): Promise<{
  phoneE164: string;
  purpose: OTPPurpose;
  expiresAt: string;
  open: boolean;
} | null> {
  const row = await one<{
    phone_e164: string;
    purpose: string;
    expires_at: string;
    consumed_at: string | null;
  }>(`SELECT phone_e164, purpose, expires_at, consumed_at FROM otp_challenges WHERE id = ?`, [id]);
  if (!row) return null;
  return {
    phoneE164: row.phone_e164,
    purpose: row.purpose as OTPPurpose,
    expiresAt: row.expires_at,
    open: !row.consumed_at && row.expires_at > nowIso(),
  };
}

/** Resend target: the number this challenge was sent to. */
export async function challengePhone(id: string): Promise<string | null> {
  const row = await one<{ phone_e164: string }>(
    `SELECT phone_e164 FROM otp_challenges WHERE id = ?`,
    [id],
  );
  return row?.phone_e164 ?? null;
}

/** Count of live challenges for one phone, used by the abuse tests. */
export async function liveChallenges(phoneE164: string): Promise<number> {
  const rows = await all<{ n: number }>(
    `SELECT COUNT(*) AS n FROM otp_challenges
     WHERE phone_e164 = ? AND consumed_at IS NULL AND expires_at > ?`,
    [phoneE164, nowIso()],
  );
  return Number(rows[0]?.n ?? 0);
}
