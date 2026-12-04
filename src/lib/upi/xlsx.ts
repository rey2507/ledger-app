/**
 * A minimal, dependency-free .xlsx reader.
 *
 * An .xlsx file is a ZIP of XML parts. Bank exports are one sheet with plain
 * cells, so this reads exactly that: the workbook's first sheet plus the shared
 * string table. Formulas are not evaluated (the cached value is used), styles
 * are ignored, and nothing is written back.
 *
 * Inflation uses the platform's `DecompressionStream` (workerd and Node both
 * provide it) and falls back to `node:zlib` only where that is missing.
 */

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

function archiveEntries(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const lowest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= lowest; offset -= 1) {
    if (view.getUint32(offset, true) === SIG_EOCD) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error("not an xlsx archive");

  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const entries: ZipEntry[] = [];
  const decoder = new TextDecoder();

  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== SIG_CENTRAL) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.push({ name, method, compressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "function") {
    const buffer = data.buffer.slice(
      data.byteOffset,
      data.byteOffset + data.byteLength,
    ) as ArrayBuffer;
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const loader = typeof process === "undefined" ? undefined : process.getBuiltinModule;
  const zlib = loader?.("node:zlib") as { inflateRawSync?: (input: Uint8Array) => Uint8Array } | undefined;
  if (!zlib?.inflateRawSync) throw new Error("this runtime cannot inflate an xlsx archive");
  return new Uint8Array(zlib.inflateRawSync(data));
}

async function entryBytes(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(entry.localOffset, true) !== SIG_LOCAL) {
    throw new Error("invalid xlsx entry");
  }
  const nameLength = view.getUint16(entry.localOffset + 26, true);
  const extraLength = view.getUint16(entry.localOffset + 28, true);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const data = bytes.subarray(start, start + entry.compressedSize);
  return entry.method === 0 ? data : inflateRaw(data);
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, "&");
}

function collectText(xml: string): string {
  let text = "";
  const pattern = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) text += match[1];
  return decodeXml(text);
}

function sharedStrings(xml: string): string[] {
  const values: string[] = [];
  const pattern = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) values.push(collectText(match[1]));
  return values;
}

function columnIndex(reference: string): number {
  const letters = /^([A-Z]+)/i.exec(reference)?.[1] ?? "";
  if (!letters) return -1;
  let index = 0;
  for (const char of letters.toUpperCase()) {
    index = index * 26 + (char.charCodeAt(0) - 64);
  }
  return index - 1;
}

function sheetRows(xml: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  const rowPattern = /<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rowMatch: RegExpExecArray | null;
  let rowIndex = 0;

  while ((rowMatch = rowPattern.exec(xml))) {
    const inner = rowMatch[1] ?? "";
    const cells: string[] = [];
    const cellPattern = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    let nextColumn = 0;

    while ((cellMatch = cellPattern.exec(inner))) {
      const attributes = cellMatch[1] ?? "";
      const body = cellMatch[2] ?? "";
      const reference = /\br="([^"]+)"/.exec(attributes)?.[1];
      const type = /\bt="([^"]+)"/.exec(attributes)?.[1];
      const column = reference ? columnIndex(reference) : nextColumn;
      if (column < 0) continue;

      let value = "";
      if (type === "inlineStr") {
        value = collectText(body);
      } else {
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
        value = type === "s" ? (shared[Number(raw)] ?? "") : decodeXml(raw);
      }

      cells[column] = value;
      nextColumn = column + 1;
    }

    rows[rowIndex] = cells;
    rowIndex += 1;
  }
  return rows;
}

/** Reads the first worksheet of an .xlsx file as rows of strings. */
export async function readXlsxRows(bytes: Uint8Array): Promise<string[][]> {
  const entries = archiveEntries(bytes);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));

  const sheetEntries = entries
    .filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name))
    .sort((a, b) => {
      const number = (name: string) => Number(/sheet(\d+)\.xml$/.exec(name)?.[1] ?? 0);
      return number(a.name) - number(b.name);
    });
  if (sheetEntries.length === 0) throw new Error("this workbook has no worksheet");

  const sheet = await entryBytes(bytes, sheetEntries[0]);
  const stringsEntry = byName.get("xl/sharedStrings.xml");
  const strings = stringsEntry
    ? sharedStrings(new TextDecoder().decode(await entryBytes(bytes, stringsEntry)))
    : [];

  return sheetRows(new TextDecoder().decode(sheet), strings);
}
