import "server-only";

import { newId, nowIso, one, run } from "../db";
import { hashCode } from "./verification/otp";

/**
 * Recovery codes: the way back in when the SIM is gone.
 *
 * Ten single-use codes are generated when a phone-first account is created and
 * shown exactly once. Only an HMAC of each code is stored, so the list in the
 * database cannot be turned back into working codes.
 *
 * They are deliberately *not* a second password: each code can be used once,
 * only from the recovery flow, and using one always moves the account to a new
 * number and revokes every session.
 */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
const CODE_LENGTH = 8; // rendered as XXXX-XXXX
const CODE_COUNT = 10;

export function generateRecoveryCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += ALPHABET[byte % ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

export function normalizeRecoveryCode(input: string): string {
  return (input ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function hashRecoveryCode(code: string): string {
  return hashCode(normalizeRecoveryCode(code), "recovery-code");
}

/** Replaces any unused codes and returns the plaintext list, once. */
export async function issueRecoveryCodes(userId: string): Promise<string[]> {
  const at = nowIso();
  await run(`DELETE FROM recovery_codes WHERE user_id = ? AND used_at IS NULL`, [userId]);
  const codes = Array.from({ length: CODE_COUNT }, () => generateRecoveryCode());
  for (const code of codes) {
    await run(
      `INSERT INTO recovery_codes (id, user_id, code_hash, created_at, used_at)
       VALUES (?, ?, ?, ?, NULL)`,
      [newId(), userId, hashRecoveryCode(code), at],
    );
  }
  return codes;
}

/** Single use, atomic: two parallel attempts cannot both consume one code. */
export async function redeemRecoveryCode(userId: string, code: string): Promise<boolean> {
  const normalized = normalizeRecoveryCode(code);
  if (normalized.length !== CODE_LENGTH) return false;
  const row = await one<{ id: string }>(
    `SELECT id FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL`,
    [userId, hashRecoveryCode(normalized)],
  );
  if (!row) return false;
  const used = await run(`UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL`, [
    nowIso(),
    row.id,
  ]);
  return used.changes > 0;
}

export async function remainingRecoveryCodes(userId: string): Promise<number> {
  const row = await one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL`,
    [userId],
  );
  return Number(row?.n ?? 0);
}
