"use server";

/**
 * Folder synchronisation actions.
 *
 * A pass is: list (in the browser), plan (here), read one file at a time (the
 * existing intake pipeline), and record each result. There is no watcher and no
 * background job, so every call happens because a person opened a folder or
 * pressed a button, and the screen says exactly that.
 *
 * The permission is checked on every call, not only when the panel opened. A
 * revoked folder cannot be indexed or read by replaying a request: the source
 * row is read again here.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { authorize } from "@/lib/auth/context";
import type { Permission } from "@/lib/auth/permissions";
import {
  clearFolderIndex,
  listAllFolderEntries,
  listFolderEntries,
  removeFolderEntries,
  setFolderEntryResult,
  toIndexed,
  upsertFolderEntry,
} from "@/lib/acquisition/folder-store";
import {
  MAX_FOLDER_FILES,
  planFolderSync,
  type ScannedFile,
} from "@/lib/acquisition/folder";
import {
  classifySyncError,
  describeRun,
  runOutcome,
  type SyncErrorClass,
} from "@/lib/acquisition/sync";
import { beginRun, finishRun, noteSyncFailure, noteSyncSuccess } from "@/lib/acquisition/sync-store";
import {
  connectSource,
  disconnectSource,
  getSourceState,
  recordAttempt,
  recordError,
  recordSuccess,
} from "@/lib/acquisition/store";
import { sourceDescriptor } from "@/lib/acquisition/registry";
import { readIntakeAction, type IntakeReadState } from "./intake";

const WRITE: Permission = "transaction:write";

const EMPTY_READ: IntakeReadState = {
  status: "idle",
  text: "",
  drafts: [],
  document: null,
  source: "document",
};

function text(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

async function folderGranted(businessId: string): Promise<boolean> {
  const state = await getSourceState(businessId, "folder");
  return state?.status === "connected" && state.permission === "granted";
}

function parseScanned(raw: string): ScannedFile[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed.slice(0, MAX_FOLDER_FILES) : [];
  const files: ScannedFile[] = [];
  for (const value of list) {
    if (!value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    const path = typeof entry.path === "string" ? entry.path.slice(0, 300) : "";
    if (!path) continue;
    const size = Number(entry.size);
    const modifiedAt = entry.modifiedAt === null ? null : Number(entry.modifiedAt);
    const hash = typeof entry.hash === "string" && /^[0-9a-f]{16,64}$/i.test(entry.hash)
      ? entry.hash.toLowerCase()
      : null;
    files.push({
      path,
      size: Number.isFinite(size) ? Math.max(0, Math.trunc(size)) : 0,
      modifiedAt: modifiedAt !== null && Number.isFinite(modifiedAt) ? Math.trunc(modifiedAt) : null,
      hash,
    });
  }
  return files;
}

export interface FolderPlanState {
  status: "idle" | "error" | "ok";
  message?: string;
  folder?: string;
  added: string[];
  changed: string[];
  unchanged: number;
  removed: number;
  duplicates: { path: string; ofPath: string }[];
  skippedLarge: string[];
  ignored: number;
  complete: boolean;
  summary?: string;
}

const EMPTY_PLAN: FolderPlanState = {
  status: "idle",
  added: [],
  changed: [],
  unchanged: 0,
  removed: 0,
  duplicates: [],
  skippedLarge: [],
  ignored: 0,
  complete: false,
};

/**
 * Compares a listing with the index and queues what needs reading.
 *
 * Nothing is read here. The files stay in the folder; the browser still holds
 * the handles, and it will read only the paths this returns.
 */
export async function planFolderSyncAction(
  _previous: FolderPlanState,
  formData: FormData,
): Promise<FolderPlanState> {
  const context = await authorize(WRITE);
  if (!context) return { ...EMPTY_PLAN, status: "error", message: "forbidden" };

  const businessId = context.business.id;
  if (!(await folderGranted(businessId))) {
    return { ...EMPTY_PLAN, status: "error", message: "notConnected" };
  }

  const folder = text(formData, "folder").slice(0, 80) || "Folder";
  const raw = text(formData, "files");
  const fullListing = text(formData, "complete") === "1";
  const scannedFiles = parseScanned(raw);
  const complete = fullListing && scannedFiles.length < MAX_FOLDER_FILES;

  const runId = await beginRun({ businessId, sourceType: "folder" });
  await recordAttempt(businessId, "folder");

  try {
    const [indexed, all] = await Promise.all([
      listFolderEntries(businessId, folder),
      listAllFolderEntries(businessId),
    ]);

    const plan = planFolderSync(scannedFiles, toIndexed(indexed), {
      folder,
      complete,
      knownElsewhere: all
        .filter((entry) => entry.folder_label !== folder && entry.content_hash)
        .map((entry) => ({
          path: entry.path,
          folder: entry.folder_label,
          hash: entry.content_hash as string,
        })),
    });

    for (const file of plan.added) {
      await upsertFolderEntry({ businessId, folderLabel: folder, file, status: "new" });
    }
    for (const file of plan.changed) {
      await upsertFolderEntry({ businessId, folderLabel: folder, file, status: "changed" });
    }
    const removed = await removeFolderEntries({ businessId, folderLabel: folder, paths: plan.removed });

    const counts = {
      found: plan.found,
      added: plan.added.length,
      changed: plan.changed.length,
      duplicates: plan.duplicates.length,
      failed: plan.skippedLarge.length,
    };

    await finishRun({
      businessId,
      runId,
      outcome: runOutcome(counts),
      ...counts,
      detail: describeRun(counts),
    });
    await noteSyncSuccess({ businessId, sourceType: "folder", cursor: folder });
    await recordSuccess({ businessId, sourceType: "folder", discovered: 0 });

    revalidatePath("/sources");
    revalidatePath("/intake");

    return {
      status: "ok",
      folder,
      added: plan.added.map((file) => file.path),
      changed: plan.changed.map((file) => file.path),
      unchanged: plan.unchanged,
      removed,
      duplicates: plan.duplicates,
      skippedLarge: plan.skippedLarge,
      ignored: plan.ignored,
      complete,
      summary: describeRun(counts),
    };
  } catch (error) {
    const failure = await noteSyncFailure({
      businessId,
      sourceType: "folder",
      code: "network",
      detail: error instanceof Error ? error.message : "scan failed",
    });
    await recordError({ businessId, sourceType: "folder", error: failure.errorClass });
    await finishRun({
      businessId,
      runId,
      outcome: "failed",
      found: 0,
      added: 0,
      changed: 0,
      duplicates: 0,
      failed: 1,
      errorClass: failure.errorClass,
      detail: error instanceof Error ? error.message.slice(0, 200) : "scan failed",
    });
    return { ...EMPTY_PLAN, status: "error", message: "generic" };
  }
}

export interface FolderFileState {
  status: "idle" | "error" | "ok";
  message?: string;
  path?: string;
  documentId?: string | null;
  duplicate?: string | null;
  errorClass?: SyncErrorClass;
  text?: string;
  drafts: {
    amountMinor: number | null;
    partyName: string | null;
    type: string | null;
    status: string;
  }[];
}

/**
 * Reads one file the browser still holds.
 *
 * The reading is the existing intake pipeline, called with the same form shape
 * the single-file panel posts. This action only records how it went, so a
 * failure is visible on the file rather than disappearing into a console.
 */
export async function readFolderFileAction(
  _previous: FolderFileState,
  formData: FormData,
): Promise<FolderFileState> {
  const context = await authorize(WRITE);
  if (!context) return { status: "error", message: "forbidden", drafts: [] };

  const businessId = context.business.id;
  const folder = text(formData, "folder").slice(0, 80) || "Folder";
  const path = text(formData, "path").slice(0, 300);
  if (!path) return { status: "error", message: "empty", drafts: [] };

  if (!(await folderGranted(businessId))) {
    return { status: "error", message: "notConnected", drafts: [] };
  }

  const readForm = new FormData();
  const file = formData.get("file");
  const source = text(formData, "source") === "image" ? "image" : "document";
  if (file instanceof File && file.size > 0) readForm.set("file", file);
  readForm.set("source", source);
  readForm.set("ocrText", text(formData, "ocrText"));
  readForm.set("ocrConfidence", text(formData, "ocrConfidence"));
  readForm.set("ocrRotation", text(formData, "ocrRotation"));

  try {
    const read = await readIntakeAction(EMPTY_READ, readForm);

    if (read.status === "error") {
      const errorClass = classifySyncError(read.message);
      await setFolderEntryResult({
        businessId,
        folderLabel: folder,
        path,
        status: "failed",
        errorClass,
      });
      const failure = await noteSyncFailure({
        businessId,
        sourceType: "folder",
        code: read.message ?? "generic",
      });
      await recordError({ businessId, sourceType: "folder", error: errorClass });
      revalidatePath("/sources");
      revalidatePath("/intake");
      return {
        status: "error",
        message: read.message ?? "generic",
        path,
        errorClass: failure.errorClass,
        drafts: [],
      };
    }

    const drafts = read.drafts.map((draft) => ({
      amountMinor: draft.plan.amountMinor,
      partyName: draft.plan.partyName,
      type: draft.plan.type,
      status: draft.plan.status,
    }));

    await setFolderEntryResult({
      businessId,
      folderLabel: folder,
      path,
      status: "ready",
      documentId: read.document?.id ?? null,
      itemCount: drafts.length,
      errorClass: null,
    });
    await noteSyncSuccess({ businessId, sourceType: "folder", cursor: folder });
    await recordSuccess({
      businessId,
      sourceType: "folder",
      discovered: drafts.length > 0 ? 1 : 0,
    });

    revalidatePath("/sources");
    revalidatePath("/intake");
    return {
      status: "ok",
      path,
      documentId: read.document?.id ?? null,
      duplicate: read.document?.duplicate?.basis ?? null,
      text: read.text.slice(0, 2000),
      drafts,
    };
  } catch (error) {
    const errorClass = classifySyncError("generic");
    await setFolderEntryResult({
      businessId,
      folderLabel: folder,
      path,
      status: "failed",
      errorClass,
    });
    await noteSyncFailure({ businessId, sourceType: "folder", code: "generic", detail: String(error) });
    return { status: "error", message: "generic", path, errorClass, drafts: [] };
  }
}

/** Connects the folder source and comes back to the page that asked. */
export async function connectFolderAction(): Promise<void> {
  const context = await authorize(WRITE);
  if (!context) redirect("/sources?error=forbidden");

  const descriptor = sourceDescriptor("folder");
  await connectSource({
    businessId: context.business.id,
    actor: context.user.id,
    sourceType: "folder",
    permission: "granted",
    scopeLabel: descriptor?.reads ?? "A folder you open",
  });
  revalidatePath("/sources");
  revalidatePath("/intake");
  redirect("/sources?connected=folder#folder");
}

/**
 * Revokes folder access and deletes the index.
 *
 * The documents already imported stay: they are the evidence behind prepared
 * drafts, and deleting them would break the audit trail. The list of file names
 * does go, because that is what revocation means.
 */
export async function revokeFolderAction(): Promise<void> {
  const context = await authorize(WRITE);
  if (!context) redirect("/sources?error=forbidden");

  const businessId = context.business.id;
  await disconnectSource({
    businessId,
    actor: context.user.id,
    sourceType: "folder",
    purge: true,
  });
  await clearFolderIndex(businessId, context.user.id);
  revalidatePath("/sources");
  revalidatePath("/intake");
  redirect("/sources?disconnected=folder#folder");
}
