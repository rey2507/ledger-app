#!/usr/bin/env node
/**
 * A tiny PDF writer for synthetic test statements.
 *
 * The geometry proof needs pages whose text sits at known coordinates, so the
 * correct answer is visible in the test, not guessed from the reader's output.
 * Building those pages here keeps every number reviewable, and no real bank
 * file is involved.
 *
 * This is a TEST helper. Nothing in `src/` imports it, and it never ships.
 *
 * Supported on purpose: the standard Helvetica metrics, absolute text
 * placement, TJ arrays, `/Widths` on the font dictionary, page rotation, crop
 * boxes, form XObjects, several content streams per page and a caller-supplied
 * object list for structural cases. No images, no fonts to embed, no
 * encryption.
 */
"use strict";

const zlib = require("node:zlib");

/** Helvetica advance for codes 32..126, in 1/1000 em. */
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** Width of one character at a font size, in points. */
function charWidth(char) {
  const code = char.charCodeAt(0);
  if (code >= 32 && code <= 126) return HELVETICA[code - 32] / 1000;
  return 0.5;
}

/** Width of a string at a font size, in points. Used to right-align a cell. */
function textWidth(text, size = 9) {
  let total = 0;
  for (const char of text) total += charWidth(char);
  return total * size;
}

function escapeText(value) {
  return String(value).replace(/[\\()]/g, (char) => `\\${char}`);
}

/** `BT … Tm (text) Tj ET` at an absolute position. */
function textAt(x, y, size, value, font = "F1") {
  return `BT /${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${escapeText(value)}) Tj ET`;
}

/** A cell whose right edge is at `right`, the way a bank aligns money. */
function textRightAt(right, y, size, value, font = "F1") {
  return textAt(right - textWidth(value, size), y, size, value, font);
}

/** A string drawn as a TJ array, to exercise kerning-adjusted runs. */
function textArrayAt(x, y, size, value, font = "F1") {
  const parts = [...value].map((char) => `(${escapeText(char)})`);
  return `BT /${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm [${parts.join(" -20 ")}] TJ ET`;
}

/** The `/Widths` array for codes 32..126, from the same table the writer uses. */
function widthsArray() {
  return `[${HELVETICA.join(" ")}]`;
}

/** A font dictionary. `widths: false` leaves the widths to the reader's table. */
function fontDict({ widths = true, baseFont = "Helvetica" } = {}) {
  if (!widths) return `<< /Type /Font /Subtype /Type1 /BaseFont /${baseFont} /Encoding /WinAnsiEncoding >>`;
  return (
    `<< /Type /Font /Subtype /Type1 /BaseFont /${baseFont} /Encoding /WinAnsiEncoding ` +
    `/FirstChar 32 /LastChar 126 /Widths ${widthsArray()} ` +
    `/FontDescriptor << /Type /FontDescriptor /FontName /${baseFont} /MissingWidth 500 >> >>`
  );
}

/** A content stream object body. */
function streamObject(dict, content, compress) {
  const source = Buffer.from(content, "latin1");
  const data = compress ? zlib.deflateSync(source) : source;
  const filter = compress ? " /Filter /FlateDecode" : "";
  return {
    dict: `<< ${dict} /Length ${data.length}${filter} >>`,
    stream: data,
  };
}

function serialize(objects, options = {}) {
  const chunks = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  let offset = chunks[0].length;
  const offsets = [];

  objects.forEach((object, index) => {
    offsets.push(offset);
    const body = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, "latin1"),
      Buffer.from(object.dict, "latin1"),
      Buffer.from("\n", "latin1"),
      object.stream ? Buffer.concat([Buffer.from("stream\n", "latin1"), object.stream, Buffer.from("\nendstream", "latin1")]) : Buffer.alloc(0),
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    chunks.push(body);
    offset += body.length;
  });

  const xrefAt = offset;
  const xref = [
    "xref",
    `0 ${objects.length + 1}`,
    "0000000000 65535 f ",
    ...offsets.map((value) => `${String(value).padStart(10, "0")} 00000 n `),
    "trailer",
    `<< /Size ${objects.length + 1} /Root ${options.root ?? 1} 0 R >>`,
    "startxref",
    String(xrefAt),
    "%%EOF",
    "",
  ].join("\n");
  chunks.push(Buffer.from(xref, "latin1"));
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * Builds a PDF from a flat object list.
 *
 * `objects[index]` is object number `index + 1`. Pass `{ dict }` for a plain
 * object, or `{ dict, stream }` for a stream. The caller controls the page tree,
 * the resources and every page attribute, which is how the structural fixtures
 * are built.
 */
function buildCustomPdf(objects, options = {}) {
  return serialize(objects, options);
}

/**
 * Builds a simple statement PDF.
 *
 * `pages` is a list of content strings, or `{ content, rotate, cropBox }`.
 * `options.widths` puts a real `/Widths` array on the font; `options.compress`
 * deflates the streams.
 */
function buildPdf(pages, options = {}) {
  const compress = options.compress === true;
  const width = options.width ?? 595;
  const height = options.height ?? 842;
  const withWidths = options.widths === true;

  const pageIds = pages.map((_, index) => 3 + index * 2);
  const contentIds = pages.map((_, index) => 4 + index * 2);
  const fontId = 3 + pages.length * 2;

  const objects = [];
  const put = (id, body) => {
    objects[id - 1] = typeof body === "object" && body.stream ? body : { dict: String(body) };
  };

  put(1, "<< /Type /Catalog /Pages 2 0 R >>");
  put(
    2,
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`,
  );

  pages.forEach((entry, index) => {
    const page = typeof entry === "string" ? { content: entry } : entry;
    const media = page.mediaBox ?? [0, 0, width, height];
    const crop = page.cropBox ? ` /CropBox [${page.cropBox.join(" ")}]` : "";
    const rotate = page.rotate ? ` /Rotate ${page.rotate}` : "";
    put(
      pageIds[index],
      `<< /Type /Page /Parent 2 0 R /MediaBox [${media.join(" ")}]${crop}${rotate} ` +
        `/Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentIds[index]} 0 R >>`,
    );
    put(contentIds[index], streamObject("", page.content, compress));
  });

  put(fontId, fontDict({ widths: withWidths }));

  return serialize(objects);
}

module.exports = {
  buildPdf,
  buildCustomPdf,
  streamObject,
  fontDict,
  widthsArray,
  textAt,
  textRightAt,
  textArrayAt,
  textWidth,
  charWidth,
  escapeText,
  HELVETICA,
};
