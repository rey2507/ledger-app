import { one } from "@/lib/db";
import { getWorkspace } from "@/lib/auth/context";
import { getAttachmentStore, UnsafeEvidencePathError } from "@/lib/attachments/store";
import { ALLOWED_UPLOAD_MIMES } from "@/lib/storage";
import { EVIDENCE_CONTENT_SECURITY_POLICY } from "@/lib/security/headers";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  // Evidence files are tenant data. The lookup carries the business id, so an
  // attachment belonging to another business is simply "not found".
  const context = await getWorkspace();
  if (!context) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { id } = await params;
  const row = await one<{ stored_name: string; filename: string; mime: string }>(
    `SELECT stored_name, filename, mime FROM attachments WHERE id = ? AND business_id = ?`,
    [id, context.business.id],
  );
  if (!row) {
    return new Response("Not found", { status: 404 });
  }

  // The store resolves the name itself and refuses anything that leaves the
  // caller's business directory. Moving to object storage does not relax that.
  try {
    const store = await getAttachmentStore();
    const file = await store.read(context.business.id, row.stored_name);
    const mime = (ALLOWED_UPLOAD_MIMES as readonly string[]).includes(row.mime)
      ? row.mime
      : "application/octet-stream";
    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": mime,
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": EVIDENCE_CONTENT_SECURITY_POLICY,
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  } catch (error) {
    // A name that escapes the business directory is reported exactly like a
    // missing attachment; only a real read failure is a 410.
    if (error instanceof UnsafeEvidencePathError) {
      return new Response("Not found", { status: 404 });
    }
    return new Response("File unavailable", { status: 410 });
  }
}
