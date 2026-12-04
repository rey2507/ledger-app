"use server";

import { revalidatePath } from "next/cache";
import { getWorkspace } from "@/lib/auth/context";
import { isDeletionScope, type DeletionState } from "@/lib/data-requests";
import { one } from "@/lib/db";
import { insertAudit } from "@/lib/db/events";

const RECENT_REQUEST_MS = 24 * 60 * 60 * 1000;

/**
 * Records a deletion request. It never deletes anything.
 *
 * A real deletion has to be checked against a person's identity, against the
 * other members of the workspace, and against the statutory retention rules for
 * business books. That is a support-led process, so the app's job here is to
 * capture a clear, owner-authorised request and put it in the append-only audit
 * trail where it cannot be lost or quietly edited.
 */
export async function requestDeletionAction(
  _previous: DeletionState,
  formData: FormData,
): Promise<DeletionState> {
  const context = await getWorkspace();
  if (!context) return { status: "error", message: "unauthenticated" };

  // Closing an account or deleting a business's books is an owner decision.
  // Admins and accountants can run the books, but not end them.
  if (context.role !== "owner") return { status: "error", message: "forbidden" };

  const scopeValue = String(formData.get("scope") ?? "");
  if (!isDeletionScope(scopeValue)) return { status: "error", message: "generic" };

  if (String(formData.get("confirm") ?? "").trim().toUpperCase() !== "DELETE") {
    return { status: "error", message: "confirm", scope: scopeValue };
  }
  if (formData.get("acknowledge") !== "on") {
    return { status: "error", message: "acknowledge", scope: scopeValue };
  }

  const note = String(formData.get("note") ?? "").trim().slice(0, 600);

  // One request per workspace per day is enough; a second is either a double
  // submit or a change of mind that support should discuss with the owner.
  const recent = await one<{ created_at: string }>(
    `SELECT created_at FROM audit_events
     WHERE business_id = ? AND entity_type = 'data_request' AND action = 'deletion_requested'
     ORDER BY created_at DESC LIMIT 1`,
    [context.business.id],
  );
  if (recent && Date.now() - new Date(recent.created_at).getTime() < RECENT_REQUEST_MS) {
    return { status: "error", message: "pending", scope: scopeValue };
  }

  await insertAudit(
    context.business.id,
    "data_request",
    context.business.id,
    "deletion_requested",
    context.user.id,
    `Deletion requested: ${scopeValue}`,
    {
      scope: scopeValue,
      requestedBy: context.user.id,
      requestedByEmail: context.user.email,
      businessName: context.business.name,
      note: note || null,
    },
  );

  const saved = await one<{ created_at: string }>(
    `SELECT created_at FROM audit_events
     WHERE business_id = ? AND entity_type = 'data_request' AND action = 'deletion_requested'
     ORDER BY created_at DESC LIMIT 1`,
    [context.business.id],
  );

  revalidatePath("/settings");
  return { status: "ok", at: saved?.created_at ?? new Date().toISOString(), scope: scopeValue };
}
