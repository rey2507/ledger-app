import "server-only";

import fs from "node:fs/promises";
import {
  businessUploadDir,
  isSafeBusinessId,
  newStoredName,
  resolveStoredFile,
  resolveSupportScreenshotFile,
  SUPPORT_SCREENSHOT_NAMESPACE,
  supportScreenshotDir,
} from "@/lib/storage";
import { uploadRoot as configuredUploadRoot } from "@/lib/config/paths";

/**
 * The evidence store.
 *
 * This is the seam between Khata and where evidence bytes live. Two
 * implementations, one contract:
 *
 *   filesystem  a directory on the durable volume (Node.js host, local dev).
 *   r2          a Cloudflare R2 bucket (the published Worker runtime, which has
 *               no writable filesystem at all).
 *
 * Both keep the same rules: the key is generated, never client-supplied; the
 * business partition comes from the session; a name that would leave the
 * caller's partition is refused before any I/O. Nothing else in the application
 * may touch evidence bytes directly.
 */
export interface AttachmentStore {
  /** Stable identifier for logs and the health endpoint. */
  readonly kind: "filesystem" | "r2";
  write(businessId: string, storedName: string, bytes: Uint8Array): Promise<void>;
  read(businessId: string, storedName: string): Promise<Buffer>;
  /**
   * Support screenshots use a namespace of their own. These methods are only
   * called by the report service; no public route reads or lists them.
   */
  writeSupportScreenshot(businessId: string, storedName: string, bytes: Uint8Array): Promise<void>;
  readSupportScreenshot(businessId: string, storedName: string): Promise<Buffer>;
  deleteSupportScreenshot(businessId: string, storedName: string): Promise<void>;
  /** Proves the store is writable, for the readiness endpoint. */
  probe(): Promise<void>;
}

/**
 * A stored name that does not resolve inside the owning business's directory.
 *
 * Callers must treat this as "not found", not as an outage: a traversal attempt
 * and a missing file are indistinguishable to the client, and neither is a 500.
 */
export class UnsafeEvidencePathError extends Error {
  constructor() {
    super("unsafe evidence path");
    this.name = "UnsafeEvidencePathError";
  }
}

const STORED_NAME = /^[A-Za-z0-9-]{8,64}\.[A-Za-z0-9]{1,10}$/;

/** The same guard the filesystem store applies through `resolveStoredFile`. */
export function isSafeEvidenceKey(businessId: string, storedName: string): boolean {
  return isSafeBusinessId(businessId) && STORED_NAME.test(storedName);
}

function supportScreenshotKey(businessId: string, storedName: string): string {
  return `${businessId}/${SUPPORT_SCREENSHOT_NAMESPACE}/${storedName}`;
}

const filesystemStore: AttachmentStore = {
  kind: "filesystem",

  async write(businessId, storedName, bytes) {
    // Resolve through the same guard the read path uses: an unsafe business id
    // or stored name is rejected before a directory is created.
    const target = resolveStoredFile(businessId, storedName);
    if (!target) throw new UnsafeEvidencePathError();

    await fs.mkdir(businessUploadDir(businessId), { recursive: true, mode: 0o700 });
    await fs.writeFile(target, bytes, { mode: 0o600 });
  },

  async read(businessId, storedName) {
    const target = resolveStoredFile(businessId, storedName);
    if (!target) throw new UnsafeEvidencePathError();
    return fs.readFile(target);
  },

  async writeSupportScreenshot(businessId, storedName, bytes) {
    const target = resolveSupportScreenshotFile(businessId, storedName);
    if (!target) throw new UnsafeEvidencePathError();

    await fs.mkdir(supportScreenshotDir(businessId), { recursive: true, mode: 0o700 });
    await fs.writeFile(target, bytes, { mode: 0o600 });
  },

  async readSupportScreenshot(businessId, storedName) {
    const target = resolveSupportScreenshotFile(businessId, storedName);
    if (!target) throw new UnsafeEvidencePathError();
    return fs.readFile(target);
  },

  async deleteSupportScreenshot(businessId, storedName) {
    const target = resolveSupportScreenshotFile(businessId, storedName);
    if (!target) throw new UnsafeEvidencePathError();
    try {
      await fs.unlink(target);
    } catch (error) {
      // A missing file already satisfies the deletion request.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  },

  async probe() {
    const root = configuredUploadRoot();
    await fs.mkdir(root, { recursive: true });
    const file = `${root}/.health-${process.pid}-${Date.now()}`;
    await fs.writeFile(file, "ok", { mode: 0o600 });
    await fs.unlink(file);
  },
};

interface R2ObjectBodyLike {
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  put(key: string, value: Uint8Array): Promise<unknown>;
  get(key: string): Promise<R2ObjectBodyLike | null>;
  delete(key: string): Promise<unknown>;
}

export function createR2Store(bucket: R2BucketLike): AttachmentStore {
  return {
    kind: "r2",

    async write(businessId, storedName, bytes) {
      if (!isSafeEvidenceKey(businessId, storedName)) throw new UnsafeEvidencePathError();
      await bucket.put(`${businessId}/${storedName}`, bytes);
    },

    async read(businessId, storedName) {
      if (!isSafeEvidenceKey(businessId, storedName)) throw new UnsafeEvidencePathError();
      const object = await bucket.get(`${businessId}/${storedName}`);
      if (!object) throw new Error("evidence object not found");
      return Buffer.from(await object.arrayBuffer());
    },

    async writeSupportScreenshot(businessId, storedName, bytes) {
      if (!isSafeEvidenceKey(businessId, storedName)) throw new UnsafeEvidencePathError();
      await bucket.put(supportScreenshotKey(businessId, storedName), bytes);
    },

    async readSupportScreenshot(businessId, storedName) {
      if (!isSafeEvidenceKey(businessId, storedName)) throw new UnsafeEvidencePathError();
      const object = await bucket.get(supportScreenshotKey(businessId, storedName));
      if (!object) throw new Error("support screenshot not found");
      return Buffer.from(await object.arrayBuffer());
    },

    async deleteSupportScreenshot(businessId, storedName) {
      if (!isSafeEvidenceKey(businessId, storedName)) throw new UnsafeEvidencePathError();
      await bucket.delete(supportScreenshotKey(businessId, storedName));
    },

    async probe() {
      const key = `.health/${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await bucket.put(key, new Uint8Array([111, 107]));
      await bucket.delete(key);
    },
  };
}

/**
 * The store object is cached once it exists, never the promise that builds it.
 * On Workers a promise belongs to the request that created it: awaiting one
 * from a later request fails with "this promise was created by a request that
 * has since ended". Caching a resolved value is safe; caching an in-flight
 * promise is not.
 */
let cached: AttachmentStore | null = null;

async function r2Binding(): Promise<R2BucketLike | null> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const context = await getCloudflareContext({ async: true });
    const bucket = (context?.env as Record<string, unknown> | undefined)?.FILES;
    return (bucket as R2BucketLike | undefined) ?? null;
  } catch {
    return null;
  }
}

/** Chosen once per process: R2 where the binding exists, the filesystem otherwise. */
export async function getAttachmentStore(): Promise<AttachmentStore> {
  if (cached) return cached;
  const bucket = await r2Binding();
  cached = bucket ? createR2Store(bucket) : filesystemStore;
  return cached;
}

/** Kept for callers that only need the generated name. */
export { newStoredName };

/** Root of the local store, for the backup script. */
export function attachmentRoot(): string {
  return configuredUploadRoot();
}
