import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { NextResponse } from "next/server";
import { getWorkspace } from "@/lib/auth/context";
import { uploadRoot } from "@/lib/config/paths";

/**
 * Returns one staged share image to the business that shared it.
 *
 * The session decides the directory; the token and name cannot escape it. The
 * response is private and never cached, so a shared invoice does not linger in a
 * browser cache after sign-out.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

export async function GET(request: Request): Promise<Response> {
  const workspace = await getWorkspace();
  if (!workspace) return new NextResponse("Unauthorized", { status: 401 });

  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? "";
  const name = basename(url.searchParams.get("name") ?? "");
  if (!TOKEN.test(token) || !name) return new NextResponse("Not found", { status: 404 });

  const dir = join(uploadRoot(), "share", workspace.business.id, token);
  try {
    const allowed = readdirSync(dir);
    if (!allowed.includes(name)) return new NextResponse("Not found", { status: 404 });
    const bytes = readFileSync(join(dir, name));
    const extension = name.split(".").pop()?.toLowerCase() ?? "";
    const type = TYPES[extension];
    // Only formats this endpoint understands are served. A staged file with any
    // other extension is treated as absent, so the route can never be used to
    // hand back something the share sheet was not supposed to stage.
    if (!type) return new NextResponse("Not found", { status: 404 });
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "content-type": type,
        "cache-control": "private, no-store",
        "content-disposition": `inline; filename="${name.replace(/["\\]/g, "")}"`,
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
}
