import "server-only";

import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./credential-policy";

/** Kept for callers and tooling that ask this module for the policy bounds. */
export { PASSWORD_MAX_LENGTH as MAX_PASSWORD_LENGTH, PASSWORD_MIN_LENGTH as MIN_PASSWORD_LENGTH };
export { validatePassword } from "./credential-policy";
export type { PasswordProblem } from "./credential-policy";

/**
 * Password storage.
 *
 * scrypt with a per-user random salt. The encoded form carries its own
 * parameters so they can be raised later without invalidating existing hashes:
 *
 *   scrypt$N$r$p$saltBase64$hashBase64
 *
 * Verification is constant-time and never throws on a malformed record.
 */
const PARAMS = { N: 16384, r: 8, p: 1 } as const;
const KEY_LENGTH = 64;
const PREFIX = "scrypt";

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password.normalize("NFKC"), salt, KEY_LENGTH, { ...PARAMS });
  return [
    PREFIX,
    PARAMS.N,
    PARAMS.r,
    PARAMS.p,
    salt.toString("base64"),
    derived.toString("base64"),
  ].join("$");
}

/** Spends the same scrypt work when there is no stored hash, so timing cannot
 *  reveal whether an email exists. */
function burnPasswordTime(password: string): void {
  scryptSync(password.normalize("NFKC"), "khata-absent-account", KEY_LENGTH, { ...PARAMS });
}

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) {
    burnPasswordTime(password);
    return false;
  }
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== PREFIX) {
    burnPasswordTime(password);
    return false;
  }
  const [, n, r, p, saltB64, hashB64] = parts;
  const N = Number(n);
  const rValue = Number(r);
  const pValue = Number(p);
  if (!Number.isFinite(N) || !Number.isFinite(rValue) || !Number.isFinite(pValue)) return false;
  try {
    const salt = Buffer.from(saltB64, "base64");
    const expected = Buffer.from(hashB64, "base64");
    if (expected.length === 0 || salt.length === 0) return false;
    const derived = scryptSync(password.normalize("NFKC"), salt, expected.length, {
      N,
      r: rValue,
      p: pValue,
    });
    return expected.length === derived.length && timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const SYMBOLS = "!@#$%^&*?";

/**
 * A high-entropy password for the first account, which nobody chose.
 *
 * One position is a symbol, so a generated credential also meets the policy a
 * person would have to meet when they choose a new one.
 */
export function generatePassword(length = 20): string {
  const bytes = randomBytes(length + 1);
  let out = "";
  for (let index = 0; index < length; index += 1) {
    out += ALPHABET[bytes[index] % ALPHABET.length];
  }
  const position = bytes[length] % length;
  const symbol = SYMBOLS[bytes[0] % SYMBOLS.length];
  return `${out.slice(0, position)}${symbol}${out.slice(position + 1)}`;
}
