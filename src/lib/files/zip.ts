/**
 * A minimal, dependency-free ZIP reader.
 *
 * A ZIP is a central directory plus local entries. Document exports (bank
 * statements, WhatsApp chats) use plain deflate or stored entries, so this reads
 * exactly that. Nothing is extracted to disk and no entry name is ever used as
 * a path: the caller gets in-memory bytes and decides what to do with them.
 *
 * Inflation uses the platform's `DecompressionStream` (workerd and Node both
 * provide it) and falls back to `node:zlib` only where that is missing.
 */

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

interface ZipHeader {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

function archiveEntries(bytes: Uint8Array): ZipHeader[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const lowest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= lowest; offset -= 1) {
    if (view.getUint32(offset, true) === SIG_EOCD) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip archive");

  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const entries: ZipHeader[] = [];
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
  if (!zlib?.inflateRawSync) throw new Error("this runtime cannot inflate a zip archive");
  return new Uint8Array(zlib.inflateRawSync(data));
}

async function entryBytes(bytes: Uint8Array, entry: ZipHeader): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(entry.localOffset, true) !== SIG_LOCAL) {
    throw new Error("invalid zip entry");
  }
  const nameLength = view.getUint16(entry.localOffset + 26, true);
  const extraLength = view.getUint16(entry.localOffset + 28, true);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const data = bytes.subarray(start, start + entry.compressedSize);
  return entry.method === 0 ? data : inflateRaw(data);
}

/** Every entry of a ZIP archive, in central-directory order. */
export async function readZipEntries(bytes: Uint8Array): Promise<ZipEntry[]> {
  const result: ZipEntry[] = [];
  for (const header of archiveEntries(bytes)) {
    result.push({ name: header.name, bytes: await entryBytes(bytes, header) });
  }
  return result;
}

/** The first entry whose name matches, or null. */
export async function readZipEntry(
  bytes: Uint8Array,
  match: (name: string) => boolean,
): Promise<ZipEntry | null> {
  const header = archiveEntries(bytes).find((entry) => match(entry.name));
  if (!header) return null;
  return { name: header.name, bytes: await entryBytes(bytes, header) };
}
