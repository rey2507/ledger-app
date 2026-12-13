"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/icons";
import { FOLDER_FILE, MAX_FOLDER_FILES, MAX_FOLDER_FILE_BYTES } from "@/lib/acquisition/folder";
import {
  connectFolderAction,
  planFolderSyncAction,
  readFolderFileAction,
  revokeFolderAction,
  type FolderFileState,
  type FolderPlanState,
} from "@/lib/actions/folder-sync";
import { readImageFile } from "@/components/intake/ocr-client";
import { formatMoney } from "@/lib/money";
import { getTranslator, type Locale } from "@/lib/i18n";

/**
 * A folder the person opens, indexed rather than rescanned blindly.
 *
 * The browser lists the folder once, per file hash is computed here, and the
 * server compares that listing with what it read last time. Only new, changed or
 * previously failed files are queued; the rest are reported as unchanged.
 *
 * There is no watcher: the File System Access API has none, and pretending
 * otherwise would be a lie on a screen about automatic sync. Every pass happens
 * because a person pressed something, and the panel says so.
 */

interface FileHandleLike {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
}
interface DirectoryHandleLike {
  name: string;
  values(): AsyncIterableIterator<FileHandleLike | { kind: "directory"; name: string }>;
}
type DirectoryPicker = (options?: { mode?: "read" }) => Promise<DirectoryHandleLike>;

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

const EMPTY_FILE: FolderFileState = { status: "idle", drafts: [] };

type RowStatus = "queued" | "reading" | "ready" | "failed";

interface Row {
  path: string;
  status: RowStatus;
  message?: string;
  drafts?: FolderFileState["drafts"];
  text?: string;
  duplicate?: string | null;
}

async function sha256(file: File): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    // A file that cannot be hashed is still readable; the server falls back to
    // size and modified time for change detection.
    return null;
  }
}

function isImageFile(name: string, type: string): boolean {
  return /^image\//.test(type) || /\.(png|jpe?g|webp)$/i.test(name);
}

export function FolderSync({
  locale,
  connected,
  languages,
}: {
  locale: Locale;
  connected: boolean;
  languages: string[];
}) {
  const t = getTranslator(locale);
  // The picker is read in the browser only: this component is rendered on the
  // server first, where `window` does not exist. `null` means "not checked yet",
  // so an unsupported notice never flashes before the browser has answered.
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => {
    setSupported(typeof (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker === "function");
  }, []);

  const handles = useRef(new Map<string, FileHandleLike>());
  const running = useRef(false);
  const [busy, setBusy] = useState<"scan" | "read" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [plan, setPlan] = useState<FolderPlanState | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [confirmingRevoke, setConfirmingRevoke] = useState(false);

  const queued = rows.filter((row) => row.status === "queued").length;
  const failed = rows.filter((row) => row.status === "failed").length;
  const ready = rows.filter((row) => row.status === "ready").length;

  function update(path: string, next: Partial<Row>): void {
    setRows((current) =>
      current.map((row) => (row.path === path ? { ...row, ...next } : row)),
    );
  }

  async function scan(): Promise<void> {
    const picker = (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
    if (!picker) return;
    setProblem(null);
    setBusy("scan");
    setRows([]);
    setPlan(null);
    handles.current.clear();

    try {
      const directory = await picker({ mode: "read" });
      const listed: { name: string; handle: FileHandleLike }[] = [];
      let capped = false;
      for await (const entry of directory.values()) {
        if (entry.kind !== "file") continue;
        if (!FOLDER_FILE.test(entry.name)) continue;
        if (listed.length >= MAX_FOLDER_FILES) {
          capped = true;
          break;
        }
        listed.push({ name: entry.name, handle: entry });
      }
      listed.sort((a, b) => a.name.localeCompare(b.name));

      const scanned: { path: string; size: number; modifiedAt: number; hash: string | null }[] = [];
      for (const entry of listed) {
        const file = await entry.handle.getFile();
        if (file.size > MAX_FOLDER_FILE_BYTES) {
          // Still listed, so the panel can say why it was skipped.
          scanned.push({ path: entry.name, size: file.size, modifiedAt: file.lastModified, hash: null });
          continue;
        }
        scanned.push({
          path: entry.name,
          size: file.size,
          modifiedAt: file.lastModified,
          hash: await sha256(file),
        });
        handles.current.set(entry.name, entry.handle);
      }

      const form = new FormData();
      form.set("folder", directory.name);
      form.set("files", JSON.stringify(scanned));
      form.set("complete", capped ? "0" : "1");

      const result = await planFolderSyncAction(EMPTY_PLAN, form);
      if (result.status !== "ok") {
        setProblem(t("folder.error.generic"));
        return;
      }

      setFolder(result.folder ?? directory.name);
      setPlan(result);
      const queue = [...result.added, ...result.changed];
      setRows(queue.map((path) => ({ path, status: "queued" })));
    } catch (error) {
      // Closing the picker is a decision, not a failure: say nothing.
      if (error instanceof DOMException && error.name === "AbortError") return;
      setProblem(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? t("folder.error.permission")
          : t("intake.folder.unsupported"),
      );
    } finally {
      setBusy(null);
    }
  }

  async function read(path: string): Promise<void> {
    const handle = handles.current.get(path);
    if (!handle || !folder) {
      update(path, { status: "failed", message: t("folder.error.gone") });
      return;
    }
    update(path, { status: "reading", message: undefined });
    try {
      const file = await handle.getFile();
      const form = new FormData();
      form.set("folder", folder);
      form.set("path", path);
      form.set("file", file);

      if (isImageFile(path, file.type)) {
        form.set("source", "image");
        try {
          const reading = await readImageFile(file, languages);
          form.set("ocrText", reading.text.slice(0, 20_000));
          form.set("ocrConfidence", String(Math.round(reading.confidence)));
          form.set("ocrRotation", String(reading.rotation));
        } catch {
          update(path, { status: "failed", message: t("intake.upload.error.ocrFailed") });
          return;
        }
      } else {
        form.set("source", "document");
      }

      const result = await readFolderFileAction(EMPTY_FILE, form);
      if (result.status === "ok") {
        update(path, {
          status: "ready",
          drafts: result.drafts,
          text: result.text,
          duplicate: result.duplicate ?? null,
          message: undefined,
        });
      } else {
        update(path, {
          status: "failed",
          message:
            result.message === "notConnected"
              ? t("folder.error.permission")
              : t("folder.error.generic"),
        });
      }
    } catch {
      update(path, { status: "failed", message: t("folder.error.generic") });
    }
  }

  async function readAll(): Promise<void> {
    if (running.current) return;
    running.current = true;
    setBusy("read");
    try {
      for (const row of rows.filter((entry) => entry.status === "queued")) {
        // Run sequentially: one document read at a time keeps the phone
        // responsive and makes a failure easy to attribute.
        await read(row.path);
      }
    } finally {
      running.current = false;
      setBusy(null);
    }
  }

  if (!connected) {
    return (
      <div className="rounded-field border border-dashed border-line-strong bg-paper/50 px-3.5 py-3">
        <p className="text-[12px] font-medium text-ink">{t("folder.connect")}</p>
        <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-soft">{t("folder.connectHint")}</p>
        <form action={connectFolderAction} className="mt-2.5">
          <button type="submit" className="btn-primary h-9 text-[12px]">
            <Icon name="check" className="size-3.5" />
            {t("folder.connectAction")}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[12px] font-medium text-ink">{t("folder.accessOn")}</p>
          <p className="mt-0.5 max-w-[62ch] text-[11.5px] leading-relaxed text-ink-soft">
            {t("folder.hint")}
          </p>
        </div>
        <form
          action={revokeFolderAction}
          onSubmit={(event) => {
            // Two presses, one form: the button keeps focus, and the label and
            // the line below it say what the second press will do.
            if (confirmingRevoke) return;
            event.preventDefault();
            setConfirmingRevoke(true);
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setConfirmingRevoke(false);
            }
          }}
        >
          <button
            type="submit"
            aria-describedby={confirmingRevoke ? "folder-revoke-hint" : undefined}
            className={`btn-ghost h-8 px-2 text-[11.5px] ${confirmingRevoke ? "text-negative" : "text-ink-soft"}`}
          >
            {confirmingRevoke ? t("folder.revokeConfirmAction") : t("folder.revoke")}
          </button>
        </form>
      </div>

      {confirmingRevoke && (
        <p id="folder-revoke-hint" role="alert" className="text-[11.5px] leading-relaxed text-ink-soft">
          {t("folder.revokeConfirm")}{" "}
          <button
            type="button"
            onClick={() => setConfirmingRevoke(false)}
            className="text-accent-ink underline underline-offset-4"
          >
            {t("folder.revokeCancel")}
          </button>
        </p>
      )}

      <div aria-busy={busy !== null} className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={scan}
          disabled={supported !== true || busy !== null}
          className="btn-secondary h-9 px-3 text-[12px]"
        >
          <Icon name="file" className="size-3.5" />
          {busy === "scan" ? t("folder.scanning") : folder ? t("folder.rescan") : t("folder.open")}
        </button>
        {queued > 0 && (
          <button
            type="button"
            onClick={readAll}
            disabled={busy !== null}
            className="btn-primary h-9 px-3 text-[12px]"
          >
            <Icon name="upload" className="size-3.5" />
            {busy === "read" ? t("folder.reading") : t("folder.readAll", { n: queued })}
          </button>
        )}
        {failed > 0 && busy === null && (
          <button
            type="button"
            onClick={readAll}
            className="btn-secondary h-9 px-3 text-[12px]"
          >
            {t("folder.retryFailed", { n: failed })}
          </button>
        )}
      </div>

      {supported === false && (
        <p className="text-[11px] text-ink-faint">{t("intake.folder.unsupported")}</p>
      )}
      {problem && (
        <p role="alert" className="text-[11.5px] text-negative">
          {problem}
        </p>
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {busy === "scan"
          ? t("folder.scanning")
          : busy === "read"
            ? t("folder.reading")
            : plan
              ? `${plan.summary ?? t("folder.nothingNew")}. ${t("folder.announce.done", { ready, failed })}`
              : ""}
      </p>

      {plan && folder && (
        <div className="rounded-field border border-line bg-paper/50 px-3 py-2.5 text-[11.5px] leading-relaxed text-ink-soft">
          <p className="font-medium text-ink">
            {folder} · {plan.summary ?? t("folder.nothingNew")}
          </p>
          <p className="mt-0.5">
            {t("folder.counts", {
              added: String(plan.added.length),
              changed: String(plan.changed.length),
              unchanged: String(plan.unchanged),
            })}
            {plan.duplicates.length > 0 && ` · ${t("folder.duplicateCount", { n: plan.duplicates.length })}`}
            {plan.skippedLarge.length > 0 && ` · ${t("folder.skippedCount", { n: plan.skippedLarge.length })}`}
            {plan.removed > 0 && ` · ${t("folder.removedCount", { n: plan.removed })}`}
          </p>
          {!plan.complete && <p className="mt-1 text-ink-faint">{t("folder.partial")}</p>}
        </div>
      )}

      {rows.length > 0 && (
        <ul className="divide-y divide-line rounded-field border border-line">
          {rows.map((row) => {
            const draft = row.drafts?.[0];
            return (
              <li key={row.path} className="px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 truncate text-[12px] text-ink">{row.path}</span>
                  <span
                    className={
                      row.status === "failed"
                        ? "text-[11px] text-negative"
                        : row.status === "ready"
                          ? "text-[11px] text-positive"
                          : "text-[11px] text-ink-faint"
                    }
                  >
                    {row.status === "queued"
                      ? t("folder.queued")
                      : row.status === "reading"
                        ? t("folder.readingOne")
                        : row.status === "ready"
                          ? row.duplicate
                            ? t("folder.duplicateOne")
                            : t("folder.ready")
                          : row.message ?? t("folder.failed")}
                  </span>
                </div>
                {row.status === "ready" && draft && (
                  <p className="mt-1 text-[11px] text-ink-soft">
                    {draft.amountMinor !== null ? `${formatMoney(draft.amountMinor, locale)} · ` : ""}
                    {draft.partyName ?? t("folder.noParty")} ·{" "}
                    {row.drafts && row.drafts.length > 1
                      ? t("folder.drafts", { n: row.drafts.length })
                      : t("folder.draft")}
                  </p>
                )}
                <div className="mt-1 flex flex-wrap gap-2">
                  {row.status === "ready" && row.text && (
                    <Link
                      href={`/intake?${new URLSearchParams({ text: `${draft?.partyName ?? ""} ${row.text}`.slice(0, 1900) }).toString()}`}
                      className="text-[11px] text-accent-ink underline-offset-4 hover:underline"
                    >
                      {t("folder.openAdd")}
                    </Link>
                  )}
                  {row.status === "failed" && (
                    <button
                      type="button"
                      onClick={() => read(row.path)}
                      disabled={busy !== null}
                      className="inline-flex min-h-6 items-center text-[11px] text-accent-ink underline-offset-4 hover:underline"
                    >
                      {t("folder.retry")}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="text-[11px] leading-relaxed text-ink-faint">{t("folder.notWatched")}</p>
    </div>
  );
}
