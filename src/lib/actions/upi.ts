"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { authorize } from "@/lib/auth/context";
import { parseAmount } from "@/lib/money";
import {
  addPartyUpiId,
  cancelPaymentRequest,
  createPaymentRequest,
  createUpiProfile,
  ignoreStatementLine,
  importStatement,
  reconcileStatementLine,
  recordManualRequestPayment,
  recordStatementLine,
  setDefaultUpiProfile,
  setDiscoveryConsent,
  setTrackOnlyDefault,
} from "@/lib/upi/service";

/**
 * Server actions for the UPI workflow.
 *
 * A form posts, the action re-checks the session and role, and the outcome is
 * reported through a redirect flag. No error text from the database is shown to
 * the user: only a stable code that maps to a translated sentence.
 */

function done(path: string, params: Record<string, string | number>): never {
  const query = new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)]),
  ).toString();
  redirect(query ? `${path}?${query}` : path);
}

function failed(path: string, reason: string): never {
  done(path, { error: reason });
}

function text(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function money(formData: FormData, key: string): number | null {
  const parsed = parseAmount(text(formData, key));
  return parsed.ok ? parsed.minor : null;
}

export async function createUpiProfileAction(formData: FormData): Promise<void> {
  const context = await authorize("business:write");
  if (!context) failed("/upi", "forbidden");

  const result = await createUpiProfile({
    businessId: context.business.id,
    actor: context.user.id,
    label: text(formData, "label"),
    upiId: text(formData, "upiId"),
    payeeName: text(formData, "payeeName"),
    merchantCode: text(formData, "merchantCode"),
    accountId: text(formData, "accountId"),
    makeDefault: formData.get("makeDefault") === "on",
  });
  const back = text(formData, "returnTo") === "setup" ? "/upi/setup" : "/upi";
  if (!result.ok) failed(back, result.reason);

  revalidatePath("/upi");
  revalidatePath("/upi/setup");
  done(back, { saved: "profile" });
}

export async function setDefaultUpiProfileAction(formData: FormData): Promise<void> {
  const context = await authorize("business:write");
  if (!context) failed("/upi", "forbidden");

  const result = await setDefaultUpiProfile({
    businessId: context.business.id,
    actor: context.user.id,
    id: text(formData, "id"),
  });
  if (!result.ok) failed("/upi", result.reason);

  revalidatePath("/upi");
  done("/upi", { saved: "default" });
}

export async function setTrackOnlyDefaultAction(formData: FormData): Promise<void> {
  const context = await authorize("business:write");
  if (!context) failed("/upi", "forbidden");

  const result = await setTrackOnlyDefault({
    businessId: context.business.id,
    actor: context.user.id,
    defaultOnly: formData.get("defaultOnly") === "on",
  });
  if (!result.ok) failed("/upi", result.reason);

  revalidatePath("/upi");
  revalidatePath("/upi/setup");
  done("/upi", { saved: "tracking" });
}

export async function setDiscoveryConsentAction(formData: FormData): Promise<void> {
  const context = await authorize("business:write");
  if (!context) failed("/upi/setup", "forbidden");

  const result = await setDiscoveryConsent({
    businessId: context.business.id,
    actor: context.user.id,
    consent: formData.get("consent") === "on",
  });
  if (!result.ok) failed("/upi/setup", result.reason);

  revalidatePath("/upi/setup");
  revalidatePath("/upi");
  done("/upi/setup", { saved: result.consent ? "consent" : "consentWithdrawn" });
}

export async function addPartyUpiAction(formData: FormData): Promise<void> {
  const context = await authorize("business:write");
  if (!context) failed("/upi", "forbidden");

  const result = await addPartyUpiId({
    businessId: context.business.id,
    actor: context.user.id,
    partyId: text(formData, "partyId"),
    upiId: text(formData, "upiId"),
  });
  if (!result.ok) failed("/upi", result.reason);

  revalidatePath("/upi");
  done("/upi", { saved: "party" });
}

export async function createPaymentRequestAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  if (!context) failed("/upi", "forbidden");

  const amountMinor = money(formData, "amount");
  if (amountMinor === null) failed("/upi", "amountInvalid");

  const days = Number(text(formData, "days") || "7");
  const result = await createPaymentRequest({
    businessId: context.business.id,
    actor: context.user.id,
    upiProfileId: text(formData, "upiProfileId"),
    partyId: text(formData, "partyId"),
    invoiceId: text(formData, "invoiceId"),
    amountMinor,
    description: text(formData, "description"),
    note: text(formData, "note"),
    days,
    timeZone: context.business.timezone,
  });
  if (!result.ok) failed("/upi", result.reason);

  revalidatePath("/upi");
  redirect(`/upi/requests/${result.id}?created=1`);
}

export async function cancelPaymentRequestAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  const id = text(formData, "id");
  if (!context) failed(`/upi/requests/${id}`, "forbidden");

  const result = await cancelPaymentRequest({
    businessId: context.business.id,
    actor: context.user.id,
    id,
  });
  if (!result.ok) failed(`/upi/requests/${id}`, result.reason);

  revalidatePath("/upi");
  revalidatePath(`/upi/requests/${id}`);
  done(`/upi/requests/${id}`, { cancelled: 1 });
}

export async function recordRequestPaymentAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  const requestId = text(formData, "requestId");
  if (!context) failed(`/upi/requests/${requestId}`, "forbidden");

  const amountMinor = money(formData, "amount");
  if (amountMinor === null) failed(`/upi/requests/${requestId}`, "amountInvalid");

  const result = await recordManualRequestPayment({
    businessId: context.business.id,
    actor: context.user.id,
    requestId,
    partyId: text(formData, "partyId"),
    accountId: text(formData, "accountId"),
    amountMinor,
    date: text(formData, "date"),
    note: text(formData, "note"),
    reference: text(formData, "reference"),
    timeZone: context.business.timezone,
  });
  if (!result.ok) failed(`/upi/requests/${requestId}`, result.reason);

  revalidatePath("/upi");
  revalidatePath(`/upi/requests/${requestId}`);
  done(`/upi/requests/${requestId}`, { recorded: 1 });
}

export async function importStatementAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  if (!context) failed("/upi/import", "forbidden");

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) failed("/upi/import", "fileRequired");

  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await importStatement({
    businessId: context.business.id,
    actor: context.user.id,
    accountId: text(formData, "accountId"),
    filename: file.name || "statement",
    bytes,
  });
  if (!result.ok) failed("/upi/import", result.reason);

  revalidatePath("/upi/import");
  revalidatePath("/upi");
  done("/upi/import", {
    imported: result.imported,
    duplicates: result.duplicates,
    skipped: result.skipped,
  });
}

export async function recordStatementLineAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  if (!context) failed("/upi/import", "forbidden");

  const lineId = text(formData, "lineId");
  const allocate = text(formData, "allocate");
  const allocateMinor = allocate ? parseAmount(allocate) : null;

  const result = await recordStatementLine({
    businessId: context.business.id,
    actor: context.user.id,
    lineId,
    partyId: text(formData, "partyId"),
    requestId: text(formData, "requestId") || undefined,
    invoiceId: text(formData, "invoiceId") || undefined,
    allocateMinor: allocateMinor?.ok ? allocateMinor.minor : undefined,
    learnUpiId: formData.get("learnUpiId") === "on",
    timeZone: context.business.timezone,
  });
  if (!result.ok) failed("/upi/import", result.reason);

  revalidatePath("/upi/import");
  revalidatePath("/upi");
  done("/upi/import", { recorded: result.transactionRef });
}

export async function reconcileLineAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  if (!context) failed("/upi/import", "forbidden");

  const result = await reconcileStatementLine({
    businessId: context.business.id,
    actor: context.user.id,
    lineId: text(formData, "lineId"),
    transactionId: text(formData, "transactionId"),
    requestId: text(formData, "requestId") || undefined,
    timeZone: context.business.timezone,
  });
  if (!result.ok) failed("/upi/import", result.reason);

  revalidatePath("/upi/import");
  revalidatePath("/upi");
  done("/upi/import", { reconciled: result.transactionRef });
}

export async function ignoreStatementLineAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  if (!context) failed("/upi/import", "forbidden");

  const result = await ignoreStatementLine({
    businessId: context.business.id,
    actor: context.user.id,
    lineId: text(formData, "lineId"),
  });
  if (!result.ok) failed("/upi/import", result.reason);

  revalidatePath("/upi/import");
  done("/upi/import", { ignored: 1 });
}
