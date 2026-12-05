/**
 * Generates the PWA icon set into public/icons from the Ledger "L" master.
 *
 * Artwork: scripts/assets/l-logo.jpg — a gold ribbon "L" with a green edge and
 * one thin ledger rule on midnight navy.
 *
 * "any" icons are the master's square crop with rounded corners (transparent
 * outside the corner radius). "maskable" icons are full bleed, zoomed slightly
 * so the glyph keeps clear of the corners Android may cut away. The favicons
 * crop in on the glyph, because at 32 px the full square loses the mark in the
 * background.
 *
 * Rasterising uses sharp, which Next.js installs as its optional image
 * dependency. To regenerate after replacing the master:
 *
 *   node scripts/generate-pwa-icons.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const MASTER = new URL("./assets/l-logo.jpg", import.meta.url);
const OUT = new URL("../public/icons/", import.meta.url);

/** Same corner radius as the rest of the app's rounded surfaces. */
const CORNER = 0.22;
/** Maskable zoom: 1.12 keeps the glyph inside the 80% safe circle. */
const MASKABLE_ZOOM = 1.12;
/** Padding around the glyph in the tight favicon crop. */
const FAVICON_PADDING = 0.16;

const master = readFileSync(MASTER);

/** Bounding box of the drawn mark, so the favicon crop follows the artwork. */
async function glyphBox() {
  const { data, info } = await sharp(master)
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let minX = info.width;
  let minY = info.height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      if (data[y * info.width + x] <= 70) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY };
}

async function rounded(image, size) {
  const mask = Buffer.from(
    `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${size}" height="${size}" rx="${Math.round(size * CORNER)}" fill="#fff"/>` +
      `</svg>`,
  );
  return image
    .resize(size, size, { kernel: "lanczos3" })
    .composite([{ input: mask, blend: "dest-in" }])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function fullBleed(image, size) {
  return image.resize(size, size, { kernel: "lanczos3" }).png({ compressionLevel: 9 }).toBuffer();
}

const box = await glyphBox();
const side = Math.round(Math.max(box.maxX - box.minX, box.maxY - box.minY) * (1 + FAVICON_PADDING * 2));
const centreX = Math.round((box.minX + box.maxX) / 2);
const centreY = Math.round((box.minY + box.maxY) / 2);
const tightCrop = {
  left: Math.max(0, Math.min(1024 - side, centreX - Math.round(side / 2))),
  top: Math.max(0, Math.min(1024 - side, centreY - Math.round(side / 2))),
  width: side,
  height: side,
};

const base = sharp(master);
const maskableSide = Math.round(1024 / MASKABLE_ZOOM);
const maskableCrop = {
  left: Math.round((1024 - maskableSide) / 2),
  top: Math.round((1024 - maskableSide) / 2),
  width: maskableSide,
  height: maskableSide,
};

const targets = [
  // Installable PWA icons: Chrome Android requires a 192 and a 512 square.
  { file: "icon-192.png", size: 192, render: "rounded" },
  { file: "icon-512.png", size: 512, render: "rounded" },
  // Maskable: full bleed, glyph inside the safe circle.
  { file: "icon-maskable-192.png", size: 192, render: "maskable" },
  { file: "icon-maskable-512.png", size: 512, render: "maskable" },
  // iOS home screen (iOS masks the corners itself, so keep it opaque square).
  { file: "apple-touch-icon.png", size: 180, render: "apple" },
  // Browser tab / bookmark: crop in on the mark so it survives 32 px.
  { file: "favicon-48.png", size: 48, render: "favicon" },
  { file: "favicon-32.png", size: 32, render: "favicon" },
];

mkdirSync(OUT, { recursive: true });
for (const { file, size, render } of targets) {
  let png;
  if (render === "maskable") {
    png = await fullBleed(sharp(master).extract(maskableCrop), size);
  } else if (render === "favicon") {
    png = await rounded(sharp(master).extract(tightCrop), size);
  } else if (render === "apple") {
    png = await fullBleed(base.clone(), size);
  } else {
    png = await rounded(base.clone(), size);
  }
  writeFileSync(new URL(file, OUT), png);
  console.log(`${file} ${size}x${size} ${png.length} bytes`);
}
void base;
console.log(`glyph box ${JSON.stringify(box)} · favicon crop ${JSON.stringify(tightCrop)}`);
