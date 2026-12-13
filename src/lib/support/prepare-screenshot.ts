/**
 * Browser-side screenshot preparation.
 *
 * The customer may pick JPEG, PNG or WebP. The browser decodes the actual file,
 * scales it down for a phone-sized upload, and re-encodes it as JPEG on a white
 * background. Canvas re-encoding removes EXIF and other metadata before the
 * bytes ever leave the device; the server checks and re-encodes them again.
 *
 * Nothing here uploads, captures the screen or keeps the original filename.
 */
export const SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
export const SCREENSHOT_MAX_EDGE = 1_600;
const MAX_SOURCE_PIXELS = 40_000_000;

export type PrepareScreenshotResult =
  | { ok: true; blob: Blob; width: number; height: number }
  | { ok: false; reason: "empty" | "large" | "type" | "broken" | "encode" };

function signature(bytes: Uint8Array): "jpeg" | "png" | "webp" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

export async function prepareScreenshot(file: File): Promise<PrepareScreenshotResult> {
  if (file.size <= 0) return { ok: false, reason: "empty" };
  if (file.size > SCREENSHOT_MAX_BYTES) return { ok: false, reason: "large" };

  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  } catch {
    return { ok: false, reason: "broken" };
  }
  // The extension and the browser's MIME type are hints, never the decision.
  if (!signature(head)) return { ok: false, reason: "type" };

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return { ok: false, reason: "broken" };
  }

  try {
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;
    if (sourceWidth < 1 || sourceHeight < 1) return { ok: false, reason: "broken" };
    if (sourceWidth * sourceHeight > MAX_SOURCE_PIXELS) return { ok: false, reason: "large" };

    const scale = Math.min(1, SCREENSHOT_MAX_EDGE / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return { ok: false, reason: "encode" };

    // A screenshot may have transparent corners. White matches the app paper
    // and prevents a transparent PNG becoming a black JPEG.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob(resolve, "image/jpeg", 0.9);
      } catch {
        resolve(null);
      }
    });
    if (!blob || blob.size <= 0) return { ok: false, reason: "encode" };
    if (blob.size > SCREENSHOT_MAX_BYTES) return { ok: false, reason: "large" };

    return { ok: true, blob, width, height };
  } finally {
    bitmap.close();
  }
}
