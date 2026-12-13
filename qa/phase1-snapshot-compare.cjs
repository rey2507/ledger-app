#!/usr/bin/env node
/**
 * Compares two read-model snapshots from `phase1-snapshot.cjs`.
 * Exits non-zero on any difference, and prints the path of the first one.
 */
const fs = require("node:fs");

const [beforePath, afterPath] = process.argv.slice(2);
if (!beforePath || !afterPath) {
  console.error("Usage: node qa/phase1-snapshot-compare.cjs before.json after.json");
  process.exit(2);
}

const before = JSON.parse(fs.readFileSync(beforePath, "utf8"));
const after = JSON.parse(fs.readFileSync(afterPath, "utf8"));

let failures = 0;

function walk(a, b, path) {
  if (failures > 0) return;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      fail(path, "list vs value");
      return;
    }
    if (a.length !== b.length) {
      fail(path, `length ${a.length} → ${b.length}`);
      return;
    }
    for (let index = 0; index < a.length; index += 1) walk(a[index], b[index], `${path}[${index}]`);
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) walk(a[key], b[key], path ? `${path}.${key}` : key);
    return;
  }
  if (a !== b) fail(path, `${JSON.stringify(a)} → ${JSON.stringify(b)}`);
}

function fail(path, detail) {
  failures += 1;
  console.log(`  FAIL  ${path || "(root)"} — ${detail}`);
}

for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
  if (!(name in before) || !(name in after)) {
    fail(name, "model missing on one side");
    continue;
  }
  walk(before[name].rows, after[name].rows, name);
}

if (failures === 0) console.log("  PASS  every read model returns the same rows and figures");
process.exitCode = failures === 0 ? 0 : 1;
