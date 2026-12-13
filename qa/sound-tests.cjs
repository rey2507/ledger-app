#!/usr/bin/env node
/**
 * Sound feedback tests.
 *
 * What the two saved-entry sounds may do, and what they must never do.
 *
 *   1. Direction: only money moving makes a sound. Transfers, bills and
 *      reversals are silent, so a correction never sounds like a payment.
 *   2. Default: sound is on until this browser says otherwise, and only the
 *      stored word "off" changes that. A missing or odd cookie stays on.
 *   3. One-shot key: the same entry cannot claim two plays.
 *   4. Assets: both files are small, mono, 16-bit WAV that every target browser
 *      can decode, and they exist where the player expects them.
 *   5. Service worker: both files are precached and the fetch handler is
 *      allowed to serve /sounds/ from cache. An older client that has neither
 *      still gets the file from the network.
 *
 *   node qa/sound-tests.cjs
 */

const fs = require("node:fs");
const path = require("node:path");
const { ROOT } = require("./lib/ts-hook.cjs");

const { isSoundDirection, isSoundOff, savedKey, soundFor } = require("@/lib/sound");

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(detail ? `${name} — ${detail}` : name);
}
function section(title) {
  console.log(`\n── ${title}`);
}

/* -------------------------------------------------------------------------- */
/* 1. Direction                                                               */
/* -------------------------------------------------------------------------- */

section("1. Only a movement of money makes a sound");

check("money_in makes the incoming sound", soundFor("money_in") === "in", String(soundFor("money_in")));
check("income makes the incoming sound", soundFor("income") === "in", String(soundFor("income")));
check("money_out makes the outgoing sound", soundFor("money_out") === "out", String(soundFor("money_out")));
check("expense makes the outgoing sound", soundFor("expense") === "out", String(soundFor("expense")));
check("a transfer is silent", soundFor("transfer") === null, String(soundFor("transfer")));
check("a credit sale is silent", soundFor("credit_sale") === null, String(soundFor("credit_sale")));
check("a credit purchase is silent", soundFor("credit_purchase") === null, String(soundFor("credit_purchase")));
check("a reversal is silent", soundFor("reversal") === null, String(soundFor("reversal")));
check("an unknown type is silent", soundFor("not_a_type") === null, String(soundFor("not_a_type")));

/* -------------------------------------------------------------------------- */
/* 2. Default                                                                 */
/* -------------------------------------------------------------------------- */

section("2. On until this browser says off");

check("a browser that never chose is on", isSoundOff(undefined) === false);
check("an empty cookie is on", isSoundOff("") === false);
check("the stored word off is off", isSoundOff("off") === true);
check("a stray value stays on", isSoundOff("maybe") === false);
check("case and padding do not matter", isSoundOff("  OFF ") === true);

check('"in" is a direction', isSoundDirection("in") === true);
check('"out" is a direction', isSoundDirection("out") === true);
check("an unknown flag is not a direction", isSoundDirection("neutral") === false);
check("an empty flag is not a direction", isSoundDirection("") === false);

/* -------------------------------------------------------------------------- */
/* 3. One key per entry                                                       */
/* -------------------------------------------------------------------------- */

section("3. One key per saved entry");

check("the same entry keeps one key", savedKey("tx-1", "in") === savedKey("tx-1", "in"));
check("two entries do not share a key", savedKey("tx-1", "in") !== savedKey("tx-2", "in"));
check("the direction is part of the key", savedKey("tx-1", "in") !== savedKey("tx-1", "out"));
check("the key names both parts", savedKey("tx-9", "out") === "tx-9:out");

/* -------------------------------------------------------------------------- */
/* 4. Assets                                                                  */
/* -------------------------------------------------------------------------- */

section("4. The two files");

function wav(name) {
  const file = path.join(ROOT, "public", "sounds", name);
  if (!fs.existsSync(file)) return null;
  const bytes = fs.readFileSync(file);
  return {
    bytes: bytes.length,
    riff: bytes.toString("ascii", 0, 4),
    wave: bytes.toString("ascii", 8, 12),
    format: bytes.readUInt16LE(20),
    channels: bytes.readUInt16LE(22),
    rate: bytes.readUInt32LE(24),
    bits: bytes.readUInt16LE(34),
    seconds: bytes.readUInt32LE(40) / (bytes.readUInt32LE(24) * 2),
  };
}

for (const [name, label] of [
  ["money-in.wav", "incoming"],
  ["money-out.wav", "outgoing"],
]) {
  const file = wav(name);
  check(`the ${label} sound exists`, file !== null, name);
  if (!file) continue;
  check(`the ${label} sound is a WAV`, file.riff === "RIFF" && file.wave === "WAVE", `${file.riff}/${file.wave}`);
  check(`the ${label} sound is PCM`, file.format === 1, String(file.format));
  check(`the ${label} sound is mono 16-bit`, file.channels === 1 && file.bits === 16, `${file.channels}ch/${file.bits}bit`);
  check(`the ${label} sound is short`, file.seconds <= 0.5, `${file.seconds.toFixed(2)}s`);
  check(`the ${label} sound is small`, file.bytes <= 60_000, `${file.bytes} bytes`);
}

/* -------------------------------------------------------------------------- */
/* 5. Service worker                                                          */
/* -------------------------------------------------------------------------- */

section("5. The existing worker precaches the sounds");

const worker = fs.readFileSync(path.join(ROOT, "public", "sw.js"), "utf8");
check("the incoming sound is precached", worker.includes('"/sounds/money-in.wav"'));
check("the outgoing sound is precached", worker.includes('"/sounds/money-out.wav"'));
check("the fetch handler may serve /sounds/", worker.includes('startsWith("/sounds/")'));
check(
  "the worker still refuses documents and API responses",
  worker.includes('request.destination === "document"') && worker.includes('startsWith("/api/")'),
);

/* -------------------------------------------------------------------------- */

console.log("");
if (failures.length) {
  for (const failure of failures) console.log(`  FAIL  ${failure}`);
  console.log(`\n${passed} passed · ${failures.length} failed`);
  process.exitCode = 1;
} else {
  console.log(`${passed} passed · 0 failed`);
}
