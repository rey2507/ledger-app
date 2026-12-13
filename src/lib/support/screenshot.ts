import "server-only";

import { randomUUID } from "node:crypto";
import { decode, encode } from "jpeg-js";
import { MAX_UPLOAD_BYTES } from "@/lib/storage";

/**
 * Server-side support screenshot preparation.
 *
 * The browser normalises JPEG, PNG and WebP selections to a JPEG before upload,
 * but the server does not trust that. It decodes the actual bytes, rejects
 * anything that is not a valid JPEG, and encodes a fresh JPEG from the decoded
 * pixels. The new file contains only image data: EXIF, comments, colour
 * profiles, original filenames and any bytes appended to the original are gone.
 *
 * jpeg-js is pure JavaScript, so this runs on the Node host and in the
 * Cloudflare Worker. It is not a native module like sharp, which cannot load in
 * workerd.
 */
export const SUPPORT_SCREENSHOT_MAX_BYTES = MAX_UPLOAD_BYTES;
export const SUPPORT_SCREENSHOT_MAX_PIXELS = 4_000_000;
export const SUPPORT_SCREENSHOT_MAX_EDGE = 4_096;

export type SupportScreenshotError =
  | "empty"
  | "large"
  | "type"
  | "malformed"
  | "dimensions"
  | "encode";

export type NormalizedSupportScreenshot = {
  bytes: Buffer;
  mime: "image/jpeg";
  width: number;
  height: number;
};

export type NormalizeSupportScreenshotResult =
  | { ok: true; value: NormalizedSupportScreenshot }
  | { ok: false; reason: SupportScreenshotError };

function isJpeg(bytes: Buffer): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

export function normalizeSupportScreenshot(
  input: Uint8Array,
): NormalizeSupportScreenshotResult {
  if (input.length === 0) return { ok: false, reason: "empty" };
  if (input.length > SUPPORT_SCREENSHOT_MAX_BYTES) return { ok: false, reason: "large" };

  const bytes = Buffer.from(input);
  if (!isJpeg(bytes)) return { ok: false, reason: "type" };

  let image: { width: number; height: number; data: Buffer };
  try {
    image = decode(bytes, {
      useTArray: false,
      formatAsRGBA: true,
      tolerantDecoding: false,
      // Checked at the frame header, before pixel memory is allocated.
      maxResolutionInMP: SUPPORT_SCREENSHOT_MAX_PIXELS / 1_000_000,
      maxMemoryUsageInMB: 64,
    });
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (
    image.width < 1 ||
    image.height < 1 ||
    image.width > SUPPORT_SCREENSHOT_MAX_EDGE ||
    image.height > SUPPORT_SCREENSHOT_MAX_EDGE ||
    image.width * image.height > SUPPORT_SCREENSHOT_MAX_PIXELS
  ) {
    return { ok: false, reason: "dimensions" };
  }

  // Re-encode at decreasing quality only if the first result is over the size
  // cap. This produces a new file, never a copy of the uploaded container.
  for (const quality of [90, 80, 70]) {
    let output: Buffer;
    try {
      output = encode({ width: image.width, height: image.height, data: image.data }, quality).data;
    } catch {
      return { ok: false, reason: "encode" };
    }
    if (output.length > 0 && output.length <= SUPPORT_SCREENSHOT_MAX_BYTES) {
      return {
        ok: true,
        value: { bytes: output, mime: "image/jpeg", width: image.width, height: image.height },
      };
    }
  }

  return { ok: false, reason: "large" };
}

/** A random key. The customer's filename is never used here. */
export function newSupportScreenshotName(): string {
  return `${randomUUID()}.jpg`;
}
