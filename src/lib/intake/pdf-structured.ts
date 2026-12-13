/**
 * The structured PDF reader: pages, fonts and placed text.
 *
 * `document.ts` reads a PDF as a stream of text. This module reads the same file
 * as a document: it walks the page tree in its own order, applies the page
 * rotation and crop box, follows form XObjects, and measures each run with the
 * font's own glyph widths when the file gives them.
 *
 * It is still not an importer. It returns positioned text and a flag that says
 * when part of a page could not be read; it writes nothing and posts nothing.
 *
 * Anything this module cannot read is reported, never invented: a missing width
 * table falls back to a standard font, an unknown filter marks the page partial.
 */
import "server-only";

import {
  PdfDocument,
  type PdfCMap,
  type PdfPageRuns,
  type PdfStreamObject,
  type PdfTextRun,
  type PdfValue,
  applyCMap,
  decodePdfHex,
  decodePdfLiteral,
  dictValue,
  numbersOf,
  numberValue,
  parseCMap,
  readPdfValue,
  refNumber,
} from "./pdf-bytes";

/* -------------------------------------------------------------------------- */
/* Standard font metrics                                                      */
/* -------------------------------------------------------------------------- */

/** Codes 32..126, in 1/1000 em. */
const HELVETICA =
  "278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584";
const TIMES =
  "250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541";

function tableOf(encoded: string): number[] {
  return encoded.split(" ").map(Number);
}

const STANDARD: Record<string, number[]> = {
  helvetica: tableOf(HELVETICA),
  times: tableOf(TIMES),
};

/** A font's width table, in 1/1000 em, with the text mapping to go with it. */
interface FontInfo {
  twoByte: boolean;
  /** Widths indexed by code - first, or a code → width map for Type0 fonts. */
  first: number;
  widths: number[];
  wide: Map<number, number> | null;
  missing: number;
  cmap: PdfCMap | null;
  /** True when the numbers came from the file or a standard font metric. */
  measured: boolean;
  label: string;
}

const DEFAULT_FONT: FontInfo = {
  twoByte: false,
  first: 0,
  widths: [],
  wide: null,
  missing: 500,
  cmap: null,
  measured: false,
  label: "unknown",
};

/** A value that may be an indirect reference, read from the object it names. */
function resolved(document: PdfDocument, value: PdfValue | null): PdfValue | null {
  if (value && typeof value === "object" && !Array.isArray(value) && "ref" in value) {
    const body = document.objectAt(value.ref)?.dict;
    if (!body) return null;
    return readPdfValue(body.trim(), 0).value;
  }
  return value;
}

function standardTable(baseFont: string): number[] | null {
  const name = baseFont.replace(/^\//, "").toLowerCase().replace(/^[a-z]{6}\+/, "");
  if (/courier|mono/.test(name)) return Array.from({ length: 95 }, () => 600);
  if (/helvetica|arial|sans/.test(name)) return STANDARD.helvetica;
  if (/times|georgia|serif/.test(name)) return STANDARD.times;
  return null;
}

/** `/W [ 1 [ 500 600 ] 20 22 700 ]` → a code → width map. */
function readWideArray(value: PdfValue | null): Map<number, number> {
  const map = new Map<number, number>();
  if (!Array.isArray(value)) return map;
  let index = 0;
  while (index < value.length) {
    const first = value[index];
    if (typeof first !== "number") {
      index += 1;
      continue;
    }
    const next = value[index + 1];
    if (Array.isArray(next)) {
      next.forEach((width, offset) => {
        if (typeof width === "number") map.set(first + offset, width);
      });
      index += 2;
      continue;
    }
    const last = typeof next === "number" ? next : first;
    const width = typeof value[index + 2] === "number" ? (value[index + 2] as number) : 1000;
    for (let code = first; code <= last && code - first < 65536; code += 1) map.set(code, width);
    index += 3;
  }
  return map;
}

/* -------------------------------------------------------------------------- */
/* Geometry                                                                   */
/* -------------------------------------------------------------------------- */

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m × n`: the matrix that applies `n` first, then `m`. */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function translate(tx: number, ty: number): Matrix {
  return [1, 0, 0, 1, tx, ty];
}

function point(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/** A page box, and the rotation the viewer shows it at. */
interface PageBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  rotate: number;
}

/**
 * Moves a user-space point onto the page as the viewer shows it: origin at the
 * bottom-left of the rotated page, y up.
 */
function toDisplay(x: number, y: number, box: PageBox): { x: number; y: number } {
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  const px = x - box.x0;
  const py = y - box.y0;
  switch (box.rotate) {
    case 90:
      return { x: py, y: width - px };
    case 180:
      return { x: width - px, y: height - py };
    case 270:
      return { x: height - py, y: px };
    default:
      return { x: px, y: py };
  }
}

function displaySize(box: PageBox): { width: number; height: number } {
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  return box.rotate === 90 || box.rotate === 270 ? { width: height, height: width } : { width, height };
}

/* -------------------------------------------------------------------------- */
/* Content streams                                                            */
/* -------------------------------------------------------------------------- */

interface Resources {
  fonts: Map<string, number>;
  xobjects: Map<string, number>;
}

interface TextState {
  fontName: string;
  fontSize: number;
  leading: number;
  charSpace: number;
  wordSpace: number;
  hScale: number;
  rise: number;
}

function freshTextState(): TextState {
  return { fontName: "", fontSize: 12, leading: 0, charSpace: 0, wordSpace: 0, hScale: 100, rise: 0 };
}

const MAX_FORM_DEPTH = 6;

/** Reads `/Font << /F1 5 0 R >>` and `/XObject << /Fm1 8 0 R >>`. */
function resourcesFrom(document: PdfDocument, body: string | null): Resources {
  const fonts = new Map<string, number>();
  const xobjects = new Map<string, number>();
  if (!body) return { fonts, xobjects };

  const fontBody = document.bodyOf(dictValue(body, "Font"));
  if (fontBody) {
    for (const entry of fontBody.matchAll(/\/([A-Za-z0-9#_.+-]+)\s+(\d+)\s+\d+\s+R/g)) {
      fonts.set(entry[1], Number(entry[2]));
    }
  }
  const xobjectBody = document.bodyOf(dictValue(body, "XObject"));
  if (xobjectBody) {
    for (const entry of xobjectBody.matchAll(/\/([A-Za-z0-9#_.+-]+)\s+(\d+)\s+\d+\s+R/g)) {
      xobjects.set(entry[1], Number(entry[2]));
    }
  }
  return { fonts, xobjects };
}

class Interpreter {
  readonly runs: PdfTextRun[] = [];
  incomplete = false;
  /** Number of runs whose width came from font metrics. */
  measuredRuns = 0;

  private ctm: Matrix = IDENTITY;
  private tm: Matrix = IDENTITY;
  private tlm: Matrix = IDENTITY;
  private text: TextState = freshTextState();
  private stack: { ctm: Matrix; text: TextState }[] = [];
  private operands: PdfValue[] = [];
  private stringStack: string[] = [];
  private arrayStack: PdfValue[][] = [];
  private readonly fonts = new Map<number, FontInfo>();

  constructor(
    private readonly document: PdfDocument,
    private readonly resources: Resources,
    private readonly forms: Map<number, string>,
    private readonly cmaps: Map<number, PdfCMap>,
    private readonly depth = 0,
  ) {}

  /** Reads one content stream with the fonts and forms of one resource set. */
  run(content: string): void {
    let index = 0;
    while (index < content.length) {
      const char = content[index];

      if (char === "%") {
        const end = content.indexOf("\n", index);
        index = end < 0 ? content.length : end + 1;
        continue;
      }
      if (/\s/.test(char)) {
        index += 1;
        continue;
      }
      if (char === "(") {
        const literal = decodePdfLiteral(content, index);
        this.operand(literal.value);
        index = literal.next;
        continue;
      }
      if (char === "<" && content[index + 1] === "<") {
        // An inline dictionary before an operator carries no placement.
        const end = content.indexOf(">>", index);
        index = end < 0 ? content.length : end + 2;
        continue;
      }
      if (char === "<") {
        const hex = decodePdfHex(content, index);
        this.operand(hex.value);
        index = hex.next;
        continue;
      }
      if (char === "[") {
        this.arrayStack.push([]);
        index += 1;
        continue;
      }
      if (char === "]") {
        const array = this.arrayStack.pop() ?? [];
        this.operand(array);
        index += 1;
        continue;
      }
      if (char === "/") {
        let end = index + 1;
        while (end < content.length && !/[\s()<>[\]{}/%]/.test(content[end])) end += 1;
        this.operand({ name: content.slice(index + 1, end) });
        index = end;
        continue;
      }
      if (/[{}]/.test(char)) {
        index += 1;
        continue;
      }

      let end = index;
      while (end < content.length && !/[\s()<>[\]{}/%]/.test(content[end])) end += 1;
      if (end === index) {
        index += 1;
        continue;
      }
      const token = content.slice(index, end);
      index = end;

      if (/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(token)) {
        this.operand(Number(token));
        continue;
      }

      if (token === "BI") {
        // An inline image: skip its binary body so it is not read as text.
        index = skipInlineImage(content, index);
        this.operands = [];
        continue;
      }

      this.operator(token);
      this.operands = [];
    }
  }

  private operand(value: PdfValue): void {
    if (value === null) return;
    const array = this.arrayStack[this.arrayStack.length - 1];
    if (array) array.push(value);
    else this.operands.push(value);
  }

  private numbers(): number[] {
    return this.operands.filter((entry): entry is number => typeof entry === "number");
  }

  private strings(): string[] {
    return this.operands.filter((entry): entry is string => typeof entry === "string");
  }

  private nameOf(key = ""): string {
    const match = this.operands.find(
      (entry): entry is { name: string } => typeof entry === "object" && !Array.isArray(entry) && "name" in entry,
    );
    return match ? match.name : key;
  }

  private font(name: string): FontInfo {
    const reference = this.resources.fonts.get(name);
    if (reference === undefined) return DEFAULT_FONT;
    const cached = this.fonts.get(reference);
    if (cached) return cached;
    const info = this.readFont(reference);
    this.fonts.set(reference, info);
    return info;
  }

  private readFont(number: number): FontInfo {
    const object = this.document.objectAt(number);
    if (!object) return { ...DEFAULT_FONT, label: "missing" };
    const dict = object.dict;
    const type0 = /\/Subtype\s*\/Type0/.test(dict);
    const baseFont = (dict.match(/\/BaseFont\s*\/([A-Za-z0-9#_.+-]+)/)?.[1] ?? "unknown").replace(/^[A-Z]{6}\+/, "");
    const cmap = this.cmapFor(number);

    if (type0) {
      const descendants = resolved(this.document, dictValue(dict, "DescendantFonts"));
      const descendant =
        refNumber((Array.isArray(descendants) ? descendants[0] : descendants) as PdfValue | null);
      const child = descendant !== null ? this.document.objectAt(descendant) : null;
      const wide = child
        ? readWideArray(resolved(this.document, dictValue(child.dict, "W")))
        : new Map<number, number>();
      const missing = (child ? numberValue(resolved(this.document, dictValue(child.dict, "DW"))) : null) ?? 1000;
      return {
        twoByte: true,
        first: 0,
        widths: [],
        wide,
        missing,
        cmap,
        measured: wide.size > 0,
        label: baseFont,
      };
    }

    const first = numberValue(resolved(this.document, dictValue(dict, "FirstChar"))) ?? 0;
    const widths = numbersOf(resolved(this.document, dictValue(dict, "Widths")));
    const descriptor = this.document.bodyOf(dictValue(dict, "FontDescriptor"));
    const missing =
      (descriptor ? numberValue(resolved(this.document, dictValue(descriptor, "MissingWidth"))) : null) ??
      (widths.length > 0 ? widths[0] : null) ??
      500;

    if (widths.length > 0) {
      return { twoByte: false, first, widths, wide: null, missing, cmap, measured: true, label: baseFont };
    }

    const standard = standardTable(baseFont);
    return {
      twoByte: false,
      first: 32,
      widths: standard ?? [],
      wide: null,
      missing: standard ? 278 : missing,
      cmap,
      measured: standard !== null,
      label: baseFont,
    };
  }

  private cmapFor(number: number): PdfCMap | null {
    const object = this.document.objectAt(number);
    if (!object) return null;
    const toUnicode = refNumber(dictValue(object.dict, "ToUnicode"));
    if (toUnicode === null) return null;
    return this.cmaps.get(toUnicode) ?? null;
  }

  /** Width of one character code, in 1/1000 em. */
  private advanceWidth(font: FontInfo, code: number): number {
    if (font.wide) return font.wide.get(code) ?? font.missing;
    const index = code - font.first;
    if (index >= 0 && index < font.widths.length) return font.widths[index];
    return font.missing;
  }

  private codesOf(raw: string, font: FontInfo): number[] {
    const codes: number[] = [];
    const step = font.twoByte ? 2 : 1;
    for (let index = 0; index + step - 1 < raw.length; index += step) {
      codes.push(step === 2 ? (raw.charCodeAt(index) << 8) | raw.charCodeAt(index + 1) : raw.charCodeAt(index));
    }
    return codes;
  }

  /** Draws a string at the current text position and advances it. */
  private show(raw: string): void {
    const font = this.font(this.text.fontName);
    const text = applyCMap(raw, font.cmap).replace(/\u0000/g, "");
    if (!text.trim()) return;

    const ctm = this.ctm;
    const matrix = multiply(this.tm, ctm);
    const scale = Math.hypot(matrix[0], matrix[1]) || 1;
    const origin = point(matrix, 0, this.text.rise);

    let advance = 0;
    for (const code of this.codesOf(raw, font)) {
      advance += (this.advanceWidth(font, code) / 1000) * this.text.fontSize;
      advance += this.text.charSpace;
      if (!font.twoByte && code === 32) advance += this.text.wordSpace;
    }
    advance *= this.text.hScale / 100;

    this.runs.push({
      x: origin.x,
      y: origin.y,
      size: this.text.fontSize * scale,
      text,
      width: Math.abs(advance) * scale,
      measured: font.measured,
    });
    if (font.measured) this.measuredRuns += 1;

    this.tm = multiply(translate(advance, 0), this.tm);
  }

  private operator(token: string): void {
    const numbers = this.numbers();
    const strings = this.strings();

    switch (token) {
      case "q":
        this.stack.push({ ctm: this.ctm, text: { ...this.text } });
        return;
      case "Q": {
        const state = this.stack.pop();
        if (state) {
          this.ctm = state.ctm;
          this.text = state.text;
        }
        return;
      }
      case "cm":
        if (numbers.length >= 6) {
          this.ctm = multiply([numbers[0], numbers[1], numbers[2], numbers[3], numbers[4], numbers[5]], this.ctm);
        }
        return;
      case "BT":
        this.tm = IDENTITY;
        this.tlm = IDENTITY;
        return;
      case "ET":
        return;
      case "Tm":
        if (numbers.length >= 6) {
          this.tm = [numbers[0], numbers[1], numbers[2], numbers[3], numbers[4], numbers[5]];
          this.tlm = this.tm;
        }
        return;
      case "Td":
        if (numbers.length >= 2) {
          this.tlm = multiply(translate(numbers[0], numbers[1]), this.tlm);
          this.tm = this.tlm;
        }
        return;
      case "TD":
        if (numbers.length >= 2) {
          this.text.leading = -numbers[1];
          this.tlm = multiply(translate(numbers[0], numbers[1]), this.tlm);
          this.tm = this.tlm;
        }
        return;
      case "T*":
        this.tlm = multiply(translate(0, -this.text.leading), this.tlm);
        this.tm = this.tlm;
        return;
      case "TL":
        if (numbers.length > 0) this.text.leading = numbers[numbers.length - 1];
        return;
      case "Tf":
        this.text.fontName = this.nameOf();
        if (numbers.length > 0) this.text.fontSize = numbers[numbers.length - 1] || 12;
        return;
      case "Tc":
        if (numbers.length > 0) this.text.charSpace = numbers[0];
        return;
      case "Tw":
        if (numbers.length > 0) this.text.wordSpace = numbers[0];
        return;
      case "Tz":
        if (numbers.length > 0) this.text.hScale = numbers[0] || 100;
        return;
      case "Ts":
        if (numbers.length > 0) this.text.rise = numbers[0];
        return;
      case "Tj":
        if (strings.length > 0) this.show(strings[strings.length - 1]);
        return;
      case "TJ": {
        const array = this.operands.find((entry): entry is PdfValue[] => Array.isArray(entry));
        if (!array) return;
        for (const entry of array) {
          if (typeof entry === "string") {
            this.show(entry);
          } else if (typeof entry === "number") {
            // A TJ adjustment moves the pen, not the glyphs already drawn.
            const advance = (-entry / 1000) * this.text.fontSize * (this.text.hScale / 100);
            this.tm = multiply(translate(advance, 0), this.tm);
          }
        }
        return;
      }
      case "'":
        this.tlm = multiply(translate(0, -this.text.leading), this.tlm);
        this.tm = this.tlm;
        if (strings.length > 0) this.show(strings[strings.length - 1]);
        return;
      case '"': {
        if (numbers.length >= 2) {
          this.text.wordSpace = numbers[0];
          this.text.charSpace = numbers[1];
        }
        this.tlm = multiply(translate(0, -this.text.leading), this.tlm);
        this.tm = this.tlm;
        if (strings.length > 0) this.show(strings[strings.length - 1]);
        return;
      }
      case "Do":
        this.drawXObject(this.nameOf());
        return;
      default:
        return;
    }
  }

  private drawXObject(name: string): void {
    if (!name) return;
    const reference = this.resources.xobjects.get(name);
    if (reference === undefined) return;
    if (this.depth >= MAX_FORM_DEPTH) {
      this.incomplete = true;
      return;
    }
    const object = this.document.objectAt(reference);
    if (!object) return;
    if (!/\/Subtype\s*\/Form/.test(object.dict)) return;
    const content = this.forms.get(reference);
    if (content === undefined) {
      this.incomplete = true;
      return;
    }

    const matrix = numbersOf(resolved(this.document, dictValue(object.dict, "Matrix")));
    const formMatrix: Matrix =
      matrix.length >= 6 ? [matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5]] : IDENTITY;
    const own = object.dict;
    const resources = resourcesFrom(
      this.document,
      this.document.bodyOf(dictValue(own, "Resources")) ?? null,
    );
    const merged: Resources = {
      fonts: resources.fonts.size > 0 ? resources.fonts : this.resources.fonts,
      xobjects: resources.xobjects.size > 0 ? resources.xobjects : this.resources.xobjects,
    };

    const nested = new Interpreter(this.document, merged, this.forms, this.cmaps, this.depth + 1);
    nested.ctm = multiply(formMatrix, this.ctm);
    nested.text = { ...this.text };
    nested.run(content);
    this.runs.push(...nested.runs);
    this.measuredRuns += nested.measuredRuns;
    if (nested.incomplete) this.incomplete = true;
  }
}

/** Skips an inline image body: `BI … ID <bytes> EI`. */
function skipInlineImage(content: string, start: number): number {
  const id = content.indexOf("ID", start);
  if (id < 0) return content.length;
  let index = id + 3;
  while (index < content.length) {
    if (
      content[index] === "E" &&
      content[index + 1] === "I" &&
      /\s/.test(content[index - 1] ?? " ") &&
      (index + 2 >= content.length || /\s/.test(content[index + 2]))
    ) {
      return index + 2;
    }
    index += 1;
  }
  return content.length;
}

/* -------------------------------------------------------------------------- */
/* Page tree                                                                  */
/* -------------------------------------------------------------------------- */

interface PageNode {
  dict: string;
  resources: string | null;
  box: PageBox;
}

function boxFrom(dict: string, key: string): number[] | null {
  const numbers = numbersOf(dictValue(dict, key));
  return numbers.length >= 4 ? numbers : null;
}

function pageBox(media: number[], crop: number[] | null, rotate: number): PageBox {
  // A crop box is the visible area; a document that sets one does not want the
  // margin outside it to count as page space.
  const base = crop
    ? [
        Math.max(media[0], crop[0]),
        Math.max(media[1], crop[1]),
        Math.min(media[2], crop[2]),
        Math.min(media[3], crop[3]),
      ]
    : media;
  const x0 = Math.min(base[0], base[2]);
  const x1 = Math.max(base[0], base[2]);
  const y0 = Math.min(base[1], base[3]);
  const y1 = Math.max(base[1], base[3]);
  const normal = ((Math.round(rotate / 90) * 90) % 360 + 360) % 360;
  return { x0, y0, x1: x1 > x0 ? x1 : x0 + 612, y1: y1 > y0 ? y1 : y0 + 792, rotate: normal };
}

function collectPages(document: PdfDocument, nodeRef: number, inherited: {
  resources: string | null;
  media: number[] | null;
  crop: number[] | null;
  rotate: number;
}, out: PageNode[], depth = 0): void {
  if (depth > 32 || out.length > 2000) return;
  const node = document.objectAt(nodeRef);
  if (!node) return;
  const dict = node.dict;

  const resources = document.bodyOf(dictValue(dict, "Resources")) ?? inherited.resources;
  const media = boxFrom(dict, "MediaBox") ?? inherited.media;
  const crop = boxFrom(dict, "CropBox") ?? inherited.crop;
  const rotate = numberValue(dictValue(dict, "Rotate")) ?? inherited.rotate;
  const next = { resources, media, crop, rotate };

  if (/\/Type\s*\/Pages/.test(dict) || Array.isArray(dictValue(dict, "Kids"))) {
    const kids = dictValue(dict, "Kids");
    if (!Array.isArray(kids)) return;
    for (const kid of kids) {
      const reference = refNumber(kid);
      if (reference !== null) collectPages(document, reference, next, out, depth + 1);
    }
    return;
  }

  if (/\/Type\s*\/Page\b/.test(dict)) {
    out.push({
      dict,
      resources,
      box: pageBox(media ?? [0, 0, 612, 792], crop, rotate),
    });
  }
}

function pageTree(document: PdfDocument): PageNode[] | null {
  let catalog: PdfStreamObject | null = null;
  for (const object of document.objects) {
    if (/\/Type\s*\/Catalog/.test(object.dict)) {
      catalog = object;
      break;
    }
  }
  // The catalog can live in an object stream, which is why the map is read
  // rather than the scanned list.
  if (!catalog) {
    for (let number = 1; number < 4096 && !catalog; number += 1) {
      const object = document.objectAt(number);
      if (object && /\/Type\s*\/Catalog/.test(object.dict)) catalog = object;
    }
  }
  if (!catalog) return null;
  const root = refNumber(dictValue(catalog.dict, "Pages"));
  if (root === null) return null;

  const pages: PageNode[] = [];
  collectPages(document, root, { resources: null, media: null, crop: null, rotate: 0 }, pages);
  return pages.length > 0 ? pages : null;
}

function contentRefs(document: PdfDocument, dict: string): number[] {
  const value = dictValue(dict, "Contents");
  if (Array.isArray(value)) {
    return value.map((entry) => refNumber(entry)).filter((entry): entry is number => entry !== null);
  }
  const single = refNumber(value);
  return single === null ? [] : [single];
}

/**
 * Loads the streams the interpreter needs before it starts.
 *
 * Text placement has to stay synchronous: a form's text belongs at the point
 * the `Do` operator drew it, and its glyphs must be measured with the same font
 * state. Decompressing first, then interpreting, keeps that order exact.
 */
async function preload(document: PdfDocument): Promise<{
  forms: Map<number, string>;
  cmaps: Map<number, PdfCMap>;
}> {
  const forms = new Map<number, string>();
  const cmaps = new Map<number, PdfCMap>();
  const all = document.all();

  const unicodeStreams = new Set<number>();
  for (const object of all) {
    const toUnicode = object.dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/)?.[1];
    if (toUnicode) unicodeStreams.add(Number(toUnicode));
  }

  for (const object of all) {
    if (/\/Subtype\s*\/Form/.test(object.dict) && object.raw !== null) {
      const content = await document.streamOf(object.number);
      if (content !== null) forms.set(object.number, content);
    }
    if (unicodeStreams.has(object.number) && object.raw !== null) {
      const source = await document.streamOf(object.number);
      if (source !== null) cmaps.set(object.number, parseCMap(source));
    }
  }

  return { forms, cmaps };
}

/**
 * Reads a PDF as pages of positioned text.
 *
 * Returns null when the file has no usable page tree, which tells the caller to
 * use the stream-order reader it had before. That keeps every file that read
 * before reading the same way.
 */
export async function readStructuredPdf(
  document: PdfDocument,
): Promise<{ pages: PdfPageRuns[]; partial: boolean; measuredRuns: number } | null> {
  await document.expandObjectStreams();
  const nodes = pageTree(document);
  if (!nodes) return null;
  const { forms, cmaps } = await preload(document);

  const pages: PdfPageRuns[] = [];
  let partial = false;
  let measuredRuns = 0;

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    const resources = resourcesFrom(document, node.resources);
    const interpreter = new Interpreter(document, resources, forms, cmaps);
    const refs = contentRefs(document, node.dict);
    if (refs.length === 0) {
      // A page with no content is a blank page, not a failure.
      pages.push({ page: index + 1, runs: [], ...displaySize(node.box) });
      continue;
    }

    let failed = false;
    for (const reference of refs) {
      const content = await document.streamOf(reference);
      if (content === null) {
        failed = true;
        continue;
      }
      interpreter.run(content);
    }
    if (failed || interpreter.incomplete) partial = true;
    measuredRuns += interpreter.measuredRuns;

    const runs = interpreter.runs.map((run) => {
      const moved = toDisplay(run.x, run.y, node.box);
      return { ...run, x: moved.x, y: moved.y };
    });
    pages.push({ page: index + 1, runs, ...displaySize(node.box) });
  }

  return { pages, partial, measuredRuns };
}
