import "server-only";

import path from "node:path";
import { uploadRoot as configuredUploadRoot } from "./config/paths";

/**
 * Evidence file storage.
 *
 * Files are partitioned by business: `data/uploads/<businessId>/<uuid><ext>`.
 * The business directory comes from the session, never from a request, and the
 * stored name is generated here — never taken from the uploaded filename — so a
 * traversal sequence cannot be planted in the first place. Reads resolve through
 * `resolveStoredFile`, which refuses anything outside the caller's directory.
 *
 * The declared MIME type is not trusted: the first bytes decide what a file is,
 * and only the four formats below are accepted.
 */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export type AllowedMime = "image/png" | "image/jpeg" | "image/webp" | "application/pdf";

interface Signature {
  mime: AllowedMime;
  ext: string;
  matches: (bytes: Buffer) => boolean;
}

const SIGNATURES: Signature[] = [
  {
    mime: "image/png",
    ext: ".png",
    matches: (bytes) =>
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a,
  },
  {
    mime: "image/jpeg",
    ext: ".jpg",
    matches: (bytes) => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  },
  {
    mime: "image/webp",
    ext: ".webp",
    matches: (bytes) =>
      bytes.length >= 12 &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP",
  },
  {
    mime: "application/pdf",
    ext: ".pdf",
    matches: (bytes) => bytes.length >= 5 && bytes.toString("ascii", 0, 5) === "%PDF-",
  },
];

export const ALLOWED_UPLOAD_MIMES: readonly AllowedMime[] = SIGNATURES.map((entry) => entry.mime);

/** Detects the real type from the file's own bytes, or null if unsupported. */
export function sniffMime(bytes: Buffer): AllowedMime | null {
  for (const signature of SIGNATURES) {
    if (signature.matches(bytes)) return signature.mime;
  }
  return null;
}

export type UploadVerdict =
  | { ok: true; mime: AllowedMime; ext: string }
  | { ok: false; reason: "empty" | "large" | "type" };

export function validateUpload(input: {
  size: number;
  declaredType: string;
  bytes: Buffer;
}): UploadVerdict {
  if (input.size <= 0 || input.bytes.length === 0) return { ok: false, reason: "empty" };
  if (input.size > MAX_UPLOAD_BYTES) return { ok: false, reason: "large" };

  const sniffed = sniffMime(input.bytes);
  if (!sniffed) return { ok: false, reason: "type" };
  // The browser's Content-Type must agree with the bytes; a text/html upload
  // renamed and relabelled as image/png is refused.
  if (input.declaredType && input.declaredType !== sniffed) return { ok: false, reason: "type" };

  const signature = SIGNATURES.find((entry) => entry.mime === sniffed)!;
  return { ok: true, mime: sniffed, ext: signature.ext };
}

/**
 * Root of the evidence store. KHATA_UPLOAD_DIR (or KHATA_DATA_DIR) points a
 * deployment at its durable volume and the tests at a temp dir; the resolution
 * itself lives in src/lib/config/paths.ts.
 */
export function uploadRoot(cwd: string = process.cwd()): string {
  return configuredUploadRoot(cwd);
}

const BUSINESS_ID = /^[A-Za-z0-9_-]{1,64}$/;
const STORED_NAME = /^[A-Za-z0-9-]{8,64}\.[A-Za-z0-9]{1,10}$/;

export function isSafeBusinessId(businessId: string): boolean {
  return BUSINESS_ID.test(businessId);
}

export function businessUploadDir(businessId: string, cwd: string = process.cwd()): string {
  if (!isSafeBusinessId(businessId)) throw new Error("unsafe business id for upload path");
  return path.join(uploadRoot(cwd), businessId);
}

/**
 * Support screenshots live below the owning business, in their own namespace.
 * Evidence and support files never share a directory, so a future evidence
 * route cannot reach a screenshot by guessing a name.
 */
export const SUPPORT_SCREENSHOT_NAMESPACE = "support-reports";

export function supportScreenshotDir(businessId: string, cwd: string = process.cwd()): string {
  return path.join(businessUploadDir(businessId, cwd), SUPPORT_SCREENSHOT_NAMESPACE);
}

/** Resolves a generated support screenshot name inside its business namespace. */
export function resolveSupportScreenshotFile(
  businessId: string,
  storedName: string,
  cwd: string = process.cwd(),
): string | null {
  if (!isSafeBusinessId(businessId)) return null;
  if (!STORED_NAME.test(storedName)) return null;

  const base = supportScreenshotDir(businessId, cwd);
  const target = path.resolve(base, storedName);
  const relative = path.relative(base, target);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  if (relative.includes(path.sep)) return null;
  return target;
}

/**
 * Resolves a stored name to an absolute path inside the owning business's
 * directory. Returns null for anything that leaves it: `..`, absolute paths,
 * separators, or a name that does not look like the generated `<uuid>.<ext>`.
 */
export function resolveStoredFile(
  businessId: string,
  storedName: string,
  cwd: string = process.cwd(),
): string | null {
  if (!isSafeBusinessId(businessId)) return null;
  if (!STORED_NAME.test(storedName)) return null;

  const base = businessUploadDir(businessId, cwd);
  const target = path.resolve(base, storedName);
  const relative = path.relative(base, target);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  if (relative.includes(path.sep)) return null;
  return target;
}

/** Where a new upload is written. */
export function newStoredName(id: string, ext: string): string {
  return `${id}${ext}`;
}
