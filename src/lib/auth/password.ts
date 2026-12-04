import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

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

export const MIN_PASSWORD_LENGTH = 10;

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

/** A high-entropy password for the first account, which nobody chose. */
export function generatePassword(length = 20): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let index = 0; index < length; index += 1) {
    out += ALPHABET[bytes[index] % ALPHABET.length];
  }
  return out;
}
