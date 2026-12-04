/**
 * Generates the PWA icon set into public/icons.
 *
 * The repo has no image tooling (no ImageMagick, no Pillow), so the icons are
 * rasterised here with a tiny PNG encoder. Artwork: the Ledger mark — a white
 * ledger spine and rules on the brand green, with one accent rule.
 *
 * "any" icons are a rounded square on transparency; "maskable" icons are full
 * bleed so Android can apply its own mask, and the mark stays inside the 80%
 * safe circle.
 *
 * Run: node scripts/generate-pwa-icons.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const BRAND = [0x0f, 0x4a, 0x3f]; // --color-brand-solid
const PAPER = [0xf3, 0xf5, 0xf0]; // --color-paper
const WHITE = [0xff, 0xff, 0xff];
const ACCENT = [0xe9, 0xb3, 0x6a];

/** Normalised (0..1) mark geometry, shared by every size. */
const MARK = [
  // spine
  { x: 0.255, y: 0.245, w: 0.075, h: 0.51, r: 0.0375, color: WHITE },
  // rules
  { x: 0.395, y: 0.275, w: 0.345, h: 0.062, r: 0.031, color: WHITE },
  { x: 0.395, y: 0.469, w: 0.345, h: 0.062, r: 0.031, color: ACCENT },
  { x: 0.395, y: 0.663, w: 0.215, h: 0.062, r: 0.031, color: WHITE },
];

function insideRoundedRect(px, py, x, y, w, h, r) {
  if (px < x || px > x + w || py < y || py > y + h) return false;
  const radius = Math.min(r, w / 2, h / 2);
  const cx = Math.min(Math.max(px, x + radius), x + w - radius);
  const cy = Math.min(Math.max(py, y + radius), y + h - radius);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= radius * radius;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** Encodes straight RGBA pixels (row-major) as an 8-bit PNG. */
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.writeUInt8(8, 8); // bit depth
  ihdr.writeUInt8(6, 9); // colour type: truecolour + alpha
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter: none
    rgba.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Draws one icon. Samples at 4x and box-filters down, which is where the
 * anti-aliased edges come from.
 */
function render(size, { rounded, background, mark = MARK }) {
  const scale = 4;
  const samples = size * scale;
  const out = Buffer.alloc(size * size * 4);
  const accumulate = new Float64Array(4);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      accumulate.fill(0);
      let covered = 0;
      for (let sy = 0; sy < scale; sy += 1) {
        for (let sx = 0; sx < scale; sx += 1) {
          const px = (x * scale + sx + 0.5) / samples;
          const py = (y * scale + sy + 0.5) / samples;
          let pixel = null;
          if (!rounded || insideRoundedRect(px, py, 0, 0, 1, 1, 0.22)) pixel = background;
          for (const shape of mark) {
            if (insideRoundedRect(px, py, shape.x, shape.y, shape.w, shape.h, shape.r)) {
              pixel = shape.color;
            }
          }
          if (!pixel) continue;
          covered += 1;
          accumulate[0] += pixel[0];
          accumulate[1] += pixel[1];
          accumulate[2] += pixel[2];
        }
      }
      const offset = (y * size + x) * 4;
      if (covered === 0) {
        out[offset + 3] = 0;
        continue;
      }
      out[offset] = Math.round(accumulate[0] / covered);
      out[offset + 1] = Math.round(accumulate[1] / covered);
      out[offset + 2] = Math.round(accumulate[2] / covered);
      // Alpha from 4x4 sample coverage gives 17 levels of edge smoothing.
      out[offset + 3] = Math.round((covered / (scale * scale)) * 255);
    }
  }
  return encodePng(size, out);
}

const targets = [
  // Installable PWA icons: Chrome Android requires 192 and 512.
  { file: "icon-192.png", size: 192, rounded: true, background: BRAND },
  { file: "icon-512.png", size: 512, rounded: true, background: BRAND },
  // Maskable: full bleed, mark inside the safe circle.
  { file: "icon-maskable-192.png", size: 192, rounded: false, background: BRAND },
  { file: "icon-maskable-512.png", size: 512, rounded: false, background: BRAND },
  // iOS home screen (iOS masks the corners itself, so keep it opaque square).
  { file: "apple-touch-icon.png", size: 180, rounded: false, background: BRAND },
  // Browser tab / bookmark.
  { file: "favicon-48.png", size: 48, rounded: true, background: BRAND },
  { file: "favicon-32.png", size: 32, rounded: true, background: BRAND },
];

// The paper-coloured variant is used as the splash background reference only;
// generating it here keeps the palette in one place.
void PAPER;

const directory = new URL("../public/icons/", import.meta.url);
mkdirSync(directory, { recursive: true });
for (const { file, size, rounded, background } of targets) {
  const png = render(size, { rounded, background });
  writeFileSync(new URL(file, directory), png);
  console.log(`${file} ${size}x${size} ${png.length} bytes`);
}
