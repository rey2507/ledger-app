#!/usr/bin/env node
/**
 * Khata — container/host health probe.
 *
 * Used by the Docker HEALTHCHECK and by any process manager that wants a single
 * exit code. Node is always present in the image; curl may not be.
 *
 *   node scripts/healthcheck.mjs [url]
 */
const url = process.argv[2] ?? `http://127.0.0.1:${process.env.PORT ?? 3000}/api/health`;

try {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(4000),
  });
  const body = await response.text();
  if (!response.ok) {
    console.error(`unhealthy: HTTP ${response.status} ${body.slice(0, 400)}`);
    process.exit(1);
  }
  console.log(`ok: ${body.slice(0, 400)}`);
  process.exit(0);
} catch (error) {
  console.error(`unhealthy: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
