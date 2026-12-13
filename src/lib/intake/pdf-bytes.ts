/**
 * Low-level PDF bytes: objects, streams, strings and character maps.
 *
 * This module has no policy. It scans a file for `N 0 obj` bodies, decompresses
 * the streams it can, decodes PDF strings and reads the small value grammar an
 * object body uses. `document.ts` and `pdf-structured.ts` both build on it, so
 * there is one copy of the byte handling and one place to fix it.
 */
import "server-only";

export interface PdfStreamObject {
  number: number;
  /** The object body, with the stream data removed when there is one. */
  dict: string;
  /** Stream data, or null for an object that has no stream. */
  raw: string | null;
}

export function latin1(bytes: Uint8Array): string {
  let out = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    out += String.fromCharCode(...bytes.subarray(index, Math.min(index + chunk, bytes.length)));
  }
  return out;
}

export function bytesOf(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

export async function inflateZlib(data: Uint8Array): Promise<Uint8Array | null> {
  if (data.length === 0) return new Uint8Array();
  try {
    if (typeof DecompressionStream === "function") {
      const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Scans the file for object bodies.
 *
 * A PDF can hide objects inside an object stream, or list them out of order in
 * its cross-reference table. Scanning the body text finds all of them, which is
 * what a reader that must not trust a broken table needs. Objects inside an
 * object stream are added by `expandObjectStreams`.
 */
export function readPdfObjects(file: string): PdfStreamObject[] {
  const objects: PdfStreamObject[] = [];
  const pattern = /(\d+)\s+(\d+)\s+obj\b/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(file))) {
    const start = match.index + match[0].length;
    const end = file.indexOf("endobj", start);
    if (end < 0) break;
    const streamAt = file.indexOf("stream", start);
    if (streamAt > 0 && streamAt < end) {
      const dict = file.slice(start, streamAt);
      let dataStart = streamAt + "stream".length;
      if (file[dataStart] === "\r") dataStart += 1;
      if (file[dataStart] === "\n") dataStart += 1;
      const lengthMatch = dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
      let length = lengthMatch ? Number(lengthMatch[1]) : -1;
      if (length < 0) {
        const endStream = file.indexOf("endstream", dataStart);
        length = Math.max(0, (endStream < 0 ? end : endStream) - dataStart);
      }
      const raw = file.slice(dataStart, dataStart + length);
      objects.push({ number: Number(match[1]), dict, raw });
      pattern.lastIndex = Math.max(dataStart + length, pattern.lastIndex);
    } else {
      objects.push({ number: Number(match[1]), dict: file.slice(start, end), raw: null });
      pattern.lastIndex = end;
    }
  }
  return objects;
}

/* -------------------------------------------------------------------------- */
/* Strings and character maps                                                 */
/* -------------------------------------------------------------------------- */

export function hexToString(hex: string): string {
  const clean = hex.replace(/[^0-9a-f]/gi, "");
  if (clean.length <= 2) return String.fromCharCode(parseInt(clean || "0", 16));
  let out = "";
  for (let index = 0; index + 1 < clean.length; index += 2) {
    out += String.fromCharCode(parseInt(clean.slice(index, index + 2), 16));
  }
  // A four-hex-digit destination is one UTF-16 code unit; an eight-digit one is
  // a surrogate pair, which the pair of code units above already represents.
  return out;
}

export interface PdfCMap {
  map: Map<number, string>;
  twoByte: boolean;
}

export function parseCMap(text: string): PdfCMap {
  const map = new Map<number, string>();
  let twoByte = false;

  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      if (pair[1].length > 2) twoByte = true;
      map.set(parseInt(pair[1], 16), hexToString(pair[2]));
    }
  }

  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const entry of block[1].matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g,
    )) {
      const low = parseInt(entry[1], 16);
      const high = parseInt(entry[2], 16);
      if (entry[1].length > 2) twoByte = true;
      if (high < low || high - low > 4096) continue;
      if (entry[3]) {
        const base = hexToString(entry[3]);
        const prefix = base.slice(0, -1);
        const last = base.charCodeAt(base.length - 1);
        for (let code = low; code <= high; code += 1) {
          map.set(code, `${prefix}${String.fromCharCode(last + (code - low))}`);
        }
      } else if (entry[4]) {
        const destinations = [...entry[4].matchAll(/<([0-9a-fA-F]+)>/g)].map((hit) => hexToString(hit[1]));
        destinations.forEach((value, offset) => map.set(low + offset, value));
      }
    }
  }

  return { map, twoByte };
}

/** One text run, at the position the page drew it. */
export interface PdfTextRun {
  /** Left edge in points, from the left of the page. */
  x: number;
  /** Baseline in points, from the bottom of the page. */
  y: number;
  /** Type size in points, after any page scale. */
  size: number;
  text: string;
  /**
   * Advance width in points, from the font dictionary when it has one. Absent
   * means the width was estimated from the character count.
   */
  width?: number;
  /** True when `width` came from the font's own metrics. */
  measured?: boolean;
}

/** One page of positioned text, and the page number within this reading. */
export interface PdfPageRuns {
  page: number;
  runs: PdfTextRun[];
  /** Page width in points, after rotation, when the reader knows it. */
  width?: number;
  /** Page height in points, after rotation, when the reader knows it. */
  height?: number;
}

export function decodePdfLiteral(source: string, start: number): { value: string; next: number } {
  let depth = 1;
  let index = start + 1;
  let value = "";
  while (index < source.length) {
    const char = source[index];
    if (char === "\\") {
      const next = source[index + 1] ?? "";
      const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" };
      if (escapes[next]) {
        value += escapes[next];
        index += 2;
        continue;
      }
      if (/[0-7]/.test(next)) {
        const octal = source.slice(index + 1, index + 4).match(/^[0-7]{1,3}/)?.[0] ?? "";
        value += String.fromCharCode(parseInt(octal, 8));
        index += 1 + octal.length;
        continue;
      }
      if (next === "\n") {
        index += 2;
        continue;
      }
      value += next;
      index += 2;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") {
      depth -= 1;
      if (depth === 0) return { value, next: index + 1 };
    }
    value += char;
    index += 1;
  }
  return { value, next: index };
}

export function decodePdfHex(source: string, start: number): { value: string; next: number } {
  const end = source.indexOf(">", start);
  if (end < 0) return { value: "", next: source.length };
  return { value: hexToString(source.slice(start + 1, end)), next: end + 1 };
}

export function applyCMap(raw: string, cmap: PdfCMap | null): string {
  // A UTF-16 string is already text, whatever the font says.
  if (raw.startsWith("\u00fe\u00ff")) {
    let out = "";
    for (let index = 2; index + 1 < raw.length; index += 2) {
      out += String.fromCharCode((raw.charCodeAt(index) << 8) | raw.charCodeAt(index + 1));
    }
    return out;
  }
  if (!cmap || cmap.map.size === 0) return raw;

  let out = "";
  const width = cmap.twoByte ? 2 : 1;
  for (let index = 0; index < raw.length; index += width) {
    const code =
      width === 2
        ? (raw.charCodeAt(index) << 8) | raw.charCodeAt(index + 1)
        : raw.charCodeAt(index);
    const mapped = cmap.map.get(code);
    if (mapped !== undefined) out += mapped;
    else if (width === 1 && code >= 32) out += String.fromCharCode(code);
    else if (width === 2) out += " ";
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Object bodies                                                              */
/* -------------------------------------------------------------------------- */

export type PdfValue = number | string | { ref: number } | { name: string } | PdfValue[];

/** Reads one value from an object body, e.g. an array or a number. */
export function readPdfValue(source: string, index: number): { value: PdfValue; next: number } {
  while (index < source.length && /\s/.test(source[index])) index += 1;
  const char = source[index];

  if (char === "[") {
    const items: PdfValue[] = [];
    index += 1;
    while (index < source.length && source[index] !== "]") {
      const entry = readPdfValue(source, index);
      if (entry.next <= index) break;
      items.push(entry.value);
      index = entry.next;
    }
    return { value: items, next: index + 1 };
  }

  if (char === "<" && source[index + 1] === "<") {
    // A nested dictionary: keep its text so the caller can read it as a body.
    let depth = 0;
    const start = index;
    while (index < source.length) {
      if (source[index] === "<" && source[index + 1] === "<") {
        depth += 1;
        index += 2;
        continue;
      }
      if (source[index] === ">" && source[index + 1] === ">") {
        depth -= 1;
        index += 2;
        if (depth === 0) break;
        continue;
      }
      index += 1;
    }
    return { value: source.slice(start, index), next: index };
  }

  if (char === "<") {
    const hex = decodePdfHex(source, index);
    return { value: hex.value, next: hex.next };
  }

  if (char === "(") {
    const literal = decodePdfLiteral(source, index);
    return { value: literal.value, next: literal.next };
  }

  if (char === "/") {
    let end = index + 1;
    while (end < source.length && !/[\s()<>[\]{}/%]/.test(source[end])) end += 1;
    return { value: { name: source.slice(index + 1, end) }, next: end };
  }

  let end = index;
  while (end < source.length && !/[\s()<>[\]{}/%]/.test(source[end])) end += 1;
  const token = source.slice(index, end);
  if (end === index) return { value: 0, next: index + 1 };

  if (/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(token)) {
    // `12 0 R` is a reference to object 12.
    const rest = source.slice(end);
    const ref = rest.match(/^\s+(\d+)\s+R\b/);
    if (ref && Number.isInteger(Number(token))) {
      return { value: { ref: Number(token) }, next: end + ref[0].length };
    }
    return { value: Number(token), next: end };
  }

  return { value: { name: token }, next: end };
}

/** The value of `/Key` in an object body, already parsed. */
export function dictValue(dict: string, key: string): PdfValue | null {
  const pattern = new RegExp(`/${key}(?![A-Za-z0-9#_.+-])\\s*`);
  const match = pattern.exec(dict);
  if (!match) return null;
  const parsed = readPdfValue(dict, match.index + match[0].length);
  return parsed.value;
}

/** The text of `/Key ...` in an object body, useful for nested dictionaries. */
export function dictBody(dict: string, key: string): string | null {
  const value = dictValue(dict, key);
  return typeof value === "string" && value.startsWith("<<") ? value : null;
}

export function refNumber(value: PdfValue | null): number | null {
  return value && typeof value === "object" && !Array.isArray(value) && "ref" in value ? value.ref : null;
}

export function numberValue(value: PdfValue | null): number | null {
  return typeof value === "number" ? value : null;
}

export function numbersOf(value: PdfValue | null): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is number => typeof entry === "number");
}

/**
 * A file's objects, with object streams opened.
 *
 * Object streams carry the page tree and the fonts of most modern exports, so a
 * reader that skips them finds no pages at all. They are decompressed once, in
 * place, and their inner objects join the map.
 */
export class PdfDocument {
  readonly text: string;
  readonly objects: PdfStreamObject[];
  private readonly byNumber = new Map<number, PdfStreamObject>();
  private expanded = false;

  constructor(text: string) {
    this.text = text;
    this.objects = readPdfObjects(text);
    for (const object of this.objects) {
      if (!this.byNumber.has(object.number)) this.byNumber.set(object.number, object);
    }
  }

  get size(): number {
    return this.objects.length;
  }

  /** Every object the file holds, including those inside an object stream. */
  all(): PdfStreamObject[] {
    return [...this.byNumber.values()];
  }

  objectAt(number: number): PdfStreamObject | null {
    return this.byNumber.get(number) ?? null;
  }

  /** The body text of the object a value points at, or the value itself. */
  bodyOf(value: PdfValue | null): string | null {
    if (value === null) return null;
    if (typeof value === "string") return value;
    const ref = refNumber(value);
    if (ref !== null) return this.objectAt(ref)?.dict ?? null;
    return null;
  }

  /** Decompressed stream data of an object, or null. */
  async streamOf(number: number): Promise<string | null> {
    const object = this.objectAt(number);
    if (!object || object.raw === null) return null;
    if (/\/FlateDecode/.test(object.dict)) {
      const inflated = await inflateZlib(bytesOf(object.raw));
      return inflated ? latin1(inflated) : null;
    }
    if (/\/Filter/.test(object.dict)) return null;
    return object.raw;
  }

  /** Opens every `/Type /ObjStm` object once and adds the objects inside. */
  async expandObjectStreams(): Promise<void> {
    if (this.expanded) return;
    this.expanded = true;
    for (const object of [...this.objects]) {
      if (!/\/Type\s*\/ObjStm/.test(object.dict)) continue;
      const source = await this.streamOf(object.number);
      if (!source) continue;
      const count = numberValue(dictValue(object.dict, "N")) ?? 0;
      const first = numberValue(dictValue(object.dict, "First")) ?? 0;
      const header = source.slice(0, first).trim().split(/\s+/).map(Number);
      for (let index = 0; index + 1 < header.length && index / 2 < count; index += 2) {
        const number = header[index];
        const offset = header[index + 1];
        const nextOffset = index + 3 < header.length ? header[index + 3] : source.length - first;
        if (!Number.isFinite(number) || !Number.isFinite(offset)) continue;
        if (this.byNumber.has(number)) continue;
        const body = source.slice(first + offset, first + nextOffset).trim();
        this.byNumber.set(number, { number, dict: body, raw: null });
      }
    }
  }
}
