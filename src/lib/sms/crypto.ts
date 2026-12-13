/**
 * Small crypto helpers for device credentials.
 *
 * Pairing codes and device tokens are stored as SHA-256 hashes, never in clear.
 * A device token is `khsms.<deviceId>.<secret>`: the id selects the row and the
 * secret is compared against its hash in constant time, so a wrong token cannot
 * be used to probe which devices exist by timing.
 */

import "server-only";

const TOKEN_PREFIX = "khsms";

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

export function randomSecret(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  let binary = "";
  for (const byte of buffer) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Eight characters without 0/O/1/I, shown as XXXX-XXXX. */
export function randomPairingCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const buffer = new Uint8Array(8);
  crypto.getRandomValues(buffer);
  let code = "";
  for (const byte of buffer) code += alphabet[byte % alphabet.length];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function normalisePairingCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export async function hashPairingCode(value: string): Promise<string> {
  return sha256Hex(`pair:${normalisePairingCode(value)}`);
}

export function deviceToken(deviceId: string, secret: string): string {
  return `${TOKEN_PREFIX}.${deviceId}.${secret}`;
}

export function parseDeviceToken(
  header: string | null,
): { deviceId: string; secret: string } | null {
  if (!header) return null;
  const match = header.match(/^Bearer\s+khsms\.([0-9a-fA-F-]{36})\.([A-Za-z0-9_-]{16,})$/);
  if (!match) return null;
  return { deviceId: match[1], secret: match[2] };
}
