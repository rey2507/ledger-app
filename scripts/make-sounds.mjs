/**
 * Writes the two saved-entry sounds as small WAV files.
 *
 * No encoder, no dependency, no licence question: this script generates the
 * PCM samples itself and writes a standard 16-bit mono WAV. Every browser this
 * app targets plays WAV. Run it only when the sounds need to change:
 *
 *   node scripts/make-sounds.mjs
 *
 * The public names stay stable, so a change of bytes needs the service-worker
 * cache name bumped in public/sw.js.
 */

import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RATE = 22050;
const LEVEL = 0.3;

/** A short attack, an exponential decay and a click-free tail. */
function envelope(seconds, duration) {
  const attack = Math.min(1, seconds / 0.004);
  const decay = Math.exp(-seconds * 9);
  const tail = Math.min(1, Math.max(0, (duration - seconds) / 0.02));
  return attack * decay * tail;
}

function addTone(samples, { start, duration, hz, gain = 1 }) {
  const from = Math.round(start * RATE);
  const count = Math.round(duration * RATE);
  for (let i = 0; i < count; i += 1) {
    const seconds = i / RATE;
    const wave =
      Math.sin(2 * Math.PI * hz * seconds) * 0.72 +
      Math.sin(2 * Math.PI * hz * 2 * seconds) * 0.16;
    const index = from + i;
    if (index < samples.length) {
      samples[index] += wave * gain * LEVEL * envelope(seconds, duration);
    }
  }
}

function toWav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    data.writeInt16LE(Math.round(clamped * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function render(duration, notes) {
  const samples = new Float64Array(Math.round(duration * RATE));
  for (const note of notes) addTone(samples, note);
  return toWav(samples);
}

// Money in: a rising two-note chime. Money out: one lower, softer note.
const sounds = {
  "money-in.wav": render(0.34, [
    { start: 0, duration: 0.12, hz: 740, gain: 1 },
    { start: 0.1, duration: 0.24, hz: 1108.73, gain: 0.85 },
  ]),
  "money-out.wav": render(0.26, [{ start: 0, duration: 0.24, hz: 392, gain: 0.9 }]),
};

const directory = join(process.cwd(), "public", "sounds");
mkdirSync(directory, { recursive: true });

for (const [name, bytes] of Object.entries(sounds)) {
  const path = join(directory, name);
  writeFileSync(path, bytes);
  console.log(`${name}  ${statSync(path).size} bytes`);
}
