import { NextResponse } from "next/server";
import { resolveSessionContext } from "@/lib/auth/context";
import { isSameOrigin } from "@/lib/auth/same-origin";
import { SESSION_COOKIE } from "@/lib/auth/session-store";
import { browserFromUserAgent, createProblemReport } from "@/lib/support/reports";
import { MAX_UPLOAD_BYTES } from "@/lib/storage";

/**
 * Creates one problem report, optionally with one screenshot.
 *
 * This is the only public door to `problem_reports`. There is no GET, no list
 * and no status route, so a report or its screenshot cannot be read from the
 * browser in this stage.
 *
 * The order of checks matters. The request must come from this origin (the same
 * CSRF rule the other write routes use), the session must resolve, and only then
 * is the body read. Identity comes from the resolved session only. The response
 * is not cached, and a failure is always one short code — never a driver message
 * or a stack.
 *
 * JSON is still accepted for clients that send no screenshot. A screenshot uses
 * multipart/form-data on this same endpoint; there is no second reporting API.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_JSON_BYTES = 16 * 1_024;
const MAX_MULTIPART_BYTES = MAX_UPLOAD_BYTES + 64 * 1_024;
const NO_STORE = { "cache-control": "no-store" } as const;

function reply(body: Record<string, unknown>, status: number, headers: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...NO_STORE, ...headers } });
}

/** Reads one cookie without pulling in a request-scoped cookie store. */
function cookieValue(header: string | null, name: string): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    return decodeURIComponent(part.slice(index + 1).trim());
  }
  return "";
}

type LimitedBody = { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; tooLarge: boolean };

/**
 * Reads the body with a hard cap. `request.json()` and `request.formData()` both
 * buffer the whole body, including a client that omits Content-Length and sends
 * a chunked stream, so the cap is applied while reading rather than afterwards.
 */
async function readLimited(request: Request, max: number): Promise<LimitedBody> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > max) return { ok: false, tooLarge: true };
  if (!request.body) return { ok: true, bytes: new Uint8Array() };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { ok: true, bytes };
}

export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (!isSameOrigin(request, url)) return reply({ ok: false, error: "forbidden" }, 403);

  const workspace = await resolveSessionContext(cookieValue(request.headers.get("cookie"), SESSION_COOKIE));
  if (!workspace) return reply({ ok: false, error: "unauthorized" }, 401);

  const contentType = request.headers.get("content-type") ?? "";
  const mediaType = contentType.split(";", 1)[0].trim().toLowerCase();
  const multipart = mediaType === "multipart/form-data";

  if (!multipart && mediaType !== "application/json") {
    return reply({ ok: false, error: "invalid_body" }, 400);
  }

  const body = await readLimited(request, multipart ? MAX_MULTIPART_BYTES : MAX_JSON_BYTES);
  if (!body.ok) return reply({ ok: false, error: "too_large" }, 413);

  let fields: Record<string, unknown>;
  let screenshot: Uint8Array | undefined;

  if (multipart) {
    let form: FormData;
    try {
      // Reuse the request's boundary by wrapping the bytes we already limited.
      form = await new Response(body.bytes, {
        headers: { "content-type": contentType },
      }).formData();
    } catch {
      return reply({ ok: false, error: "invalid_body" }, 400);
    }

    fields = {};
    for (const key of ["screen", "category", "message", "locale", "submissionId"]) {
      const value = form.get(key);
      if (typeof value === "string") fields[key] = value;
    }

    const files = form.getAll("screenshot").filter((value): value is File => typeof value !== "string");
    if (files.length > 1) return reply({ ok: false, error: "too_many_screenshots" }, 422);
    if (files.length === 1 && files[0].size > 0) {
      if (files[0].size > MAX_UPLOAD_BYTES) return reply({ ok: false, error: "screenshot_large" }, 413);
      screenshot = new Uint8Array(await files[0].arrayBuffer());
    }
  } else {
    let parsed: unknown;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(body.bytes).trim();
      if (!text) return reply({ ok: false, error: "invalid_body" }, 400);
      parsed = JSON.parse(text);
    } catch {
      return reply({ ok: false, error: "invalid_body" }, 400);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return reply({ ok: false, error: "invalid_body" }, 400);
    }
    fields = parsed as Record<string, unknown>;
  }

  // The browser is read from the request, so the body cannot claim one. Every
  // other content field is validated by the service, and unknown keys are
  // ignored there.
  const result = await createProblemReport(
    { businessId: workspace.business.id, userId: workspace.user.id },
    {
      ...fields,
      browser: browserFromUserAgent(request.headers.get("user-agent")),
    },
    { screenshot },
  );

  if (result.ok) {
    return reply(
      {
        ok: true,
        reportId: result.reportId,
        screenshot: result.screenshot,
        replayed: result.replayed,
      },
      result.replayed ? 200 : 201,
    );
  }

  switch (result.reason) {
    case "limit":
      return reply(
        { ok: false, error: "limit", reportSaved: false, screenshotSaved: false },
        429,
        result.retryAfterSeconds ? { "retry-after": String(result.retryAfterSeconds) } : {},
      );
    case "storage":
      return reply({ ok: false, error: "storage", reportSaved: false, screenshotSaved: false }, 503);
    case "error":
      return reply({ ok: false, error: "failed", reportSaved: false, screenshotSaved: false }, 500);
    default:
      return reply({ ok: false, error: result.reason, reportSaved: false, screenshotSaved: false }, 422);
  }
}
