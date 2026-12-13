/**
 * Device registration, authentication and revocation.
 *
 * A web session creates a short-lived pairing code inside one business. The
 * Android app exchanges that code once for a device token. From then on the
 * token identifies a device *and* the membership it was paired under; every
 * upload re-checks that the membership still exists and still carries write
 * permission. Revoking a device or removing the person from the business stops
 * the next upload, without touching the ledger.
 */

import "server-only";

import { all, newId, nowIso, one, run } from "../db";
import { insertAudit } from "../db/events";
import { can, isRole, type Role } from "../auth/permissions";
import {
  constantTimeEqualHex,
  deviceToken,
  hashPairingCode,
  normalisePairingCode,
  parseDeviceToken,
  randomPairingCode,
  randomSecret,
  sha256Hex,
} from "./crypto";

export interface SmsDeviceRow {
  id: string;
  business_id: string;
  user_id: string;
  label: string;
  platform: string;
  app_version: string | null;
  status: "pending" | "active" | "paused" | "revoked";
  permission_state: "unknown" | "granted" | "denied" | "revoked";
  remote_ai_consent: number;
  last_seen_at: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  activated_at: string | null;
  revoked_at: string | null;
  pair_expires_at?: string | null;
}

const PAIRING_MINUTES = 15;
const MAX_ACTIVE_DEVICES = 10;

export async function listDevices(businessId: string): Promise<SmsDeviceRow[]> {
  return all<SmsDeviceRow>(
    `SELECT id, business_id, user_id, label, platform, app_version, status, permission_state,
            remote_ai_consent, last_seen_at, last_sync_at, last_error, created_at, activated_at,
            revoked_at, pairing_expires_at AS pair_expires_at
     FROM sms_devices
     WHERE business_id = ? AND status <> 'revoked'
     ORDER BY created_at DESC`,
    [businessId],
  );
}

export async function createPairingCode(input: {
  businessId: string;
  userId: string;
  label: string;
}): Promise<{ ok: true; deviceId: string; code: string; expiresAt: string } | { ok: false; reason: string }> {
  const label = input.label.trim().slice(0, 60) || "Android phone";
  const active = Number(
    (await one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM sms_devices WHERE business_id = ? AND status IN ('pending','active','paused')`,
      [input.businessId],
    ))?.n ?? 0,
  );
  if (active >= MAX_ACTIVE_DEVICES) return { ok: false, reason: "deviceLimit" };

  const code = randomPairingCode();
  const expiresAt = new Date(Date.now() + PAIRING_MINUTES * 60_000).toISOString();
  const id = newId();
  await run(
    `INSERT INTO sms_devices
       (id, business_id, user_id, label, platform, token_hash, pairing_code_hash, pairing_expires_at,
        status, permission_state, remote_ai_consent, created_at)
     VALUES (?, ?, ?, ?, 'android', NULL, ?, ?, 'pending', 'unknown', 0, ?)`,
    [id, input.businessId, input.userId, label, await hashPairingCode(code), expiresAt, nowIso()],
  );
  await insertAudit(
    input.businessId,
    "sms_device",
    id,
    "pairing_code_created",
    input.userId,
    `Created a pairing code for ${label}`,
    { expiresAt },
  );
  return { ok: true, deviceId: id, code, expiresAt };
}

export async function registerDevice(input: {
  code: string;
  label?: string;
  platform?: string;
  appVersion?: string;
  ip?: string;
}): Promise<
  | { ok: true; deviceId: string; token: string; businessName: string }
  | { ok: false; reason: "invalidCode" | "expired" | "revoked" | "tooMany" }
> {
  const code = normalisePairingCode(input.code);
  if (code.length !== 8) return { ok: false, reason: "invalidCode" };
  const hash = await hashPairingCode(code);

  const candidates = await all<{
    id: string;
    business_id: string;
    user_id: string;
    label: string;
    pairing_code_hash: string;
    pairing_expires_at: string | null;
    status: string;
  }>(
    `SELECT id, business_id, user_id, label, pairing_code_hash, pairing_expires_at, status
     FROM sms_devices
     WHERE pairing_code_hash = ? AND status = 'pending'`,
    [hash],
  );

  let match: (typeof candidates)[number] | null = null;
  for (const candidate of candidates) {
    if (constantTimeEqualHex(candidate.pairing_code_hash, hash)) match = candidate;
  }
  if (!match) return { ok: false, reason: "invalidCode" };
  if (!match.pairing_expires_at || match.pairing_expires_at <= nowIso()) {
    await run(`UPDATE sms_devices SET status = 'revoked', revoked_at = ?, revoked_by = 'system' WHERE id = ?`, [
      nowIso(),
      match.id,
    ]);
    return { ok: false, reason: "expired" };
  }

  const membership = await one<{ role: string }>(
    `SELECT role FROM business_members WHERE business_id = ? AND user_id = ?`,
    [match.business_id, match.user_id],
  );
  if (!membership) return { ok: false, reason: "revoked" };

  const secret = randomSecret(32);
  const token = deviceToken(match.id, secret);
  const at = nowIso();
  await run(
    `UPDATE sms_devices
     SET token_hash = ?, pairing_code_hash = NULL, pairing_expires_at = NULL, status = 'active',
         activated_at = ?, last_seen_at = ?, app_version = ?, platform = ?, label = ?
     WHERE id = ? AND status = 'pending'`,
    [
      await sha256Hex(secret),
      at,
      at,
      (input.appVersion ?? "").slice(0, 40) || null,
      (input.platform ?? "android").slice(0, 20),
      (input.label ?? "").trim().slice(0, 60) || match.label,
      match.id,
    ],
  );

  const business = await one<{ name: string }>(`SELECT name FROM business WHERE id = ?`, [match.business_id]);
  await insertAudit(
    match.business_id,
    "sms_device",
    match.id,
    "device_paired",
    match.user_id,
    `Paired Android device ${match.label}`,
    { ip: input.ip ?? null },
  );
  return {
    ok: true,
    deviceId: match.id,
    token,
    businessName: business?.name ?? "Business",
  };
}

export interface AuthenticatedDevice {
  device: SmsDeviceRow;
  businessId: string;
  businessName: string;
  userId: string;
  role: Role;
}

export async function authenticateDevice(
  request: Request,
): Promise<{ ok: true; value: AuthenticatedDevice } | { ok: false; status: number; reason: string }> {
  const parsed = parseDeviceToken(request.headers.get("authorization"));
  if (!parsed) return { ok: false, status: 401, reason: "unauthorized" };

  const device = await one<SmsDeviceRow & { token_hash: string | null }>(
    `SELECT id, business_id, user_id, label, platform, app_version, status, permission_state,
            remote_ai_consent, last_seen_at, last_sync_at, last_error, created_at, activated_at,
            revoked_at, token_hash
     FROM sms_devices WHERE id = ?`,
    [parsed.deviceId],
  );
  if (!device) return { ok: false, status: 401, reason: "unauthorized" };
  if (device.status === "revoked") return { ok: false, status: 401, reason: "revoked" };

  const expected = await sha256Hex(parsed.secret);
  if (!device.token_hash || !constantTimeEqualHex(device.token_hash, expected)) {
    return { ok: false, status: 401, reason: "unauthorized" };
  }

  const membership = await one<{ role: string }>(
    `SELECT role FROM business_members WHERE business_id = ? AND user_id = ?`,
    [device.business_id, device.user_id],
  );
  if (!membership || !isRole(membership.role) || !can(membership.role, "transaction:write")) {
    return { ok: false, status: 403, reason: "membership" };
  }

  const business = await one<{ name: string }>(`SELECT name FROM business WHERE id = ?`, [device.business_id]);
  await run(`UPDATE sms_devices SET last_seen_at = ? WHERE id = ?`, [nowIso(), device.id]);
  return {
    ok: true,
    value: {
      device,
      businessId: device.business_id,
      businessName: business?.name ?? "Business",
      userId: device.user_id,
      role: membership.role,
    },
  };
}

export async function heartbeat(input: {
  businessId: string;
  deviceId: string;
  permissionState?: string;
  appVersion?: string;
  pending?: number;
}): Promise<{ status: string; remoteAiConsent: boolean }> {
  const allowed = ["unknown", "granted", "denied", "revoked"];
  const permission = allowed.includes(input.permissionState ?? "") ? input.permissionState! : "unknown";
  const at = nowIso();
  await run(
    `UPDATE sms_devices
     SET last_seen_at = ?, permission_state = ?, app_version = ?, last_error = NULL
     WHERE id = ? AND business_id = ?`,
    [at, permission, (input.appVersion ?? "").slice(0, 40) || null, input.deviceId, input.businessId],
  );
  const device = await one<{ status: string; remote_ai_consent: number }>(
    `SELECT status, remote_ai_consent FROM sms_devices WHERE id = ? AND business_id = ?`,
    [input.deviceId, input.businessId],
  );
  return { status: device?.status ?? "revoked", remoteAiConsent: Number(device?.remote_ai_consent ?? 0) === 1 };
}

export async function revokeDevice(input: {
  businessId: string;
  actor: string;
  deviceId: string;
}): Promise<boolean> {
  const device = await one<{ label: string; status: string }>(
    `SELECT label, status FROM sms_devices WHERE id = ? AND business_id = ?`,
    [input.deviceId, input.businessId],
  );
  if (!device) return false;
  const at = nowIso();
  await run(
    `UPDATE sms_devices
     SET status = 'revoked', token_hash = NULL, pairing_code_hash = NULL, pairing_expires_at = NULL,
         revoked_at = ?, revoked_by = ?
     WHERE id = ? AND business_id = ?`,
    [at, input.actor, input.deviceId, input.businessId],
  );
  await insertAudit(
    input.businessId,
    "sms_device",
    input.deviceId,
    "device_revoked",
    input.actor,
    `Revoked ${device.label}; it can no longer upload messages`,
    { previousStatus: device.status },
  );
  return true;
}

export async function setDeviceStatus(input: {
  businessId: string;
  actor: string;
  deviceId: string;
  status: "active" | "paused";
}): Promise<boolean> {
  const device = await one<{ label: string }>(
    `SELECT label FROM sms_devices WHERE id = ? AND business_id = ? AND status <> 'revoked'`,
    [input.deviceId, input.businessId],
  );
  if (!device) return false;
  await run(`UPDATE sms_devices SET status = ? WHERE id = ? AND business_id = ?`, [
    input.status,
    input.deviceId,
    input.businessId,
  ]);
  await insertAudit(
    input.businessId,
    "sms_device",
    input.deviceId,
    input.status === "paused" ? "device_paused" : "device_resumed",
    input.actor,
    `${input.status === "paused" ? "Paused" : "Resumed"} ${device.label}`,
  );
  return true;
}

export async function setDeviceAiConsent(input: {
  businessId: string;
  actor: string;
  deviceId: string;
  consent: boolean;
}): Promise<boolean> {
  const device = await one<{ id: string; label: string }>(
    `SELECT id, label FROM sms_devices WHERE id = ? AND business_id = ? AND status <> 'revoked'`,
    [input.deviceId, input.businessId],
  );
  if (!device) return false;
  await run(`UPDATE sms_devices SET remote_ai_consent = ? WHERE id = ? AND business_id = ?`, [
    input.consent ? 1 : 0,
    input.deviceId,
    input.businessId,
  ]);
  await insertAudit(
    input.businessId,
    "sms_device",
    input.deviceId,
    "ai_consent_changed",
    input.actor,
    `${input.consent ? "Allowed" : "Stopped"} optional AI interpretation for ${device.label}`,
    { consent: input.consent, provider: "Freebuff AI" },
  );
  return true;
}

/**
 * Deletes message content while keeping the audit skeleton.
 *
 * Ledger entries and their evidence rows stay, because deleting a financial
 * record would change the books. What goes is the message body, narration and
 * counterparty details. The hash and identifiers remain so a re-upload is still
 * recognised as already handled.
 */
export async function redactSmsData(input: {
  businessId: string;
  actor: string;
  deviceId?: string;
}): Promise<{ redacted: number }> {
  const scope = input.deviceId ? "AND device_id = ?" : "";
  const params = input.deviceId ? [input.businessId, input.deviceId] : [input.businessId];
  const count = Number(
    (await one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM sms_events WHERE business_id = ? AND body <> '[deleted]' ${scope}`,
      params,
    ))?.n ?? 0,
  );
  if (count > 0) {
    await run(
      `UPDATE sms_events
       SET body = '[deleted]', narration = NULL, counterparty_name = NULL, counterparty_vpa = NULL,
           provider_message_id = NULL, updated_at = ?
       WHERE business_id = ? AND body <> '[deleted]' ${scope}`,
      [nowIso(), ...params],
    );
  }
  await insertAudit(
    input.businessId,
    "sms_device",
    input.deviceId ?? "all",
    "sms_content_deleted",
    input.actor,
    `Deleted the text of ${count} stored SMS message${count === 1 ? "" : "s"}; ledger entries were kept`,
    { redacted: count, deviceId: input.deviceId ?? null },
  );
  return { redacted: count };
}

export async function touchSync(input: { deviceId: string; businessId: string; error?: string | null }) {
  await run(
    `UPDATE sms_devices SET last_sync_at = ?, last_seen_at = ?, last_error = ? WHERE id = ? AND business_id = ?`,
    [nowIso(), nowIso(), input.error?.slice(0, 200) ?? null, input.deviceId, input.businessId],
  );
}
