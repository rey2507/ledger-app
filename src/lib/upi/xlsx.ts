/**
 * A minimal, dependency-free .xlsx reader.
 *
 * An .xlsx file is a ZIP of XML parts. Bank exports are one sheet with plain
 * cells, so this reads exactly that: the workbook's first sheet plus the shared
 * string table. Formulas are not evaluated (the cached value is used), styles
 * are ignored, and nothing is written back.
 *
 * The archive itself is read by the shared ZIP reader in `lib/files/zip.ts`.
 */
import { readZipEntries } from "../files/zip";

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
  const entries = await readZipEntries(bytes);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));

  const sheets = entries
    .filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name))
    .sort((a, b) => {
      const number = (name: string) => Number(/sheet(\d+)\.xml$/.exec(name)?.[1] ?? 0);
      return number(a.name) - number(b.name);
    });
  if (sheets.length === 0) throw new Error("this workbook has no worksheet");

  const stringsEntry = byName.get("xl/sharedStrings.xml");
  const strings = stringsEntry ? sharedStrings(new TextDecoder().decode(stringsEntry.bytes)) : [];

  return sheetRows(new TextDecoder().decode(sheets[0].bytes), strings);
}
