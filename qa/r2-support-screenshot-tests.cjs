#!/usr/bin/env node
/**
 * Support screenshot storage, against Cloudflare's own local R2 emulator.
 *
 * This exercises `createR2Store` with a real Miniflare R2 bucket: actual
 * `put`, `get` and `delete` calls, actual bytes on the provider API. It is not
 * a production R2 deployment; production access rules still need a deployed
 * bucket to verify.
 *
 *   node qa/r2-support-screenshot-tests.cjs
 */
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const { ROOT } = require("./lib/ts-hook.cjs");
const { createR2Store, UnsafeEvidencePathError } = require(
  path.join(ROOT, "src/lib/attachments/store.ts"),
);

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(detail ? `${name} — ${detail}` : name);
}

async function main() {
  // Miniflare 5 exposes the v4 options through this converter. The options are
  // the same as a Worker with an R2 binding; the emulator is Cloudflare's own.
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: `export default { fetch() { return new Response("ok"); } }`,
      r2Buckets: ["FILES"],
    }),
  );
  const bucket = await mf.getR2Bucket("FILES");
  const store = createR2Store(bucket);
  const name = `${randomUUID()}.jpg`;
  const business = "biz-r2-check";
  const other = "biz-r2-other";
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

  check("the R2 adapter identifies itself", store.kind === "r2");

  await store.writeSupportScreenshot(business, name, bytes);
  const raw = await bucket.get(`${business}/support-reports/${name}`);
  check("the object is stored under the dedicated namespace", raw !== null);
  const stored = await store.readSupportScreenshot(business, name);
  check("the bytes survive the round trip", Buffer.from(bytes).equals(stored));

  let crossRead = false;
  try {
    await store.readSupportScreenshot(other, name);
  } catch {
    crossRead = true;
  }
  check("another business cannot read the object", crossRead);

  const unsafe = [
    ["traversal name", business, "../../secret.jpg"],
    ["slash in name", business, "sub/dir.jpg"],
    ["bad business", "../other", name],
  ];
  for (const [label, owner, key] of unsafe) {
    let rejected = false;
    try {
      await store.writeSupportScreenshot(owner, key, bytes);
    } catch (error) {
      rejected = error instanceof UnsafeEvidencePathError;
    }
    check(`${label} is rejected before put`, rejected);
  }

  await store.deleteSupportScreenshot(business, name);
  check("delete removes the object", (await bucket.get(`${business}/support-reports/${name}`)) === null);
  let secondDelete = false;
  try {
    await store.deleteSupportScreenshot(business, name);
  } catch {
    secondDelete = true;
  }
  check("deleting a missing object is safe", !secondDelete);

  await mf.dispose();

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.log(`  ${failure}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
