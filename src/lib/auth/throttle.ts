import "server-only";

import { one } from "../db";

/**
 * Fixed-window rate limits, stored in the database.
 *
 * The previous limiter kept a Map in memory. On Workers that is per-isolate, so
 * an attacker simply gets a new budget with every new instance — useless for
 * OTP abuse. These counters live in `auth_throttle`, so every request in every
 * isolate shares one budget.
 *
 * `consume` is a single atomic upsert that both resets an expired window and
 * increments the counter, so two concurrent requests cannot both read "9" and
 * both proceed as the tenth.
 */
export interface ThrottleResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

export async function consume(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<ThrottleResult> {
  const now = Date.now();
  const staleBefore = now - windowSeconds * 1000;

  const row = await one<{ count: number; window_start: number }>(
    `INSERT INTO auth_throttle (key, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN auth_throttle.window_start <= ? THEN 1 ELSE auth_throttle.count + 1 END,
       window_start = CASE WHEN auth_throttle.window_start <= ? THEN ? ELSE auth_throttle.window_start END
     RETURNING count, window_start`,
    [key, now, staleBefore, staleBefore, now],
  );

  const count = Number(row?.count ?? 1);
  const windowStart = Number(row?.window_start ?? now);
  return {
    allowed: count <= limit,
    count,
    retryAfterSeconds: Math.max(0, Math.ceil((windowStart + windowSeconds * 1000 - now) / 1000)),
  };
}

/** Clears a counter after a successful verification, so one success is not punished. */
export async function clear(key: string): Promise<void> {
  const { run } = await import("../db");
  await run(`DELETE FROM auth_throttle WHERE key = ?`, [key]);
}

export async function peek(key: string, windowSeconds: number): Promise<number> {
  const row = await one<{ count: number; window_start: number }>(
    `SELECT count, window_start FROM auth_throttle WHERE key = ?`,
    [key],
  );
  if (!row) return 0;
  if (Number(row.window_start) <= Date.now() - windowSeconds * 1000) return 0;
  return Number(row.count);
}
