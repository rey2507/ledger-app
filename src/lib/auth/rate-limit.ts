/**
 * Sign-in throttling.
 *
 * A fixed window per email + address, held in memory. It is a speed bump, not a
 * distributed rate limiter: a multi-instance deployment needs a shared store.
 */
const WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 10;

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

function sweep(now: number): void {
  if (buckets.size < 500) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

/** True when the attempt may proceed. Each allowed attempt is counted. */
export function consumeLoginAttempt(key: string): boolean {
  const now = Date.now();
  sweep(now);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (bucket.count >= MAX_ATTEMPTS) return false;
  bucket.count += 1;
  return true;
}

export function resetLoginAttempts(key: string): void {
  buckets.delete(key);
}

/** Used by tests only; never exposed over HTTP. */
export function clearLoginAttempts(): void {
  buckets.clear();
}
