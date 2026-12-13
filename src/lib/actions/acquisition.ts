"use server";

/**
 * Server actions for source acquisition.
 *
 * Every action re-checks the session and role, and every action that reads a
 * source checks the stored permission first. A source that was revoked stays
 * revoked until the person connects it again: no scan, upload or shared file
 * re-enables it silently.
 *
 * Nothing here posts a transaction. The closest it gets is a link to Add with
 * the evidence as text, where the existing pipeline prepares a draft and the
 * person confirms it.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { authorize } from "@/lib/auth/context";
import type { Permission } from "@/lib/auth/permissions";
import {
  readChat,
  readContact,
  readUpi,
  type RawContact,
} from "@/lib/acquisition/adapters";
import { acquire } from "@/lib/acquisition/engine";
import { sourceDescriptor } from "@/lib/acquisition/registry";
import {
  connectSource,
  deleteItem,
  deletePaymentProfile,
  disconnectSource,
  getPaymentProfile,
  getSourceState,
  setItemReviewStatus,
  upsertPaymentProfile,
} from "@/lib/acquisition/store";
import { upiPayloadSentence, type UpiPaymentPayload } from "@/lib/acquisition/upi-uri";
import type {
  AcquisitionOutcome,
  AcquisitionSourceType,
  ReviewReason,
} from "@/lib/acquisition/types";
import { readDocumentFile, MAX_DOCUMENT_BYTES } from "@/lib/intake/document";
import { createPartyRecord } from "@/lib/parties/service";
import { addPartyUpiId } from "@/lib/upi/service";
import { normaliseVpa } from "@/lib/upi/upi";

const WRITE: Permission = "transaction:write";

function text(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function back(path: string, params: Record<string, string | number>): never {
  const query = new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)]),
  ).toString();
  redirect(query ? `${path}?${query}` : path);
}

function isSource(value: string): value is AcquisitionSourceType {
  return sourceDescriptor(value as AcquisitionSourceType) !== null;
}

/** The permission check every reading path shares. */
async function consentFor(
  businessId: string,
  sourceType: AcquisitionSourceType,
): Promise<boolean> {
  const state = await getSourceState(businessId, sourceType);
  return state?.status === "connected" && state.permission === "granted";
}

/* -------------------------------------------------------------------------- */
/* Connecting and revoking                                                    */
/* -------------------------------------------------------------------------- */

export async function connectSourceAction(formData: FormData): Promise<void> {
  const context = await authorize(WRITE);
  if (!context) back("/sources", { error: "forbidden" });

  const source = text(formData, "source");
  if (!isSource(source)) back("/sources", { error: "unknown_source" });
  const descriptor = sourceDescriptor(source);
  if (!descriptor?.implemented) back("/sources", { error: "not_available" });

  await connectSource({
    businessId: context.business.id,
    actor: context.user.id,
    sourceType: source,
    permission: "granted",
    scopeLabel: descriptor.reads,
  });

  // A QR and a shared link are one permission in the person's mind: reading a
  // UPI payment request they present. Granting one grants both, and revoking
  // one revokes both, so neither can be left half-connected.
  if (source === "upi_qr") {
    const link = sourceDescriptor("upi_link");
    await connectSource({
      businessId: context.business.id,
      actor: context.user.id,
      sourceType: "upi_link",
      permission: "granted",
      scopeLabel: link?.reads ?? descriptor.reads,
    });
  }

  revalidatePath("/sources");
  back("/sources", { connected: source });
}

export async function disconnectSourceAction(formData: FormData): Promise<void> {
  const context = await authorize(WRITE);
  if (!context) back("/sources", { error: "forbidden" });

  const source = text(formData, "source");
  if (!isSource(source)) back("/sources", { error: "unknown_source" });

  // A revocation is also a deletion request, so unreviewed items go with it.
  const purge = text(formData, "purge") !== "0";
  await disconnectSource({
    businessId: context.business.id,
    actor: context.user.id,
    sourceType: source,
    purge,
  });
  if (source === "upi_qr") {
    await disconnectSource({
      businessId: context.business.id,
      actor: context.user.id,
      sourceType: "upi_link",
      purge,
    });
  }

  revalidatePath("/sources");
  back("/sources", { disconnected: source });
}

/* -------------------------------------------------------------------------- */
/* UPI                                                                        */
/* -------------------------------------------------------------------------- */

export interface UpiIngestState {
  status: "idle" | "error" | "ok";
  /** Stable code, translated by the screen. */
  message?: string;
  payload?: UpiPaymentPayload;
  sentence?: string;
  outcome?: AcquisitionOutcome;
  reasons?: ReviewReason[];
  itemId?: string;
}

const UPI_ERRORS: Record<string, string> = {
  empty: "empty",
  not_upi: "notUpi",
  invalid_vpa: "invalidVpa",
  invalid_amount: "invalidAmount",
  unsupported_currency: "unsupportedCurrency",
  unsupported_action: "unsupportedAction",
};

/**
 * Reads a UPI URI the person scanned, uploaded or pasted.
 *
 * A successful reading stores evidence and a payee candidate. It does not, and
 * cannot, claim that a payment happened: the reading is always marked
 * `payment_unverified` and `request_only`.
 */
export async function ingestUpiAction(
  _previous: UpiIngestState,
  formData: FormData,
): Promise<UpiIngestState> {
  const context = await authorize(WRITE);
  if (!context) return { status: "error", message: "forbidden" };

  const businessId = context.business.id;
  const kindRaw = text(formData, "kind");
  const kind = kindRaw === "upi_link" ? "upi_link" : "upi_qr";

  if (!(await consentFor(businessId, kind))) {
    return { status: "error", message: "notConnected" };
  }

  const input = text(formData, "payload") || text(formData, "uri");
  if (!input) return { status: "error", message: "empty" };

  const read = readUpi(input, kind);
  if (!read.ok) {
    return { status: "error", message: UPI_ERRORS[read.reason] ?? "notUpi" };
  }

  const result = await acquire({
    businessId,
    actor: context.user.id,
    sourceType: kind,
    consent: "granted",
    reading: read.reading,
  });
  if (!result.ok) {
    return { status: "error", message: result.reason === "permission_denied" ? "notConnected" : "generic" };
  }

  revalidatePath("/sources");
  return {
    status: "ok",
    message: result.outcome.duplicate.status === "repeat" ? "repeat" : undefined,
    payload: read.payload,
    sentence: upiPayloadSentence(read.payload),
    outcome: result.outcome,
    reasons: result.outcome.review.reasons,
    itemId: result.outcome.itemId,
  };
}

/** Saves a payee the person confirmed, and optionally links them to a person. */
export async function savePayeeAction(formData: FormData): Promise<void> {
  const context = await authorize(WRITE);
  if (!context) back("/sources", { error: "forbidden" });

  const vpa = text(formData, "vpa");
  const payeeName = text(formData, "payeeName").slice(0, 120);
  const label = text(formData, "label").slice(0, 60) || null;
  const partyId = text(formData, "partyId") || null;
  const itemId = text(formData, "itemId");

  const checked = normaliseVpa(vpa);
  if (!checked.ok) back("/sources", { error: "invalidVpa" });
  if (!payeeName) back("/sources", { error: "payeeRequired" });

  const existing = await getPaymentProfile(context.business.id, checked.vpa);
  const conflict =
    existing !== null && existing.payee_name.trim().toLowerCase() !== payeeName.trim().toLowerCase();

  const saved = await upsertPaymentProfile({
    businessId: context.business.id,
    actor: context.user.id,
    vpa: checked.vpa,
    payeeName,
    label,
    partyId,
    conflict,
  });
  if (!saved.ok) back("/sources", { error: "duplicatePayee" });

  if (partyId) {
    // Reuses the UPI workflow's own validation: a handle already saved for a
    // different person is refused rather than silently moved.
    await addPartyUpiId({
      businessId: context.business.id,
      actor: context.user.id,
      partyId,
      upiId: checked.vpa,
      label: label ?? undefined,
    });
  }

  if (itemId) {
    await setItemReviewStatus({ businessId: context.business.id, itemId, status: "dismissed" });
  }

  revalidatePath("/sources");
  revalidatePath("/upi");
  back("/sources", conflict ? { conflict: "1" } : { saved: "1" });
}

export async function deletePayeeAction(formData: FormData): Promise<void> {
  const context = await authorize(WRITE);
  if (!context) back("/sources", { error: "forbidden" });
  const profileId = text(formData, "profileId");
  await deletePaymentProfile(context.business.id, profileId, context.user.id);
  revalidatePath("/sources");
  back("/sources", { payee: "deleted" });
}

/* -------------------------------------------------------------------------- */
/* Contacts                                                                   */
/* -------------------------------------------------------------------------- */

export interface ContactRow {
  name: string;
  phone: string;
  existing: { id: string; name: string; kind: "customer" | "supplier" } | null;
  ambiguous: { id: string; name: string; kind: "customer" | "supplier" }[];
  itemId: string | null;
}

export interface ContactsState {
  status: "idle" | "error" | "ok";
  message?: string;
  rows: ContactRow[];
  skipped: number;
  /** People several selected contacts collapsed into, for the review card. */
  duplicates: number;
}

const EMPTY_CONTACTS_STATE: ContactsState = {
  status: "idle",
  rows: [],
  skipped: 0,
  duplicates: 0,
};

/**
 * Reads the contacts a person selected in the platform picker.
 *
 * The selection arrives as JSON from the picker itself; the address book is
 * never read, never uploaded whole, and a contact that resolves to an existing
 * customer is reported rather than duplicated.
 */
export async function ingestContactsAction(
  _previous: ContactsState,
  formData: FormData,
): Promise<ContactsState> {
  const context = await authorize(WRITE);
  if (!context) return { ...EMPTY_CONTACTS_STATE, status: "error", message: "forbidden" };

  const businessId = context.business.id;
  if (!(await consentFor(businessId, "contacts"))) {
    return { ...EMPTY_CONTACTS_STATE, status: "error", message: "notConnected" };
  }

  let parsed: RawContact[] = [];
  try {
    const value = JSON.parse(text(formData, "contacts")) as unknown;
    parsed = Array.isArray(value) ? (value as RawContact[]).slice(0, 200) : [];
  } catch {
    parsed = [];
  }
  if (parsed.length === 0) {
    return { ...EMPTY_CONTACTS_STATE, status: "error", message: "empty" };
  }

  const rows: ContactRow[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let duplicates = 0;

  for (const contact of parsed) {
    const read = readContact(contact);
    if (!read.ok) {
      skipped += 1;
      continue;
    }
    if (seen.has(read.phone)) {
      duplicates += 1;
      continue;
    }
    seen.add(read.phone);

    const result = await acquire({
      businessId,
      actor: context.user.id,
      sourceType: "contacts",
      consent: "granted",
      reading: read.reading,
    });
    if (!result.ok) {
      skipped += 1;
      continue;
    }

    const match = result.outcome.match;
    rows.push({
      name: read.name,
      phone: read.phone,
      existing:
        match.status === "matched" && match.partyId && match.partyName
          ? { id: match.partyId, name: match.partyName, kind: match.candidates[0]?.kind ?? "customer" }
          : null,
      ambiguous: match.status === "ambiguous" ? match.candidates : [],
      itemId: result.outcome.itemId,
    });
  }

  revalidatePath("/sources");
  return { status: "ok", rows, skipped, duplicates };
}

/** Adds one selected contact as a customer or supplier, on an explicit click. */
export async function createPartyFromContactAction(formData: FormData): Promise<void> {
  const context = await authorize(WRITE);
  if (!context) back("/sources", { error: "forbidden" });

  const kind = text(formData, "kind") === "supplier" ? "supplier" : "customer";
  const name = text(formData, "name").slice(0, 120);
  const phone = text(formData, "phone").slice(0, 24);
  const itemId = text(formData, "itemId");

  if (!name) back("/sources", { error: "nameRequired" });

  await createPartyRecord({
    businessId: context.business.id,
    actor: context.user.id,
    kind,
    name,
    phone,
    notes: "From a contact you selected",
  });

  if (itemId) {
    await setItemReviewStatus({
      businessId: context.business.id,
      itemId,
      status: "imported",
    });
  }

  revalidatePath("/sources");
  revalidatePath("/customers");
  revalidatePath("/suppliers");
  back("/sources", { added: "1" });
}

/* -------------------------------------------------------------------------- */
/* Shared conversations                                                       */
/* -------------------------------------------------------------------------- */

export interface ChatState {
  status: "idle" | "error" | "ok";
  message?: string;
  findings: {
    itemId: string;
    sentence: string;
    reasons: ReviewReason[];
    duplicate: "new" | "repeat" | "changed";
  }[];
  messages: number;
  skipped: number;
}

const EMPTY_CHAT_STATE: ChatState = { status: "idle", findings: [], messages: 0, skipped: 0 };

/**
 * Reads a shared chat export or pasted conversation.
 *
 * Only the file or text the person submits is read. Promises, claims, dues and
 * disputes become review items; none becomes a transaction, and a promise is
 * never treated as a payment.
 */
export async function ingestChatAction(
  _previous: ChatState,
  formData: FormData,
): Promise<ChatState> {
  const context = await authorize(WRITE);
  if (!context) return { ...EMPTY_CHAT_STATE, status: "error", message: "forbidden" };

  const businessId = context.business.id;
  if (!(await consentFor(businessId, "whatsapp"))) {
    return { ...EMPTY_CHAT_STATE, status: "error", message: "notConnected" };
  }

  let source = text(formData, "text");
  const file = formData.get("file");

  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_DOCUMENT_BYTES) {
      return { ...EMPTY_CHAT_STATE, status: "error", message: "too_large" };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const read = await readDocumentFile(bytes, file.name || "chat");
    if (!read.ok) {
      return { ...EMPTY_CHAT_STATE, status: "error", message: read.reason };
    }
    source = read.text;
  }

  if (!source.trim()) return { ...EMPTY_CHAT_STATE, status: "error", message: "empty" };

  const { messages, readings, skipped } = readChat(source.slice(0, 20_000));
  if (readings.length === 0) {
    return { ...EMPTY_CHAT_STATE, status: "error", message: "noFindings", messages };
  }

  const findings: ChatState["findings"] = [];
  for (const reading of readings) {
    const result = await acquire({
      businessId,
      actor: context.user.id,
      sourceType: "whatsapp",
      consent: "granted",
      reading,
    });
    if (!result.ok) continue;
    findings.push({
      itemId: result.outcome.itemId,
      sentence: result.outcome.evidence,
      reasons: result.outcome.review.reasons,
      duplicate: result.outcome.duplicate.status,
    });
  }

  revalidatePath("/sources");
  return { status: "ok", findings, messages, skipped };
}

/* -------------------------------------------------------------------------- */
/* Review actions                                                             */
/* -------------------------------------------------------------------------- */

export async function dismissItemAction(formData: FormData): Promise<void> {
  const context = await authorize(WRITE);
  if (!context) back("/sources", { error: "forbidden" });
  const itemId = text(formData, "itemId");
  await setItemReviewStatus({ businessId: context.business.id, itemId, status: "dismissed" });
  revalidatePath("/sources");
  back("/sources", { dismissed: "1" });
}

/** A deletion request for one acquired item: the row and its evidence go. */
export async function forgetItemAction(formData: FormData): Promise<void> {
  const context = await authorize(WRITE);
  if (!context) back("/sources", { error: "forbidden" });
  const itemId = text(formData, "itemId");
  await deleteItem(context.business.id, itemId);
  revalidatePath("/sources");
  back("/sources", { deleted: "1" });
}
