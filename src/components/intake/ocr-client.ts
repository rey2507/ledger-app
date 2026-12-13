"use client";

/**
 * On-device reading of pictures.
 *
 * A photo of an invoice never leaves the phone. This module loads a bundled
 * OCR engine only when a picture is actually chosen, downloads only the
 * language packs the person's preferences imply, and prepares the image first:
 * EXIF rotation is applied, tiny scans are enlarged, washed-out thermal paper
 * is contrast-stretched, and a sideways page is retried at 90° and 270° rather
 * than returned as nonsense.
 *
 * Everything here is best-effort and observable: every pass reports progress,
 * the chosen rotation is kept as evidence, and a failure is a typed error the
 * caller can explain, never an empty string passed off as a reading.
 */
import { ocrLanguageFor } from "@/lib/intake/language";

export interface OcrWorker {
  recognize(input: HTMLCanvasElement): Promise<{ data: { text?: string; confidence?: number } }>;
  terminate(): Promise<unknown>;
}

export interface OcrEngine {
  createWorker(
    languages: string,
    oem: number,
    options: Record<string, unknown>,
  ): Promise<OcrWorker>;
}

export interface OcrProgress {
  phase: "engine" | "language" | "page" | "rotate" | "finish";
  page: number;
  pages: number;
  /** 0–100 across the whole operation, or null while it is indeterminate. */
  percent: number | null;
}

export interface OcrOutcome {
  text: string;
  /** Mean confidence reported by the engine, 0–100. */
  confidence: number;
  /** Degrees the winning pass was rotated by. */
  rotation: number;
  pages: number;
}

export type OcrFailureReason =
  | "engine_unavailable"
  | "language_unavailable"
  | "image_unreadable"
  | "no_text";

export class OcrFailure extends Error {
  constructor(readonly reason: OcrFailureReason) {
    super(reason);
    this.name = "OcrFailure";
  }
}

const ENGINE_SRC = "/ocr/tesseract.min.js";
const MAX_SIDE = 2200;
const MIN_SIDE = 1400;
const MAX_PAGES = 12;

let enginePromise: Promise<OcrEngine> | null = null;

function engineFromWindow(): OcrEngine | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { Tesseract?: OcrEngine }).Tesseract ?? null;
}

/**
 * Loads the engine script on first use.
 *
 * The 63 KB loader is requested only after a picture is picked, so opening the
 * Add screen downloads no OCR code at all. The core WASM and trained data are
 * requested by the worker later still, which is why the first photo costs more
 * than the second.
 */
export function loadOcrEngine(): Promise<OcrEngine> {
  const ready = engineFromWindow();
  if (ready) return Promise.resolve(ready);
  if (enginePromise) return enginePromise;

  enginePromise = new Promise<OcrEngine>((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new OcrFailure("engine_unavailable"));
      return;
    }
    const script = document.createElement("script");
    script.src = ENGINE_SRC;
    script.async = true;
    script.onload = () => {
      const engine = engineFromWindow();
      if (engine) resolve(engine);
      else reject(new OcrFailure("engine_unavailable"));
    };
    script.onerror = () => reject(new OcrFailure("engine_unavailable"));
    document.head.appendChild(script);
  }).catch((error) => {
    enginePromise = null;
    throw error;
  });

  return enginePromise;
}

/* -------------------------------------------------------------------------- */
/* Image preparation                                                          */
/* -------------------------------------------------------------------------- */

type Source = ImageBitmap | HTMLImageElement;

async function decodeBlob(blob: Blob): Promise<Source> {
  if (typeof createImageBitmap === "function") {
    try {
      // EXIF orientation is honoured: a phone photo taken sideways arrives
      // upright without the person rotating anything.
      return await createImageBitmap(blob, { imageOrientation: "from-image" });
    } catch {
      try {
        return await createImageBitmap(blob);
      } catch {
        // fall through to the <img> decoder
      }
    }
  }
  if (typeof Image === "undefined") throw new OcrFailure("image_unreadable");
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new OcrFailure("image_unreadable"));
      image.src = url;
    });
  } finally {
    // The bitmap is already decoded; the object URL is not needed afterwards.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function sourceSize(source: Source): { width: number; height: number } {
  if ("naturalWidth" in source && source.naturalWidth > 0) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  return { width: source.width, height: source.height };
}

/**
 * Grey-world contrast stretch.
 *
 * Thermal receipts and low-resolution scans have a narrow tonal range, and
 * tesseract's threshold does better once that range is spread across 0–255.
 * The 2nd and 98th percentiles are used rather than min/max so a single black
 * speck or a white glare patch cannot flatten the result.
 */
function enhance(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  let image: ImageData;
  try {
    image = ctx.getImageData(0, 0, width, height);
  } catch {
    return;
  }
  const data = image.data;
  const histogram = new Uint32Array(256);
  for (let index = 0; index < data.length; index += 4) {
    const grey = (data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114) | 0;
    data[index] = grey;
    data[index + 1] = grey;
    data[index + 2] = grey;
    histogram[grey] += 1;
  }

  const total = width * height;
  let low = 0;
  let high = 255;
  let seen = 0;
  for (let value = 0; value < 256; value += 1) {
    seen += histogram[value];
    if (seen >= total * 0.02) {
      low = value;
      break;
    }
  }
  seen = 0;
  for (let value = 255; value >= 0; value -= 1) {
    seen += histogram[value];
    if (seen >= total * 0.02) {
      high = value;
      break;
    }
  }

  if (high - low < 24) return; // Already flat; stretching would only add noise.
  const span = high - low;
  const lookup = new Uint8ClampedArray(256);
  for (let value = 0; value < 256; value += 1) {
    lookup[value] = ((value - low) * 255) / span;
  }
  for (let index = 0; index < data.length; index += 4) {
    const mapped = lookup[data[index]];
    data[index] = mapped;
    data[index + 1] = mapped;
    data[index + 2] = mapped;
  }
  ctx.putImageData(image, 0, 0);
}

function render(source: Source, rotation: number): HTMLCanvasElement {
  const { width, height } = sourceSize(source);
  if (!width || !height) throw new OcrFailure("image_unreadable");

  const longest = Math.max(width, height);
  let scale = 1;
  if (longest > MAX_SIDE) scale = MAX_SIDE / longest;
  else if (longest < MIN_SIDE) scale = Math.min(2.4, MIN_SIDE / longest);

  const drawWidth = Math.max(1, Math.round(width * scale));
  const drawHeight = Math.max(1, Math.round(height * scale));
  const sideways = rotation === 90 || rotation === 270;

  const canvas = document.createElement("canvas");
  canvas.width = sideways ? drawHeight : drawWidth;
  canvas.height = sideways ? drawWidth : drawHeight;

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new OcrFailure("image_unreadable");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(source as CanvasImageSource, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);

  enhance(ctx, canvas.width, canvas.height);
  return canvas;
}

/* -------------------------------------------------------------------------- */
/* Recognition                                                                */
/* -------------------------------------------------------------------------- */

function tidy(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Confidence combined with how much text was found, for rotation selection. */
function score(result: { text: string; confidence: number }): number {
  const length = tidy(result.text).replace(/\s+/g, " ").length;
  return (Math.max(0, Math.min(100, result.confidence)) / 100) * Math.min(1, length / 120);
}

async function withWorker<T>(
  languages: string[],
  onProgress: (progress: OcrProgress) => void,
  run: (worker: OcrWorker, pack: string) => Promise<T>,
): Promise<T> {
  const engine = await loadOcrEngine();
  const pack = ocrLanguageFor(languages);
  onProgress({ phase: "language", page: 0, pages: 0, percent: 8 });

  let worker: OcrWorker;
  try {
    worker = await engine.createWorker(pack, 1, {
      workerPath: "/ocr/worker.min.js",
      corePath: "/ocr/tesseract-core-simd-lstm.wasm.js",
      langPath: "/ocr",
      gzip: false,
      logger: (message: { status?: string; progress?: number }) => {
        if (message.status === "recognizing text" && typeof message.progress === "number") {
          onProgress({ phase: "page", page: 0, pages: 0, percent: 20 + Math.round(message.progress * 30) });
        }
      },
    });
  } catch {
    throw new OcrFailure("language_unavailable");
  }

  try {
    return await run(worker, pack);
  } finally {
    await worker.terminate().catch(() => undefined);
  }
}

async function recognisePage(
  worker: OcrWorker,
  source: Source,
  page: number,
  pages: number,
  onProgress: (progress: OcrProgress) => void,
): Promise<{ text: string; confidence: number; rotation: number }> {
  const base = { text: "", confidence: 0 };
  let best = { ...base, rotation: 0 };

  // A baseline pass at 0°. Only a weak result pays for extra rotations, so an
  // upright invoice costs exactly one recognition.
  const first = await worker.recognize(render(source, 0));
  best = { text: first.data.text ?? "", confidence: Number(first.data.confidence ?? 0), rotation: 0 };
  onProgress({ phase: "page", page, pages, percent: Math.round((page - 1) / pages * 100) + 10 });

  if (score(best) >= 0.5 && tidy(best.text).length >= 40) return best;

  for (const rotation of [90, 270]) {
    onProgress({ phase: "rotate", page, pages, percent: Math.round((page - 1) / pages * 100) + 15 });
    try {
      const attempt = await worker.recognize(render(source, rotation));
      const candidate = {
        text: attempt.data.text ?? "",
        confidence: Number(attempt.data.confidence ?? 0),
        rotation,
      };
      if (score(candidate) > score(best)) best = candidate;
    } catch {
      // A failed rotation must not lose the baseline reading.
    }
    if (score(best) >= 0.6) break;
  }
  return best;
}

async function recogniseSources(
  sources: Source[],
  languages: string[],
  onProgress: (progress: OcrProgress) => void,
): Promise<OcrOutcome> {
  const pages = Math.max(1, Math.min(sources.length, MAX_PAGES));
  onProgress({ phase: "engine", page: 0, pages, percent: 2 });

  return withWorker(languages, onProgress, async (worker) => {
    const readings: { text: string; confidence: number; rotation: number }[] = [];
    for (let index = 0; index < pages; index += 1) {
      readings.push(await recognisePage(worker, sources[index], index + 1, pages, onProgress));
    }

    const texts = readings.map((reading) => tidy(reading.text));
    const combined =
      texts.length === 1
        ? texts[0]
        : texts
            .map((body, index) => (body ? `[Page ${index + 1}]\n${body}` : ""))
            .filter(Boolean)
            .join("\n\n");

    const confidence =
      readings.length === 0
        ? 0
        : readings.reduce((sum, reading) => sum + reading.confidence, 0) / readings.length;

    onProgress({ phase: "finish", page: pages, pages, percent: 100 });
    if (!combined) throw new OcrFailure("no_text");
    return { text: combined, confidence, rotation: readings[0]?.rotation ?? 0, pages };
  });
}

/** Reads a picture the person picked, entirely on this device. */
export async function readImageFile(
  file: File,
  languages: string[],
  onProgress: (progress: OcrProgress) => void = () => undefined,
): Promise<OcrOutcome> {
  const bitmap = await decodeBlob(file);
  try {
    return await recogniseSources([bitmap], languages, onProgress);
  } finally {
    if ("close" in bitmap && typeof bitmap.close === "function") bitmap.close();
  }
}

/** Reads the page images a scanned PDF carried, in page order. */
export async function readPageImages(
  dataUrls: string[],
  languages: string[],
  onProgress: (progress: OcrProgress) => void = () => undefined,
): Promise<OcrOutcome> {
  if (dataUrls.length === 0) throw new OcrFailure("image_unreadable");
  const sources: Source[] = [];
  try {
    for (const url of dataUrls.slice(0, MAX_PAGES)) {
      const response = await fetch(url);
      if (!response.ok) throw new OcrFailure("image_unreadable");
      sources.push(await decodeBlob(await response.blob()));
    }
    return await recogniseSources(sources, languages, onProgress);
  } finally {
    for (const source of sources) {
      if ("close" in source && typeof source.close === "function") source.close();
    }
  }
}
