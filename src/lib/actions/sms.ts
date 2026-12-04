"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { authorize } from "@/lib/auth/context";
import {
  createPairingCode,
  redactSmsData,
  revokeDevice,
  setDeviceAiConsent,
  setDeviceStatus,
} from "@/lib/sms/devices";
import { confirmSmsEvent, dismissSmsEvent, ingestPastedSms } from "@/lib/sms/service";

/**
 * Server actions for the SMS dashboard.
 *
 * Pairing and device control need `business:write` (owner/admin). Reviewing a
 * detected payment needs `transaction:write`. Every action re-checks the session;
 * a device token is never accepted here, because this is the human authority.
 */

export interface PairState {
  ok: boolean;
  code?: string;
  expiresAt?: string;
  label?: string;
  error?: string;
}

function text(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function done(path: string, params: Record<string, string | number>): never {
  const query = new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)]),
  ).toString();
  redirect(query ? `${path}?${query}` : path);
}

function failed(path: string, reason: string): never {
  done(path, { error: reason });
}

export async function pairDeviceAction(_previous: PairState, formData: FormData): Promise<PairState> {
  const context = await authorize("business:write");
  if (!context) return { ok: false, error: "forbidden" };

  const result = await createPairingCode({
    businessId: context.business.id,
    userId: context.user.id,
    label: text(formData, "label"),
  });
  if (!result.ok) return { ok: false, error: result.reason };

  revalidatePath("/sms");
  return { ok: true, code: result.code, expiresAt: result.expiresAt, label: text(formData, "label") || "Android phone" };
}

export async function revokeDeviceAction(formData: FormData): Promise<void> {
  const context = await authorize("business:write");
  if (!context) failed("/sms", "forbidden");
  const ok = await revokeDevice({
    businessId: context.business.id,
    actor: context.user.id,
    deviceId: text(formData, "deviceId"),
  });
  revalidatePath("/sms");
  done("/sms", ok ? { saved: "revoked" } : { error: "notFound" });
}

export async function setDeviceStatusAction(formData: FormData): Promise<void> {
  const context = await authorize("business:write");
  if (!context) failed("/sms", "forbidden");
  const status = text(formData, "status") === "paused" ? "paused" : "active";
  const ok = await setDeviceStatus({
    businessId: context.business.id,
    actor: context.user.id,
    deviceId: text(formData, "deviceId"),
    status,
  });
  revalidatePath("/sms");
  done("/sms", ok ? { saved: status } : { error: "notFound" });
}

export async function setAiConsentAction(formData: FormData): Promise<void> {
  const context = await authorize("business:write");
  if (!context) failed("/sms", "forbidden");
  const ok = await setDeviceAiConsent({
    businessId: context.business.id,
    actor: context.user.id,
    deviceId: text(formData, "deviceId"),
    consent: formData.get("consent") === "on",
  });
  revalidatePath("/sms");
  done("/sms", ok ? { saved: "ai" } : { error: "notFound" });
}

export async function deleteSmsContentAction(formData: FormData): Promise<void> {
  const context = await authorize("business:write");
  if (!context) failed("/sms", "forbidden");
  const result = await redactSmsData({
    businessId: context.business.id,
    actor: context.user.id,
    deviceId: text(formData, "deviceId") || undefined,
  });
  revalidatePath("/sms");
  done("/sms", { deleted: result.redacted });
}

export async function confirmSmsEventAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  if (!context) failed("/sms", "forbidden");

  const result = await confirmSmsEvent({
    businessId: context.business.id,
    actor: context.user.id,
    eventId: text(formData, "eventId"),
    partyId: text(formData, "partyId"),
    accountId: text(formData, "accountId"),
    invoiceId: text(formData, "invoiceId") || undefined,
    timeZone: context.business.timezone,
  });
  if (!result.ok) failed("/sms", result.reason);

  revalidatePath("/sms");
  revalidatePath("/");
  revalidatePath("/transactions");
  done("/sms", { recorded: result.transactionRef });
}

export async function dismissSmsEventAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  if (!context) failed("/sms", "forbidden");
  const ok = await dismissSmsEvent({
    businessId: context.business.id,
    actor: context.user.id,
    eventId: text(formData, "eventId"),
  });
  revalidatePath("/sms");
  done("/sms", ok ? { saved: "dismissed" } : { error: "notFound" });
}

export async function markPersonalAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  if (!context) failed("/sms", "forbidden");
  const ok = await dismissSmsEvent({
    businessId: context.business.id,
    actor: context.user.id,
    eventId: text(formData, "eventId"),
    personal: true,
  });
  revalidatePath("/sms");
  done("/sms", ok ? { saved: "personal" } : { error: "notFound" });
}

export async function importPastedSmsAction(formData: FormData): Promise<void> {
  const context = await authorize("transaction:write");
  if (!context) failed("/sms/import", "forbidden");

  const result = await ingestPastedSms({
    businessId: context.business.id,
    actor: context.user.id,
    text: text(formData, "messages"),
    timeZone: context.business.timezone,
    businessName: context.business.name,
  });
  if (!result.ok) failed("/sms/import", result.reason);

  revalidatePath("/sms");
  done("/sms", {
    imported: result.accepted,
    duplicates: result.duplicates,
    rejected: result.rejected,
  });
}
