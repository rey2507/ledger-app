import "server-only";

import { logAudit } from "../../ledger";
import { newId, nowIso, one, queueRun, run, transaction } from "../../db";
import { provisionStarterWorkspace } from "../../onboarding";
import { normalizeIndianMobile, normalizePhone } from "../phone";
import { redeemRecoveryCode } from "../recovery";
import { consume } from "../throttle";
import { createSession, type SessionMeta } from "../session-store";
import {
  OTP_TTL_MINUTES,
  createChallenge,
  verifyChallenge,
  type OTPPurpose,
} from "./otp";
import { getSmsSender, SmsUnavailableError, smsStatus } from "./sms";
import {
  claimTruecallerRequest,
  releaseTruecallerClaim,
  truecallerStatus,
} from "./truecaller";

/**
 * One account/session architecture for every verification method.
 *
 * OTP and Truecaller are interchangeable proofs of "this person controls this
 * mobile number". Once a method returns a verified number, the same code path
 * resolves the account, creates a starter workspace for a new number, and
 * issues a server-side session. Nothing downstream knows which method was used.
 */

const SEND_PER_PHONE_PER_HOUR = 5;
const SEND_PER_IP_PER_HOUR = 20;
const RESEND_COOLDOWN_SECONDS = 60;
const VERIFY_FAILURES_PER_HOUR = 10;

export type StartFailure =
  | { ok: false; reason: "invalid_phone" }
  | { ok: false; reason: "throttled"; retryAfterSeconds: number }
  | { ok: false; reason: "sms_unavailable"; missing: string[]; provider: string };

export type StartResult = { ok: true; challengeId: string; provider: string; ttlMinutes: number } | StartFailure;

/**
 * Whether a number already belongs to an account.
 *
 * The only proof that matters: `phone_identities` is written when a number has
 * been verified, so a row means an account exists for it. Read on the server,
 * from the normalized E.164 value — never from anything the browser asserted.
 */
export async function accountExistsForPhone(phoneE164: string): Promise<boolean> {
  const row = await one<{ user_id: string }>(
    `SELECT user_id FROM phone_identities WHERE phone_e164 = ?`,
    [phoneE164],
  );
  return Boolean(row);
}

/**
 * Starts an OTP challenge.
 *
 * A sign-in code is sent only to a number that already belongs to an account.
 * An unregistered number gets the same screen, the same expiry and the same
 * "that code is not correct" answer, but no SMS: the challenge is written with
 * delivery switched off, so the public response cannot be used to learn which
 * numbers are registered.
 */
export async function startOtp(input: {
  phone: string;
  /** Selected region for a number typed without `+`. India is the default. */
  country?: string | null;
  purpose?: OTPPurpose;
  ip?: string | null;
}): Promise<StartResult> {
  const phoneE164 = normalizePhone(input.phone, input.country);
  if (!phoneE164) return { ok: false, reason: "invalid_phone" };

  const ip = input.ip ?? "unknown";
  const cooldown = await consume(`otp:cooldown:${phoneE164}`, 1, RESEND_COOLDOWN_SECONDS);
  if (!cooldown.allowed) {
    return { ok: false, reason: "throttled", retryAfterSeconds: cooldown.retryAfterSeconds };
  }
  const perPhone = await consume(`otp:send:${phoneE164}`, SEND_PER_PHONE_PER_HOUR, 3600);
  if (!perPhone.allowed) {
    return { ok: false, reason: "throttled", retryAfterSeconds: perPhone.retryAfterSeconds };
  }
  const perIp = await consume(`otp:send-ip:${ip}`, SEND_PER_IP_PER_HOUR, 3600);
  if (!perIp.allowed) {
    return { ok: false, reason: "throttled", retryAfterSeconds: perIp.retryAfterSeconds };
  }

  const sender = getSmsSender();
  if (!sender.configured) {
    // Variable names only, never values: this is the exact diagnosis an
    // operator needs, and it stays on the server.
    console.warn(
      JSON.stringify({ evt: "otp.sms_unavailable", provider: sender.id, missing: sender.missing }),
    );
    return { ok: false, reason: "sms_unavailable", missing: sender.missing, provider: sender.id };
  }

  const purpose = input.purpose ?? "signin";
  // Phone change and recovery are the two flows that legitimately verify a
  // number that is not an account identifier yet: one is finished by the
  // signed-in owner, the other because the old SIM is gone. Everything else is
  // a sign-in, and a sign-in never texts a stranger.
  const requiresExistingAccount = purpose === "signin" || purpose === "signup";

  if (requiresExistingAccount && !(await accountExistsForPhone(phoneE164))) {
    const challenge = await createChallenge({
      phoneE164,
      purpose,
      ip: input.ip ?? null,
      sender,
      deliver: false,
    });
    console.warn(JSON.stringify({ evt: "otp.skipped", reason: "no_account", purpose }));
    return {
      ok: true,
      challengeId: challenge.id,
      provider: challenge.provider,
      ttlMinutes: OTP_TTL_MINUTES,
    };
  }

  try {
    const challenge = await createChallenge({
      phoneE164,
      purpose,
      ip: input.ip ?? null,
      sender,
    });
    return {
      ok: true,
      challengeId: challenge.id,
      provider: challenge.provider,
      ttlMinutes: OTP_TTL_MINUTES,
    };
  } catch (error) {
    if (error instanceof SmsUnavailableError) {
      return { ok: false, reason: "sms_unavailable", missing: error.missing, provider: sender.id };
    }
    // A delivery failure is not a credential problem: say so plainly rather
    // than pretending the code was sent.
    return { ok: false, reason: "sms_unavailable", missing: ["delivery"], provider: sender.id };
  }
}

export interface SignInSuccess {
  ok: true;
  token: string;
  expiresAt: string;
  sessionId: string;
  userId: string;
  businessId: string;
  isNewAccount: boolean;
  displayName: string;
}

export type SignInResult =
  | SignInSuccess
  | { ok: false; reason: "invalid" | "expired" | "locked" | "unverified" | "throttled" };

/**
 * Resolves a verified number to an account.
 *
 * The unique index on `phone_identities.phone_e164` is the duplicate-account
 * guard. When two verifications for an unregistered number race, the loser
 * deletes the user it just created and returns the winner's account: exactly one
 * account per number survives.
 *
 * `create: false` means an existing account or nothing — the sign-in path uses
 * it so a verified code can never bring an account into being.
 */
async function resolveAccount(
  phoneE164: string,
  displayName: string | null,
  options: { create: boolean },
): Promise<{ userId: string; isNewAccount: boolean } | null> {
  const existing = await one<{ user_id: string }>(
    `SELECT user_id FROM phone_identities WHERE phone_e164 = ?`,
    [phoneE164],
  );
  if (existing) {
    await run(`UPDATE phone_identities SET last_used_at = ? WHERE phone_e164 = ?`, [
      nowIso(),
      phoneE164,
    ]);
    return { userId: existing.user_id, isNewAccount: false };
  }
  if (!options.create) return null;

  const userId = newId();
  const at = nowIso();
  await run(
    `INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, NULL, 'owner', ?)`,
    [userId, (displayName ?? "").trim() || "Owner", at],
  );
  try {
    await run(
      `INSERT INTO phone_identities (id, user_id, phone_e164, verified_at, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [newId(), userId, phoneE164, at, at, at],
    );
  } catch {
    // Another request claimed this number first. Undo ours and use theirs.
    await run(`DELETE FROM users WHERE id = ?`, [userId]);
    const winner = await one<{ user_id: string }>(
      `SELECT user_id FROM phone_identities WHERE phone_e164 = ?`,
      [phoneE164],
    );
    if (!winner) throw new Error("phone identity disappeared during signup");
    return { userId: winner.user_id, isNewAccount: false };
  }

  await provisionStarterWorkspace(userId);
  return { userId, isNewAccount: true };
}

/** The single place a session is minted for a verified phone. */
async function issueSignIn(
  phoneE164: string,
  meta: SessionMeta,
  displayName: string | null,
  method: "otp" | "truecaller",
): Promise<SignInResult> {
  // A verified code never creates an account. The challenge was only issued for
  // a number that already had one, and this is the second gate for the window
  // between issuing and verifying. Truecaller keeps its existing behaviour.
  const account = await resolveAccount(phoneE164, displayName, {
    create: method === "truecaller",
  });
  if (!account) return { ok: false, reason: "invalid" };
  const { userId, isNewAccount } = account;

  const membership = await one<{ business_id: string }>(
    `SELECT business_id FROM business_members WHERE user_id = ? ORDER BY created_at, business_id LIMIT 1`,
    [userId],
  );
  const businessId = membership?.business_id ?? (await provisionStarterWorkspace(userId)).businessId;

  const user = await one<{ name: string }>(`SELECT name FROM users WHERE id = ?`, [userId]);
  const session = await createSession(userId, businessId, meta);
  await logAudit(businessId, "session", session.sessionId, "signed_in", userId, "Signed in with phone", {
    method,
    isNewAccount,
    ip: meta.ip ?? null,
  });

  return {
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt,
    sessionId: session.sessionId,
    userId,
    businessId,
    isNewAccount,
    displayName: user?.name ?? "Owner",
  };
}

/** Finishes an OTP sign-in. The challenge is single-use and already consumed. */
export async function completeOtp(input: {
  challengeId: string;
  code: string;
  meta?: SessionMeta;
}): Promise<SignInResult> {
  const ip = input.meta?.ip ?? "unknown";
  const gate = await consume(`otp:verify:${ip}`, VERIFY_FAILURES_PER_HOUR * 3, 3600);
  if (!gate.allowed) return { ok: false, reason: "throttled" };

  const outcome = await verifyChallenge(input.challengeId, input.code);
  if (!outcome.ok) return { ok: false, reason: outcome.reason };
  // Only a sign-in challenge mints a session here. A code issued to move or
  // recover an account is finished by that flow's own confirm action.
  if (outcome.purpose !== "signin") return { ok: false, reason: "invalid" };
  return issueSignIn(outcome.phoneE164, input.meta ?? {}, null, "otp");
}

export type TruecallerCompletion =
  | { ok: true; signIn: SignInSuccess; nextPath: string }
  | { ok: false; reason: "invalid" | "expired" | "unverified" | "throttled" };

/**
 * Finishes a Truecaller verification for the browser that started it.
 *
 * The phone number was written by the callback handler from Truecaller's own
 * profile API; nothing here reads client-supplied identity. `claimTruecallerRequest`
 * is the single-use gate, and from there this is the exact same account
 * resolution and session issuance as the OTP path.
 */
export async function completeTruecallerRequest(input: {
  nonce: string;
  binding: string;
  meta?: SessionMeta;
}): Promise<TruecallerCompletion> {
  const claim = await claimTruecallerRequest(input.nonce, input.binding);
  if (!claim.ok) {
    if (claim.reason === "expired") return { ok: false, reason: "expired" };
    return { ok: false, reason: "unverified" };
  }

  try {
    const signIn = await issueSignIn(claim.phoneE164, input.meta ?? {}, null, "truecaller");
    if (!signIn.ok) {
      await releaseTruecallerClaim(input.nonce);
      return { ok: false, reason: signIn.reason === "locked" ? "throttled" : signIn.reason };
    }
    return { ok: true, signIn, nextPath: claim.nextPath };
  } catch (error) {
    // Give the request back rather than burning a completed verification because
    // a write failed. The browser keeps polling and OTP stays available.
    await releaseTruecallerClaim(input.nonce);
    throw error;
  }
}

/** What the sign-in screen may know about available methods. */
export async function verificationMethods(): Promise<{
  otp: { provider: string; ready: boolean; missing: string[] };
  truecaller: { available: boolean };
}> {
  return { otp: smsStatus(), truecaller: { available: truecallerStatus().available } };
}

// ---------------------------------------------------------------------------
// Phone change (signed in) and recovery (SIM lost)
// ---------------------------------------------------------------------------

export async function startPhoneChange(input: {
  userId: string;
  newPhone: string;
  ip?: string | null;
}): Promise<StartResult> {
  const phoneE164 = normalizeIndianMobile(input.newPhone);
  if (!phoneE164) return { ok: false, reason: "invalid_phone" };

  const taken = await one<{ user_id: string }>(
    `SELECT user_id FROM phone_identities WHERE phone_e164 = ?`,
    [phoneE164],
  );
  if (taken) {
    // Same answer as a throttle: do not reveal whose number it is.
    return { ok: false, reason: "throttled", retryAfterSeconds: 0 };
  }
  return startOtp({ phone: phoneE164, purpose: "phone_change", ip: input.ip });
}

export type PhoneChangeResult = { ok: true; phoneE164: string } | { ok: false; reason: string };

/**
 * Moves the signed-in account to a new number.
 *
 * The old identity row is deleted and a new one inserted, in one batch with the
 * session revocation: the schema forbids reassigning a verified number by
 * UPDATE, so a stolen session cannot quietly point the account somewhere else
 * and leave a misleading history.
 */
export async function confirmPhoneChange(input: {
  userId: string;
  currentSessionId: string;
  challengeId: string;
  code: string;
}): Promise<PhoneChangeResult> {
  const outcome = await verifyChallenge(input.challengeId, input.code);
  if (!outcome.ok) return { ok: false, reason: outcome.reason };
  if (outcome.purpose !== "phone_change") return { ok: false, reason: "invalid" };

  const newPhone = outcome.phoneE164;
  const identity = await one<{ id: string; phone_e164: string }>(
    `SELECT id, phone_e164 FROM phone_identities WHERE user_id = ?`,
    [input.userId],
  );
  const at = nowIso();
  const newIdValue = newId();

  await transaction(() => {
    if (identity) queueRun(`DELETE FROM phone_identities WHERE id = ?`, [identity.id]);
    queueRun(
      `INSERT INTO phone_identities (id, user_id, phone_e164, verified_at, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [newIdValue, input.userId, newPhone, at, at, at],
    );
    // Every other device is signed out; this one keeps working.
    queueRun(`DELETE FROM sessions WHERE user_id = ? AND id <> ?`, [input.userId, input.currentSessionId]);
  });

  const context = await one<{ business_id: string }>(
    `SELECT active_business_id AS business_id FROM sessions WHERE id = ?`,
    [input.currentSessionId],
  );
  if (context) {
    await logAudit(
      context.business_id,
      "user",
      input.userId,
      "phone_changed",
      input.userId,
      "Account moved to a new mobile number",
      { from: identity?.phone_e164 ?? null, to: newPhone, otherSessionsRevoked: true },
    );
  }
  return { ok: true, phoneE164: newPhone };
}

/**
 * Recovery without the old SIM.
 *
 * Two factors are required: a printed recovery code (something the person has)
 * and control of a new phone number (something they can receive an OTP on). The
 * old number is never contacted, because it is gone.
 */
export async function startRecovery(input: {
  oldPhone: string;
  newPhone: string;
  ip?: string | null;
}): Promise<{ ok: true; requestId: string; ttlMinutes: number } | StartFailure> {
  const oldPhone = normalizeIndianMobile(input.oldPhone);
  const newPhone = normalizeIndianMobile(input.newPhone);
  if (!oldPhone || !newPhone) return { ok: false, reason: "invalid_phone" };

  const ip = input.ip ?? "unknown";
  const perIp = await consume(`recovery:start-ip:${ip}`, 10, 3600);
  if (!perIp.allowed) return { ok: false, reason: "throttled", retryAfterSeconds: perIp.retryAfterSeconds };

  const sender = getSmsSender();
  if (!sender.configured) {
    return { ok: false, reason: "sms_unavailable", missing: sender.missing, provider: sender.id };
  }

  const challenge = await createChallenge({
    phoneE164: newPhone,
    purpose: "recovery",
    ip: input.ip ?? null,
    sender,
  });
  const requestId = newId();
  await run(
    `INSERT INTO recovery_requests
       (id, old_phone_e164, new_phone_e164, challenge_id, created_at, expires_at, used_at, request_ip)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    [
      requestId,
      oldPhone,
      newPhone,
      challenge.id,
      nowIso(),
      new Date(Date.now() + OTP_TTL_MINUTES * 60_000).toISOString(),
      input.ip ?? null,
    ],
  );
  return { ok: true, requestId, ttlMinutes: OTP_TTL_MINUTES };
}

export type RecoveryResult =
  | { ok: true; phoneE164: string; userId: string }
  | { ok: false; reason: string };

export async function completeRecovery(input: {
  requestId: string;
  code: string;
  recoveryCode: string;
}): Promise<RecoveryResult> {
  const request = await one<{
    old_phone_e164: string;
    new_phone_e164: string;
    challenge_id: string;
    expires_at: string;
    used_at: string | null;
  }>(
    `SELECT old_phone_e164, new_phone_e164, challenge_id, expires_at, used_at
     FROM recovery_requests WHERE id = ?`,
    [input.requestId],
  );
  if (!request || request.used_at) return { ok: false, reason: "invalid" };
  if (request.expires_at <= nowIso()) return { ok: false, reason: "expired" };

  const outcome = await verifyChallenge(request.challenge_id, input.code);
  if (!outcome.ok) return { ok: false, reason: outcome.reason };
  if (outcome.phoneE164 !== request.new_phone_e164) return { ok: false, reason: "invalid" };

  const identity = await one<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM phone_identities WHERE phone_e164 = ?`,
    [request.old_phone_e164],
  );
  if (!identity) return { ok: false, reason: "invalid" };

  const redeemed = await redeemRecoveryCode(identity.user_id, input.recoveryCode);
  if (!redeemed) return { ok: false, reason: "invalid" };

  const at = nowIso();
  const newIdentity = newId();
  await transaction(() => {
    queueRun(`DELETE FROM phone_identities WHERE id = ?`, [identity.id]);
    queueRun(
      `INSERT INTO phone_identities (id, user_id, phone_e164, verified_at, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [newIdentity, identity.user_id, request.new_phone_e164, at, at, at],
    );
    queueRun(`DELETE FROM sessions WHERE user_id = ?`, [identity.user_id]);
    queueRun(`UPDATE recovery_requests SET used_at = ? WHERE id = ?`, [at, input.requestId]);
  });

  const membership = await one<{ business_id: string }>(
    `SELECT business_id FROM business_members WHERE user_id = ? ORDER BY created_at LIMIT 1`,
    [identity.user_id],
  );
  if (membership) {
    await logAudit(
      membership.business_id,
      "user",
      identity.user_id,
      "account_recovered",
      identity.user_id,
      "Account recovered to a new number with a recovery code",
      {
        from: request.old_phone_e164,
        to: request.new_phone_e164,
        sessionsRevoked: true,
      },
    );
  }

  return { ok: true, phoneE164: request.new_phone_e164, userId: identity.user_id };
}
