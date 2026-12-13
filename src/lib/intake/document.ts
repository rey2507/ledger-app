/**
 * Document acquisition.
 *
 * Everything here turns a file the person chose into plain text for the same
 * extraction pipeline the typed path uses. There is no second parser and no
 * second posting rule: a PDF invoice, a WhatsApp export and a typed sentence
 * all become candidates, then drafts, then one confirmation.
 *
 * The PDF reader is deliberately dependency-free and conservative. It reads the
 * text layer of an unencrypted PDF — the way an invoice exported from billing
 * software is built — and says so when it cannot: a scan has no text layer, and
 * pretending otherwise would mean inventing an amount.
 *
 * Encryption, scanned pages and exotic filters are reported as failures, not
 * worked around. Images are read on the device (see components/intake), because
 * a server-side OCR engine would need a provider key this build does not have.
 */
import "server-only";

import { readZipEntry } from "../files/zip";
import {
  PdfDocument,
  type PdfCMap,
  type PdfPageRuns,
  type PdfTextRun,
  applyCMap,
  decodePdfHex,
  decodePdfLiteral,
  inflateZlib,
  latin1,
  parseCMap,
  readPdfObjects,
} from "./pdf-bytes";
import { readStructuredPdf } from "./pdf-structured";

export type IntakeFileKind = "pdf" | "image" | "text" | "spreadsheet" | "archive" | "unknown";

export type DocumentFailure =
  | "empty_file"
  | "too_large"
  | "unsupported"
  | "encrypted_pdf"
  | "corrupt_pdf"
  | "no_text"
  | "no_conversation"
  | "image_needs_reading"
  | "scanned_pdf"
  | "scanned_pdf_unreadable"
  | "use_statement_import";

export type DocumentWarning = "truncated" | "partial_pdf" | "media_skipped";

export interface DocumentText {
  ok: true;
  kind: IntakeFileKind;
  text: string;
  pages: number;
  chars: number;
  truncated: boolean;
  warnings: DocumentWarning[];
}

/** A page picture lifted out of a scanned PDF, for on-device OCR. */
export interface ScanPage {
  page: number;
  mime: string;
  /** A data URL: the page never has to be written to disk or storage. */
  dataUrl: string;
}

export interface ScanPayload {
  pages: number;
  images: ScanPage[];
  /** Page pictures in a format this build cannot decode (for example CCITT). */
  skipped: number;
}

export type DocumentResult =
  | DocumentText
  | { ok: false; kind: IntakeFileKind; reason: DocumentFailure; scan?: ScanPayload };

/** 6 MB is far above a phone photo of an invoice and far below a bad request. */
export const MAX_DOCUMENT_BYTES = 6 * 1024 * 1024;
/** Extraction reads this much; the rest is reported as truncated, never guessed. */
export const MAX_DOCUMENT_CHARS = 20_000;

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

/** File type from bytes first: a renamed scan is still a scan. */
export function detectFileKind(filename: string, bytes: Uint8Array): IntakeFileKind {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return "pdf"; // %PDF
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return "image"; // PNG
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image"; // JPEG
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image"; // WEBP
  }
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    return /\.xlsx$/i.test(filename) ? "spreadsheet" : "archive";
  }
  if (/\.(?:csv|tsv|xlsx)$/i.test(filename)) return "spreadsheet";
  if (/\.(?:txt|text|md)$/i.test(filename)) return "text";

  // A text file without a useful extension: decodable UTF-8 with no NUL bytes.
  const sample = bytes.subarray(0, 512);
  if (!sample.includes(0)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(sample);
      return "text";
    } catch {
      return "unknown";
    }
  }
  return "unknown";
}

/* -------------------------------------------------------------------------- */
/* PDF                                                                        */
/* -------------------------------------------------------------------------- */

type PdfToken = number | string | { name: string } | PdfToken[];

function parseContentStream(content: string, cmapFor: (font: string) => PdfCMap | null): PdfTextRun[] {
  const runs: PdfTextRun[] = [];
  let x = 0;
  let y = 0;
  let size = 12;
  let leading = 0;
  let font = "";
  let stack: PdfToken[] = [];
  const arrays: PdfToken[][] = [];

  const push = (token: PdfToken) => {
    if (arrays.length > 0) arrays[arrays.length - 1].push(token);
    else stack.push(token);
  };

  const show = (text: string) => {
    const value = applyCMap(text, cmapFor(font)).replace(/\u0000/g, "");
    if (!value.trim()) return;
    runs.push({ x, y, size, text: value });
    // A content stream that shows several strings without repositioning still
    // reads left to right; approximate the advance so gaps become spaces.
    x += value.length * size * 0.5;
  };

  let index = 0;
  while (index < content.length) {
    const char = content[index];
    if (char === "%") {
      const end = content.indexOf("\n", index);
      index = end < 0 ? content.length : end + 1;
      continue;
    }
    if (char === "(") {
      const literal = decodePdfLiteral(content, index);
      push(literal.value);
      index = literal.next;
      continue;
    }
    if (char === "<" && content[index + 1] === "<") {
      // Inline dictionary (marked content). Skip to its end.
      const end = content.indexOf(">>", index);
      index = end < 0 ? content.length : end + 2;
      continue;
    }
    if (char === "<") {
      const hex = decodePdfHex(content, index);
      push(hex.value);
      index = hex.next;
      continue;
    }
    if (char === "[") {
      arrays.push([]);
      index += 1;
      continue;
    }
    if (char === "]") {
      const array = arrays.pop() ?? [];
      push(array);
      index += 1;
      continue;
    }
    if (char === "/") {
      let end = index + 1;
      while (end < content.length && !/[\s()<>[\]{}/%]/.test(content[end])) end += 1;
      push({ name: content.slice(index + 1, end) });
      index = end;
      continue;
    }
    if (/[\s]/.test(char)) {
      index += 1;
      continue;
    }
    if (/[{}]/.test(char)) {
      index += 1;
      continue;
    }

    let end = index;
    while (end < content.length && !/[\s()<>[\]{}/%]/.test(content[end])) end += 1;
    const token = content.slice(index, end);
    index = end > index ? end : index + 1;

    if (/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(token)) {
      push(Number(token));
      continue;
    }

    const numbers = stack.filter((entry): entry is number => typeof entry === "number");
    const strings = stack.filter((entry): entry is string => typeof entry === "string");

    switch (token) {
      case "Tf": {
        const name = stack.find((entry): entry is { name: string } => typeof entry === "object" && !Array.isArray(entry) && "name" in entry);
        if (name) font = name.name;
        if (numbers.length > 0) size = numbers[numbers.length - 1] || 12;
        break;
      }
      case "Td":
      case "TD":
        if (numbers.length >= 2) {
          x += numbers[0];
          y += numbers[1];
          if (token === "TD") leading = -numbers[1];
        }
        break;
      case "Tm":
        if (numbers.length >= 6) {
          x = numbers[4];
          y = numbers[5];
        }
        break;
      case "T*":
        y -= leading;
        break;
      case "Tj":
        if (strings.length > 0) show(strings[strings.length - 1]);
        break;
      case "TJ": {
        const array = stack.find((entry): entry is PdfToken[] => Array.isArray(entry));
        if (array) show(array.filter((entry): entry is string => typeof entry === "string").join(""));
        break;
      }
      case "'":
        y -= leading || size;
        if (strings.length > 0) show(strings[strings.length - 1]);
        break;
      case '"':
        y -= leading || size;
        if (strings.length > 0) show(strings[strings.length - 1]);
        break;
      case "BT":
        x = 0;
        y = 0;
        break;
      default:
        break;
    }
    stack = [];
  }
  return runs;
}

function runsToText(runs: PdfTextRun[]): string {
  if (runs.length === 0) return "";
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: { y: number; size: number; runs: PdfTextRun[] }[] = [];

  for (const run of sorted) {
    const tolerance = Math.max(2, run.size * 0.35);
    const line = lines.find((entry) => Math.abs(entry.y - run.y) <= tolerance);
    if (line) line.runs.push(run);
    else lines.push({ y: run.y, size: run.size, runs: [run] });
  }

  return lines
    .sort((a, b) => b.y - a.y)
    .map((line) => {
      const parts = [...line.runs].sort((a, b) => a.x - b.x);
      let out = "";
      let cursor = Number.NEGATIVE_INFINITY;
      for (const part of parts) {
        const gap = part.x - cursor;
        if (out && gap > Math.max(1.5, line.size * 0.22)) out += " ";
        out += part.text;
        // A measured width is the font's own advance; without one the old
        // estimate keeps the text of a file that has no width table the same.
        cursor = part.x + (part.width ?? part.text.length * part.size * 0.5);
      }
      return out.replace(/[ \t]+/g, " ").trim();
    })
    .filter(Boolean)
    .join("\n");
}

export type { PdfPageRuns } from "./pdf-bytes";

type RunPages = {
  pages: PdfPageRuns[];
  partial: boolean;
};

async function pdfRunPages(bytes: Uint8Array): Promise<RunPages> {
  const file = latin1(bytes);
  if (/\/(?:Encrypt)\b/.test(file)) {
    throw Object.assign(new Error("encrypted"), { code: "encrypted_pdf" as const });
  }

  const document = new PdfDocument(file);
  // A file that only looks like a PDF has no objects to read at all. That is a
  // broken file, not a scan: a scan still has a page and an image stream.
  if (document.size === 0) {
    throw Object.assign(new Error("corrupt"), { code: "corrupt_pdf" as const });
  }

  // The page tree, the fonts and the page transforms when the file has them.
  // A file whose page tree cannot be read falls through to the stream reader
  // below, so no file that read before reads differently now.
  try {
    const structured = await readStructuredPdf(document);
    if (structured) {
      // A page with no visible text is not a page for this reading, which keeps
      // the page count and the `[Page N]` markers exactly as they were.
      const pages = structured.pages
        .filter((entry) => runsToText(entry.runs).trim())
        .map((entry, index) => ({ ...entry, page: index + 1 }));
      return { pages, partial: structured.partial };
    }
  } catch {
    // A malformed page tree is a partial read, not a failed document.
  }

  const objects = readPdfObjects(file);
  const byNumber = new Map(objects.map((entry) => [entry.number, entry]));

  // Font resource name → object, from every resource dictionary in the file.
  const fontObjects = new Map<string, number>();
  for (const match of file.matchAll(/\/Font\s*<<([\s\S]{0,4000}?)>>/g)) {
    for (const entry of match[1].matchAll(/\/([A-Za-z0-9#_.+-]+)\s+(\d+)\s+\d+\s+R/g)) {
      fontObjects.set(entry[1], Number(entry[2]));
    }
  }

  const cmaps = new Map<string, PdfCMap>();
  for (const [name, number] of fontObjects) {
    const font = byNumber.get(number);
    if (!font) continue;
    const toUnicode = font.dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/)?.[1];
    if (!toUnicode) continue;
    const cmapObject = byNumber.get(Number(toUnicode));
    if (!cmapObject) continue;
    let source = cmapObject.raw;
    if (source !== null && /\/FlateDecode/.test(cmapObject.dict)) {
      const inflated = await inflateZlib(Uint8Array.from(source, (char) => char.charCodeAt(0)));
      source = inflated ? latin1(inflated) : null;
    }
    if (source) cmaps.set(name, parseCMap(source));
  }

  const pages: PdfPageRuns[] = [];
  let partial = false;

  for (const object of objects) {
    if (object.raw === null) continue;
    // Font programs, images and metadata are skipped without being decoded.
    if (/\/Subtype\s*\/Image|\/Type\s*\/(?:Font|XObject|ObjStm|Metadata)/.test(object.dict)) continue;

    let content = object.raw;
    if (/\/FlateDecode/.test(object.dict)) {
      const inflated = await inflateZlib(Uint8Array.from(object.raw, (char) => char.charCodeAt(0)));
      if (!inflated) {
        partial = true;
        continue;
      }
      content = latin1(inflated);
    } else if (/\/Filter/.test(object.dict)) {
      // ASCII85/LZW and friends are rare in invoices and not decoded here; the
      // page is reported as partially read rather than silently dropped.
      partial = true;
      continue;
    }

    // The test for text operators happens after inflation: a compressed
    // content stream contains no readable "BT" until it is decoded.
    if (!/BT/.test(content) || !/(?:Tj|TJ)\b/.test(content)) continue;
    const runs = parseContentStream(content, (name) => cmaps.get(name) ?? null);
    // A stream with no visible text is not a page for this reading, which keeps
    // the page numbering of `pdfToText` exactly as it was.
    if (runsToText(runs).trim()) {
      pages.push({ page: pages.length + 1, runs });
    }
  }

  return { pages, partial };
}

/**
 * Text of a PDF, one paragraph per page that holds text.
 *
 * The output is unchanged from before the geometry work: the same body, the
 * same `[Page N]` markers and the same page count.
 */
async function pdfToText(bytes: Uint8Array): Promise<{ text: string; pages: number; partial: boolean }> {
  const { pages, partial } = await pdfRunPages(bytes);
  // Page markers are kept so a multi-page invoice stays a sequence of pages when
  // it is read: line items on page 2 are not silently welded onto page 1, and
  // the review can say which page a candidate came from.
  const body = pages
    .map((entry) => `[Page ${entry.page}]\n${runsToText(entry.runs)}`)
    .join("\n\n");
  return { text: body, pages: pages.length, partial };
}

/**
 * The positioned text runs of a PDF, page by page.
 *
 * This is the Phase 0 seam for a table reader. It parses exactly as `pdfToText`
 * does, but every run keeps the `x`, `y` and font size it was drawn at. It does
 * not build a row, a receipt or a transaction; it reports only what the page
 * says and where it says it.
 *
 * It throws the same typed errors as the text reader: `encrypted_pdf` and
 * `corrupt_pdf`.
 */
export async function pdfToRuns(bytes: Uint8Array): Promise<{
  pages: PdfPageRuns[];
  partial: boolean;
}> {
  if (bytes.length === 0) return { pages: [], partial: false };
  return pdfRunPages(bytes);
}

/* -------------------------------------------------------------------------- */
/* Scanned PDFs                                                               */
/* -------------------------------------------------------------------------- */

/** A 6 MB scan can hold more pages than a phone should OCR in one go. */
const MAX_SCAN_PAGES = 4;
const MAX_SCAN_BYTES = 1_250_000;
const MAX_SCAN_TOTAL = 3_500_000;

function intFromDict(dict: string, key: string): number | null {
  const match = dict.match(new RegExp(`/${key}\\s+(\\d+)`));
  return match ? Number(match[1]) : null;
}

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, Math.min(index + chunk, bytes.length)));
  }
  return btoa(binary);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A raw deflate stream of stored blocks, for environments without zlib. */
function storedDeflate(bytes: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  const size = 0xffff;
  const count = Math.max(1, Math.ceil(bytes.length / size));
  for (let block = 0; block < count; block += 1) {
    const start = block * size;
    const slice = bytes.subarray(start, Math.min(start + size, bytes.length));
    const header = new Uint8Array(5);
    header[0] = block === count - 1 ? 1 : 0;
    header[1] = slice.length & 0xff;
    header[2] = (slice.length >>> 8) & 0xff;
    header[3] = ~slice.length & 0xff;
    header[4] = (~slice.length >>> 8) & 0xff;
    blocks.push(header, slice);
  }
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const trailer = new Uint8Array([
    (b >>> 8) & 0xff, b & 0xff, (a >>> 8) & 0xff, a & 0xff,
  ]);
  blocks.push(trailer);
  const total = blocks.reduce((sum, block) => sum + block.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const block of blocks) {
    out.set(block, offset);
    offset += block.length;
  }
  return out;
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === "function") {
    try {
      const stream = new Blob([bytes as BlobPart])
        .stream()
        .pipeThrough(new CompressionStream("deflate"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      // fall through
    }
  }
  return storedDeflate(bytes);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let index = 0; index < 4; index += 1) out[4 + index] = type.charCodeAt(index);
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput));
  return out;
}

/**
 * Encodes a raw 8-bit grey or RGB bitmap as PNG.
 *
 * Scans are frequently stored as Flate-compressed raw samples rather than JPEG.
 * A browser cannot display those bytes, so they are wrapped in the simplest
 * container it can: PNG with filter 0 on every row. No resampling, no loss.
 */
async function encodePng(
  width: number,
  height: number,
  channels: 1 | 3,
  pixels: Uint8Array,
): Promise<Uint8Array> {
  const rowLength = width * channels;
  const raw = new Uint8Array((rowLength + 1) * height);
  for (let row = 0; row < height; row += 1) {
    raw[row * (rowLength + 1)] = 0;
    raw.set(pixels.subarray(row * rowLength, (row + 1) * rowLength), row * (rowLength + 1) + 1);
  }
  const idat = await deflate(raw);

  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8; // bit depth
  header[9] = channels === 3 ? 2 : 0; // colour type: truecolour / greyscale
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  const chunks = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array()),
  ];
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Lifts the page pictures out of a scanned PDF.
 *
 * Only the two encodings a phone scan actually produces are decoded: JPEG
 * (DCTDecode) and Flate-compressed raw grey/RGB. Anything else — JPEG 2000,
 * CCITT fax, predicted samples — is counted as skipped so the screen can say
 * "part of this PDF could not be read" instead of presenting an empty invoice.
 * Text is never invented from a page the build cannot decode.
 */
export async function readPdfScan(bytes: Uint8Array): Promise<ScanPayload> {
  const file = latin1(bytes);
  const pageCount = Math.max(1, (file.match(/\/Type\s*\/Page\b/g) ?? []).length);
  const objects = readPdfObjects(file).filter((object) =>
    object.raw !== null && /\/Subtype\s*\/Image/.test(object.dict),
  );

  const images: ScanPage[] = [];
  let skipped = 0;
  let total = 0;

  for (const object of objects) {
    if (object.raw === null) continue;
    if (images.length + skipped >= MAX_SCAN_PAGES) break;

    const filter = object.dict.match(/\/Filter\s*\/([A-Za-z0-9]+)/)?.[1] ?? "";
    const width = intFromDict(object.dict, "Width");
    const height = intFromDict(object.dict, "Height");

    if (filter === "DCTDecode" || filter === "DCT") {
      const data = Uint8Array.from(object.raw, (char) => char.charCodeAt(0));
      if (!data.length || total + data.length > MAX_SCAN_TOTAL) {
        skipped += 1;
        continue;
      }
      images.push({
        page: images.length + 1,
        mime: "image/jpeg",
        dataUrl: `data:image/jpeg;base64,${base64Of(data)}`,
      });
      total += data.length;
      continue;
    }

    const channels: 1 | 3 | 0 = /\/DeviceRGB/.test(object.dict)
      ? 3
      : /\/DeviceGray/.test(object.dict)
        ? 1
        : 0;
    const depth = intFromDict(object.dict, "BitsPerComponent") ?? 8;
    if (
      filter !== "FlateDecode" ||
      !width ||
      !height ||
      !channels ||
      depth !== 8 ||
      /\/DecodeParms/.test(object.dict)
    ) {
      skipped += 1;
      continue;
    }

    const compressed = Uint8Array.from(object.raw, (char) => char.charCodeAt(0));
    const raw = await inflateZlib(compressed);
    const needed = width * height * channels;
    if (!raw || raw.length < needed || needed > 12_000_000) {
      skipped += 1;
      continue;
    }

    const png = await encodePng(width, height, channels, raw.subarray(0, needed));
    if (png.length > MAX_SCAN_BYTES || total + png.length > MAX_SCAN_TOTAL) {
      skipped += 1;
      continue;
    }
    images.push({
      page: images.length + 1,
      mime: "image/png",
      dataUrl: `data:image/png;base64,${base64Of(png)}`,
    });
    total += png.length;
  }

  return { pages: pageCount, images, skipped };
}

/* -------------------------------------------------------------------------- */
/* WhatsApp exports                                                           */
/* -------------------------------------------------------------------------- */

function cleanChatExport(source: string): { text: string; messages: number; mediaSkipped: number } {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  let messages = 0;
  let mediaSkipped = 0;
  const kept: string[] = [];

  const system =
    /^(?:messages and calls are end-to-end encrypted|you joined using this group|.+ changed the subject|.+ changed this group|.+ added you|.+ pinned a message|.+ deleted this message|.+ left|.+ created group)/i;
  const media = /<media omitted>|image omitted|video omitted|sticker omitted|document omitted|audio omitted|GIF omitted/i;

  // Only the timestamp is removed here. The generic "anything before a dash"
  // strip used to eat real system text such as "end-to-end encrypted".
  const stripStamp = (line: string) =>
    line
      .replace(/^\[[^\]]+\]\s*/, "")
      .replace(/^\d{1,2}\/\d{1,2}\/\d{2,4},\s*[^-]{0,24}-\s*/, "");

  for (const line of text.split("\n")) {
    if (system.test(stripStamp(line))) continue;
    if (media.test(line)) {
      mediaSkipped += 1;
      const stripped = line.replace(media, "").trim();
      // A message that was only media (or media with no caption) is dropped.
      const afterSpeaker = stripStamp(stripped).replace(/^[^:]{1,40}:\s*/, "").trim();
      if (!afterSpeaker) continue;
      kept.push(stripped);
      messages += 1;
      continue;
    }
    if (/^(?:\[\d{1,2}\/\d{1,2}\/\d{2,4},| \d{1,2}\/\d{1,2}\/\d{2,4},|\d{1,2}\/\d{1,2}\/\d{2,4},\s*\d{1,2}:\d{2})/.test(line.trim())) {
      messages += 1;
    }
    kept.push(line);
  }
  return { text: kept.join("\n").trim(), messages, mediaSkipped };
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

function finish(text: string, kind: IntakeFileKind, pages: number, warnings: DocumentWarning[]): DocumentText {
  const trimmed = text.replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const truncated = trimmed.length > MAX_DOCUMENT_CHARS;
  return {
    ok: true,
    kind,
    text: truncated ? trimmed.slice(0, MAX_DOCUMENT_CHARS) : trimmed,
    pages,
    chars: Math.min(trimmed.length, MAX_DOCUMENT_CHARS),
    truncated,
    warnings: truncated ? [...warnings, "truncated"] : warnings,
  };
}

/**
 * Reads a chosen file into text.
 *
 * Images deliberately fail here: OCR runs on the device, where the picture
 * never has to leave the phone, and the resulting text is submitted through the
 * same text pipeline. A server-side OCR provider would need credentials this
 * build does not have.
 */
export async function readDocumentFile(
  bytes: Uint8Array,
  filename: string,
): Promise<DocumentResult> {
  const kind = detectFileKind(filename, bytes);
  if (bytes.length === 0) return { ok: false, kind, reason: "empty_file" };
  if (bytes.length > MAX_DOCUMENT_BYTES) return { ok: false, kind, reason: "too_large" };

  if (kind === "image") return { ok: false, kind, reason: "image_needs_reading" };
  if (kind === "spreadsheet") return { ok: false, kind, reason: "use_statement_import" };

  if (kind === "pdf") {
    try {
      const result = await pdfToText(bytes);
      if (result.text.trim().length < 10) {
        // No text layer means a scan. The page pictures are handed back so the
        // device can read them; the server never has an OCR engine or a key.
        const scan = await readPdfScan(bytes);
        if (scan.images.length > 0) {
          return { ok: false, kind, reason: "scanned_pdf", scan };
        }
        return {
          ok: false,
          kind,
          reason: scan.skipped > 0 ? "scanned_pdf_unreadable" : "no_text",
          scan,
        };
      }
      return finish(result.text, "pdf", result.pages, result.partial ? ["partial_pdf"] : []);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "encrypted_pdf") return { ok: false, kind, reason: "encrypted_pdf" };
      return { ok: false, kind, reason: "corrupt_pdf" };
    }
  }

  if (kind === "archive") {
    // A WhatsApp "export with media" is a ZIP whose conversation is _chat.txt.
    try {
      const entry = await readZipEntry(bytes, (name) => /(?:^|\/)_chat\.txt$/i.test(name));
      if (!entry) return { ok: false, kind, reason: "unsupported" };
      const source = new TextDecoder("utf-8").decode(entry.bytes);
      const chat = cleanChatExport(source);
      if (chat.messages === 0 || chat.text.trim().length < 10) {
        return { ok: false, kind, reason: "no_conversation" };
      }
      return finish(
        chat.text,
        "archive",
        1,
        chat.mediaSkipped > 0 ? ["media_skipped"] : [],
      );
    } catch {
      return { ok: false, kind, reason: "unsupported" };
    }
  }

  if (kind === "text") {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder("windows-1252").decode(bytes);
    }
    const chat = cleanChatExport(text);
    // An exported conversation is read message by message; a plain text file is
    // read as it is.
    const looksLikeChat = chat.messages > 1;
    const body = looksLikeChat ? chat.text : text;
    if (body.trim().length < 2) return { ok: false, kind, reason: "no_text" };
    return finish(
      body,
      "text",
      1,
      looksLikeChat && chat.mediaSkipped > 0 ? ["media_skipped"] : [],
    );
  }

  return { ok: false, kind, reason: "unsupported" };
}
