/**
 * Turning a folder listing into work.
 *
 * The browser can list a folder the person opened, and nothing more: there is no
 * watcher, no persisted permission and no access after the tab closes. So a
 * "synchronisation" here is an on-demand pass over that folder, compared with
 * what was read last time, which is why this module is a pure diff rather than a
 * daemon.
 *
 * The comparison is deliberately conservative:
 *
 *   - a file is only re-read when its bytes could have changed (size, modified
 *     time, and — when both sides have one — the content hash);
 *   - a timestamp-only touch is not a change, so saving a file without editing it
 *     does not create a second document;
 *   - two paths with the same content hash are one document, so the same invoice
 *     in "Invoices" and "Invoices 2026" is read once.
 *
 * Nothing here decides what a file means. That is still the intake pipeline's
 * job, after a person's permission has been checked.
 */

export const FOLDER_FILE = /\.(?:pdf|png|jpe?g|webp|txt)$/i;

/** A pass is bounded: a folder with ten thousand files is not read on a phone. */
export const MAX_FOLDER_FILES = 100;
export const MAX_FOLDER_FILE_BYTES = 25 * 1024 * 1024;

export type FolderEntryStatus = "new" | "reading" | "ready" | "failed" | "changed";

export interface ScannedFile {
  path: string;
  size: number;
  /** Epoch milliseconds from the file itself, when the platform reports one. */
  modifiedAt: number | null;
  /** SHA-256 of the bytes, or null when the file could not be hashed. */
  hash: string | null;
}

export interface IndexedFile {
  path: string;
  size: number;
  modifiedAt: number | null;
  hash: string | null;
  status: FolderEntryStatus;
}

export interface FolderDuplicate {
  path: string;
  /** The path already holding this content, in this folder or another one. */
  ofPath: string;
}

export interface FolderPlan {
  added: ScannedFile[];
  changed: ScannedFile[];
  unchanged: number;
  removed: string[];
  duplicates: FolderDuplicate[];
  skippedLarge: string[];
  /** Files the folder held but this build does not read. */
  ignored: number;
  /** True when the pass saw the whole folder, so `removed` can be trusted. */
  complete: boolean;
  found: number;
}

function indexKey(folderLabel: string, path: string): string {
  return `${folderLabel}\u0000${path}`;
}

/**
 * Compares a fresh listing with the index.
 *
 * `known` covers the whole business (every folder the person opened), so the
 * duplicate check works across folders; `folder` says which folder this pass
 * belongs to, so `removed` only speaks about this one.
 */
export function planFolderSync(
  scanned: ScannedFile[],
  known: IndexedFile[],
  options: {
    folder: string;
    complete?: boolean;
    /** Files with the same content in other folders, for cross-folder duplicates. */
    knownElsewhere?: { path: string; folder: string; hash: string }[];
  } = { folder: "" },
): FolderPlan {
  const folder = options.folder;
  const complete = options.complete ?? scanned.length < MAX_FOLDER_FILES;
  const skippedLarge: string[] = [];
  const seenInPass = new Map<string, string>();
  const knownByPath = new Map<string, IndexedFile>();
  const knownHashToPath = new Map<string, string>();

  for (const entry of known) {
    knownByPath.set(entry.path, entry);
    if (entry.hash && !knownHashToPath.has(entry.hash)) {
      knownHashToPath.set(entry.hash, entry.path);
    }
  }
  for (const entry of options.knownElsewhere ?? []) {
    if (entry.hash && !knownHashToPath.has(entry.hash)) {
      knownHashToPath.set(entry.hash, `${entry.folder}/${entry.path}`);
    }
  }

  const added: ScannedFile[] = [];
  const changed: ScannedFile[] = [];
  const duplicates: FolderDuplicate[] = [];
  let unchanged = 0;
  let ignored = 0;
  const scannedPaths = new Set<string>();

  // Attention order matters: a path already in the index wins over a new one, so
  // an edited original is read before a stray copy, and the shorter of two equal
  // names wins so "INV-1001.pdf" represents "INV-1001-copy.pdf". Duplicate
  // detection then reports the copy, not the original.
  const rank = (candidate: string) => (knownByPath.has(candidate) ? 0 : 1);
  const ordered = [...scanned].sort(
    (a, b) =>
      rank(a.path) - rank(b.path) ||
      a.path.length - b.path.length ||
      a.path.localeCompare(b.path),
  );
  for (const file of ordered) {
    if (!FOLDER_FILE.test(file.path)) {
      ignored += 1;
      continue;
    }
    if (file.size > MAX_FOLDER_FILE_BYTES) {
      skippedLarge.push(file.path);
      continue;
    }
    scannedPaths.add(file.path);

    const previous = knownByPath.get(file.path);
    if (previous) {
      const sameBytes = file.hash && previous.hash ? file.hash === previous.hash : null;
      const sameMeta =
        previous.size === file.size &&
        (previous.modifiedAt ?? null) === (file.modifiedAt ?? null);

      if (sameBytes === true) {
        // Touched but not edited: nothing to read again.
        unchanged += 1;
        continue;
      }
      if (sameBytes === false) {
        changed.push(file);
        if (file.hash && !seenInPass.has(file.hash)) seenInPass.set(file.hash, file.path);
        continue;
      }
      if (sameMeta) {
        unchanged += 1;
        continue;
      }
      changed.push(file);
      if (file.hash && !seenInPass.has(file.hash)) seenInPass.set(file.hash, file.path);
      continue;
    }

    // A path Ledger has not seen in this folder. Two identical invoices under
    // different names are one document, so the second is reported, not queued.
    if (file.hash) {
      const earlier = seenInPass.get(file.hash) ?? knownHashToPath.get(file.hash) ?? null;
      if (earlier && earlier !== file.path) {
        duplicates.push({ path: file.path, ofPath: earlier });
        continue;
      }
      seenInPass.set(file.hash, file.path);
    }
    added.push(file);
  }

  const removed = complete
    ? known
        .filter((entry) => !scannedPaths.has(entry.path))
        .map((entry) => entry.path)
    : [];

  return {
    added,
    changed,
    unchanged,
    removed,
    duplicates,
    skippedLarge,
    ignored,
    complete,
    found: added.length + changed.length + unchanged + duplicates.length,
  };
}

/** What the queue shows for one file. */
export function isPending(status: FolderEntryStatus): boolean {
  return status === "new" || status === "changed" || status === "reading";
}

/**
 * A file that failed is retried by hand, not by a loop: the person can see the
 * class of failure and the attempt count, and either fix the file or retry.
 */
export function retryHint(status: FolderEntryStatus, attempts: number): string | null {
  if (status !== "failed") return null;
  if (attempts >= 3) return "Failed 3 times. Check the file, or remove it from the index.";
  return attempts <= 1 ? "Failed once. Retry when you are ready." : "Failed again. Retry when you are ready.";
}

/** The stable identity of one file inside one folder. */
export function entryKey(folder: string, path: string): string {
  return indexKey(folder, path);
}
