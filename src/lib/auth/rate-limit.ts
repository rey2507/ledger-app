/**
 * Sign-in and password-change throttling.
 *
 * A fixed window per email + address, held in the shared `auth_throttle` table.
 *
 * This used to be a `Map`. On a multi-instance deployment — and on Workers,
 * where every isolate has its own memory — a Map gives an attacker a fresh
 * budget per instance, which makes the lockout decorative. The counter now lives
 * in the database next to the OTP and pairing budgets, so one key has one budget
 * for the whole deployment.
 */
import "server-only";

import { clear, consume } from "./throttle";

const WINDOW_SECONDS = 10 * 60;
const MAX_ATTEMPTS = 10;

/**
 * Namespaced so a sign-in key can never collide with an OTP or pairing key that
 * happens to contain the same text (for example an email that looks like a
 * phone number).
 */
function rowKey(key: string): string {
  return `login:${key}`;
}

/** True when the attempt may proceed. Each allowed attempt is counted. */
export async function consumeLoginAttempt(key: string): Promise<boolean> {
  const gate = await consume(rowKey(key), MAX_ATTEMPTS, WINDOW_SECONDS);
  return gate.allowed;
}

/** Clears the budget after a successful attempt, so one success is not punished. */
export async function resetLoginAttempts(key: string): Promise<void> {
  await clear(rowKey(key));
}
