"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { newId, nowIso, run } from "@/lib/db";
import { authorize } from "@/lib/auth/context";
import {
  createTransaction,
  logAudit,
  reverseTransaction,
  setVerification,
  updateTransaction,
  type TxErrors,
  type TxFormInput,
} from "@/lib/ledger";
import {
  isVerificationStatus,
  type VerificationSource,
  VERIFICATION_SOURCES,
} from "@/lib/domain";
import { getTransaction } from "@/lib/queries/transactions";
import { soundFor } from "@/lib/sound";
import { getAttachmentStore, newStoredName } from "@/lib/attachments/store";
import { validateUpload } from "@/lib/storage";

export interface TxActionState {
  status: "idle" | "error";
  errors?: TxErrors;
}

const DENIED: TxActionState = { status: "error", errors: [{ field: "form", code: "generic" }] };

function readForm(formData: FormData): TxFormInput {
  const get = (key: string) => String(formData.get(key) ?? "");
  return {
    type: get("type"),
    amount: get("amount"),
    date: get("date"),
    time: get("time"),
    description: get("description"),
    notes: get("notes"),
    partyId: get("partyId"),
    categoryId: get("categoryId"),
    accountId: get("accountId"),
    counterAccountId: get("counterAccountId"),
    method: get("method"),
    referenceNo: get("referenceNo"),
    dueDate: get("dueDate"),
    verificationStatus: get("verificationStatus"),
    verificationSource: get("verificationSource"),
    evidenceRef: get("evidenceRef"),
  };
}

export async function saveTransactionAction(
  _previous: TxActionState,
  formData: FormData,
): Promise<TxActionState> {
  // The business comes from the session, never from the submitted form.
  const context = await authorize("transaction:write");
  if (!context) return DENIED;

  const id = String(formData.get("id") ?? "");
  const input = readForm(formData);
  const scope = {
    businessId: context.business.id,
    actor: context.user.id,
    timeZone: context.business.timezone,
  };

  let target: string | null = null;
  try {
    // updateTransaction re-checks `id AND business_id`, so an id from another
    // business is indistinguishable from a missing one.
    const result = id
      ? await updateTransaction(id, input, scope)
      : await createTransaction(input, scope);
    if (!result.ok) return { status: "error", errors: result.errors };
    target = result.id;
  } catch (error) {
    console.error("saveTransaction failed", error);
    return { status: "error", errors: [{ field: "form", code: "generic" }] };
  }

  revalidatePath("/", "layout");
  // A new entry carries the sound it should make; an edit stays silent, so a
  // correction never sounds like a fresh payment. The page strips the flag
  // before it plays, so this is a one-shot message, not stored state.
  const sound = id ? null : soundFor(input.type);
  redirect(sound ? `/transactions/${target}?saved=${sound}` : `/transactions/${target}`);
}

export async function reverseTransactionAction(
  _previous: TxActionState,
  formData: FormData,
): Promise<TxActionState> {
  const context = await authorize("transaction:reverse");
  if (!context) return DENIED;

  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "");

  try {
    const result = await reverseTransaction(id, reason, {
      businessId: context.business.id,
      actor: context.user.id,
      timeZone: context.business.timezone,
    });
    if (!result.ok) return { status: "error", errors: result.errors };
  } catch (error) {
    console.error("reverseTransaction failed", error);
    return { status: "error", errors: [{ field: "form", code: "generic" }] };
  }

  revalidatePath("/", "layout");
  redirect(`/transactions/${id}`);
}

export async function verifyTransactionAction(formData: FormData): Promise<void> {
  const context = await authorize("verification:write");
  const id = String(formData.get("id") ?? "");
  if (!context) redirect("/");

  const status = String(formData.get("verificationStatus") ?? "");
  const source = String(formData.get("verificationSource") ?? "manual_entry");
  const evidenceRef = String(formData.get("evidenceRef") ?? "");
  const note = String(formData.get("note") ?? "");

  if (!id || !isVerificationStatus(status)) redirect(`/transactions/${id}`);

  // setVerification only touches a row in this business; a foreign id is a no-op.
  await setVerification(
    id,
    status,
    (VERIFICATION_SOURCES as readonly string[]).includes(source)
      ? (source as VerificationSource)
      : "manual_entry",
    evidenceRef,
    note,
    context.user.id,
    context.business.id,
  );

  revalidatePath(`/transactions/${id}`);
  redirect(`/transactions/${id}`);
}

export async function attachFileAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  const id = String(formData.get("id") ?? "");
  if (!context) redirect("/");

  // An attachment may only hang off a transaction this business owns.
  const transaction = await getTransaction(context.business.id, id);
  if (!transaction) redirect("/transactions");

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    redirect(`/transactions/${id}?attach=empty`);
  }

  // Size and type are checked against the file's own bytes, not its name or the
  // Content-Type the browser claimed.
  const bytes = Buffer.from(await file.arrayBuffer());
  const verdict = validateUpload({ size: file.size, declaredType: file.type, bytes });
  if (!verdict.ok) {
    redirect(`/transactions/${id}?attach=${verdict.reason}`);
  }

  // Files live under the session's business id; the stored name is generated and
  // the extension comes from the sniffed type, never from the uploaded filename.
  const storedName = newStoredName(newId(), verdict.ext);
  // The store owns the location and the path guards; this action only decides
  // what the file is and which business owns it.
  const store = await getAttachmentStore();
  await store.write(context.business.id, storedName, bytes);

  await run(
    `INSERT INTO attachments (id, business_id, transaction_id, party_id, filename, mime, size_bytes, stored_name, created_at, created_by)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
    [
      newId(),
      context.business.id,
      id,
      // The original name is kept for display only, with control characters and
      // separators flattened so it cannot confuse a download or a header.
      file.name.replace(/[\\/\u0000-\u001f\u007f]/g, "_").slice(0, 180),
      verdict.mime,
      file.size,
      storedName,
      nowIso(),
      context.user.id,
    ],
  );

  await logAudit(context.business.id, "transaction", id, "attachment_added", context.user.id, `Attached ${file.name}`, {
    filename: file.name,
    size: file.size,
  });

  revalidatePath(`/transactions/${id}`);
  redirect(`/transactions/${id}`);
}
