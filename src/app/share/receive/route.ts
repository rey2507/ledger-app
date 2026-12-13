import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { getWorkspace } from "@/lib/auth/context";
import { can } from "@/lib/auth/permissions";
import { uploadRoot } from "@/lib/config/paths";
import { readDocumentFile, MAX_DOCUMENT_BYTES } from "@/lib/intake/document";

/**
 * Android (and any installed PWA) can share into Ledger.
 *
 * The share sheet posts multipart here; this handler is the first thing that
 * touches it. Nothing is posted to the ledger:
 *
 *   - a payment link or UPI text opens the review page, where it is read as a
 *     request and still needs confirmation;
 *   - a PDF or text file is read here and handed to Add as prepared text;
 *   - an image is staged for one hour, because a QR code or a photo has to be
 *     decoded on the device, and the page that receives it is same-origin and
 *     authenticated.
 *
 * Every path checks the session and the write role. A share from a signed-out
 * session goes to the login page, and the staged file is only served back to the
 * business that shared it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A relative 303.
 *
 * The share request arrives through the preview tunnel, so the server's own URL
 * is an internal address. A relative Location keeps the browser on the origin it
 * came from and never derives a redirect from an untrusted Host header.
 */
function seeOther(path: string): Response {
  return new Response(null, {
    status: 303,
    headers: { location: path, "cache-control": "no-store" },
  });
}

const MAX_SHARE_BYTES = 6 * 1024 * 1024;
const STAGE_TTL_MS = 60 * 60 * 1000;

function value(form: FormData, key: string): string {
  const entry = form.get(key);
  return typeof entry === "string" ? entry.trim() : "";
}

function shareRoot(): string {
  return join(uploadRoot(), "share");
}

/** Old staged images are removed on the next share; nothing accumulates. */
function sweep(): void {
  const root = shareRoot();
  const now = Date.now();
  try {
    for (const business of readdirSync(root)) {
      const businessDir = join(root, business);
      for (const token of readdirSync(businessDir)) {
        const dir = join(businessDir, token);
        try {
          if (now - statSync(dir).mtimeMs > STAGE_TTL_MS) rmSync(dir, { recursive: true, force: true });
        } catch {
          // A directory removed by another request is fine.
        }
      }
    }
  } catch {
    // No share root yet: nothing to sweep.
  }
}

export async function POST(request: Request): Promise<Response> {
  const workspace = await getWorkspace();
  if (!workspace) {
    return seeOther("/login");
  }
  if (!can(workspace.role, "transaction:write")) {
    return seeOther("/sources?error=forbidden");
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return seeOther("/share?problem=form");
  }

  const text = [value(form, "title"), value(form, "text"), value(form, "url")]
    .filter(Boolean)
    .join("\n")
    .slice(0, 20_000);
  const files = form.getAll("shared").filter((entry): entry is File => entry instanceof File);

  const file = files[0] ?? null;
  if (!file) {
    if (!text) return seeOther("/share?problem=empty");
    if (/upi:\/\/|@[a-z]{2,}/i.test(text)) {
      return seeOther(`/share?text=${encodeURIComponent(text.slice(0, 2000))}`);
    }
    return seeOther(`/intake?text=${encodeURIComponent(text.slice(0, 2000))}`);
  }

  if (file.size <= 0 || file.size > Math.min(MAX_SHARE_BYTES, MAX_DOCUMENT_BYTES)) {
    return seeOther("/share?problem=tooLarge");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = basename(file.name || "shared").slice(0, 160);
  const isImage = /^image\//.test(file.type) || /\.(png|jpe?g|webp|gif)$/i.test(name);

  if (isImage) {
    // A QR needs decoding on the device and a photo needs on-device OCR, so the
    // image is held briefly rather than read on the server. The path includes the
    // business id, and /api/share-file refuses any other business.
    const token = randomUUID();
    const dir = join(shareRoot(), workspace.business.id, token);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), bytes);
    sweep();
    return seeOther(`/share?token=${token}&name=${encodeURIComponent(name)}`);
  }

  if (!/\.(pdf|txt)$/i.test(name) && file.type !== "application/pdf" && file.type !== "text/plain") {
    return seeOther("/share?problem=type");
  }

  const read = await readDocumentFile(bytes, name);
  if (!read.ok) {
    const problem = read.reason === "scanned_pdf" ? "scanned" : "unreadable";
    return seeOther(`/share?problem=${problem}`);
  }

  return seeOther(`/intake?text=${encodeURIComponent(read.text.slice(0, 2000))}`);
}

/** A GET on the share endpoint is a person opening the URL, not a share. */
export async function GET(request: Request): Promise<Response> {
  return seeOther("/share");
}
