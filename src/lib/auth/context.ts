import "server-only";

import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createHash } from "node:crypto";
import { all, one, queueRun, readQueries, run, transaction } from "../db";
import { logAudit } from "../ledger";
import { ensureSeeded } from "../seed";
import { ensureBootstrapPasswords } from "./bootstrap";
import { hashPassword, verifyPassword } from "./password";
import {
  PASSWORD_SIGN_IN_MAX_LENGTH,
  normalizeEmail,
  passwordCharacterCount,
  validateEmail,
  validatePassword,
  type PasswordProblem,
} from "./credential-policy";
import { can, isRole, type Permission, type Role } from "./permissions";
import { consumeLoginAttempt, resetLoginAttempts } from "./rate-limit";
import {
  SESSION_COOKIE,
  buildSession,
  createSession,
  deleteSessionById,
  deleteSessionByToken,
  findSession,
  pruneExpiredSessions,
  queueCreateSession,
  setSessionBusiness,
  touchSession,
  type SessionMeta,
} from "./session-store";

/**
 * Authorisation.
 *
 * There is no ambient "current business". Every request resolves a session,
 * then a membership on that session's active business. A business id arriving
 * from the client is only ever a *candidate*: it must match a membership row or
 * the request is refused.
 */
export interface Business {
  id: string;
  name: string;
  legal_name: string | null;
  currency: string;
  locale: string;
  timezone: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string | null;
}

export interface Membership {
  businessId: string;
  businessName: string;
  role: Role;
}

export interface WorkspaceContext {
  sessionId: string;
  user: SessionUser;
  business: Business;
  role: Role;
  memberships: Membership[];
  /**
   * The language this person declared as primary, already read with the
   * session. `getLocale()` used to ask for it in a second round trip on every
   * page; it now comes with the context.
   */
  primaryLanguage: string | null;
}

interface UserRow extends SessionUser {
  password_hash: string | null;
}

interface MembershipRow {
  business_id: string;
  business_name: string;
  role: string;
}

export async function listMemberships(userId: string): Promise<Membership[]> {
  return (await all<MembershipRow>(
    `SELECT m.business_id, m.role, b.name AS business_name
     FROM business_members m
     JOIN business b ON b.id = m.business_id
     WHERE m.user_id = ?
     ORDER BY b.created_at, b.name`,
    [userId],
  )).map((row) => ({
    businessId: row.business_id,
    businessName: row.business_name,
    role: isRole(row.role) ? row.role : "viewer",
  }));
}

export async function listBusinessMembers(businessId: string): Promise<{
  userId: string;
  name: string;
  email: string | null;
  role: Role;
}[]> {
  return (await all<{ user_id: string; name: string; email: string | null; role: string }>(
    `SELECT m.user_id, u.name, u.email, m.role
     FROM business_members m
     JOIN users u ON u.id = m.user_id
     WHERE m.business_id = ?
     ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'accountant' THEN 2 ELSE 3 END, u.name`,
    [businessId],
  )).map((row) => ({
    userId: row.user_id,
    name: row.name,
    email: row.email,
    role: isRole(row.role) ? row.role : "viewer",
  }));
}

/** One row of the joined session resolution below. */
interface SessionJoinRow {
  session_id: string;
  active_business_id: string;
  last_seen_at: string;
  expires_at: string;
  user_id: string | null;
  user_name: string | null;
  user_email: string | null;
  member_business_id: string | null;
  member_role: string | null;
  b_id: string | null;
  b_name: string | null;
  legal_name: string | null;
  currency: string | null;
  locale: string | null;
  timezone: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  primary_language: string | null;
}

/**
 * The one query that resolves a session.
 *
 * It returns the session, its user, one row per membership with that business,
 * and the person's declared language. Before Phase 1 this was five separate
 * reads (session, user, memberships, business) plus a session write, and every
 * one of them was a network round trip to D1.
 *
 * Nothing is trusted from the browser: the lookup is by the hash of the token,
 * and the business shown is always one this user actually holds a membership
 * for. A session that points at a business the user does not belong to falls
 * back to the first real membership, exactly as before.
 */
const SESSION_JOIN = `
  SELECT s.id AS session_id, s.active_business_id, s.last_seen_at, s.expires_at,
         u.id AS user_id, u.name AS user_name, u.email AS user_email,
         m.business_id AS member_business_id, m.role AS member_role,
         b.id AS b_id, b.name AS b_name, b.legal_name, b.currency, b.locale,
         b.timezone, b.address, b.phone, b.email, b.gstin,
         lang.locale AS primary_language
  FROM sessions s
  LEFT JOIN users u ON u.id = s.user_id
  LEFT JOIN business_members m ON m.user_id = s.user_id
  LEFT JOIN business b ON b.id = m.business_id
  LEFT JOIN user_languages lang ON lang.user_id = s.user_id AND lang.is_primary = 1
  WHERE s.token_hash = ?
  ORDER BY b.created_at, b.name`;

/**
 * Resolves an opaque session token into a workspace, or null.
 *
 * Separate from `getWorkspace()` so the rules can be tested directly, without
 * a request or a cookie store. Every check the previous implementation made is
 * still here, in the same order of consequence:
 *
 *   - an unknown token resolves to nothing;
 *   - an expired token is deleted and resolves to nothing;
 *   - a token whose user is gone is deleted and resolves to nothing;
 *   - a user with no membership is deleted and resolves to nothing;
 *   - the active business must be one of the user's memberships.
 *
 * Reads cost one round trip. Writes happen only when something actually
 * changed: an expired or orphaned session, a session pointing at a business
 * the user is not in, or a last-seen stamp older than one minute.
 */
export async function resolveSessionContext(token: string): Promise<WorkspaceContext | null> {
  if (!token) return null;

  const joined = await readQueries({
    session: {
      sql: SESSION_JOIN,
      params: [createHash("sha256").update(token).digest("hex")],
    },
  });
  const found = joined.session as unknown as SessionJoinRow[];
  const first = found[0];
  if (!first) return null;

  const sessionId = first.session_id;
  const nowIsoValue = new Date().toISOString();

  if (!first.user_id || first.expires_at <= nowIsoValue) {
    await deleteSessionById(sessionId);
    return null;
  }

  const memberships: Membership[] = [];
  for (const row of found) {
    if (!row.member_business_id || !row.b_id) continue;
    memberships.push({
      businessId: row.member_business_id,
      businessName: row.b_name ?? row.member_business_id,
      role: isRole(row.member_role ?? "") ? (row.member_role as Role) : "viewer",
    });
  }
  if (memberships.length === 0) {
    // A user with no membership cannot be shown any books.
    await deleteSessionById(sessionId);
    return null;
  }

  const active =
    memberships.find((membership) => membership.businessId === first.active_business_id) ??
    memberships[0];

  const businessRow = found.find((row) => row.b_id === active.businessId);
  if (!businessRow) {
    await deleteSessionById(sessionId);
    return null;
  }

  // The session points at a business this person is not a member of (or at no
  // business). Move it to the one that resolved, so the decision is not remade
  // on every request.
  if (active.businessId !== first.active_business_id) {
    await setSessionBusiness(sessionId, active.businessId);
  }

  await touchSessionIfStale(sessionId, first.last_seen_at);

  return {
    sessionId,
    user: { id: first.user_id, name: first.user_name ?? "", email: first.user_email },
    business: {
      id: businessRow.b_id as string,
      name: businessRow.b_name ?? "",
      legal_name: businessRow.legal_name,
      currency: businessRow.currency ?? "INR",
      locale: businessRow.locale ?? "en",
      timezone: businessRow.timezone ?? "Asia/Kolkata",
      address: businessRow.address,
      phone: businessRow.phone,
      email: businessRow.email,
      gstin: businessRow.gstin,
    },
    role: active.role,
    memberships,
    primaryLanguage: first.primary_language,
  };
}

/**
 * Extends a session at most once a minute, and sends no statement otherwise.
 *
 * The old version ran the UPDATE on every page request and let the WHERE clause
 * decide whether the row changed. On D1 that still cost a write on every tap: a
 * write goes through the database's single write path. The row was just read, so
 * the same test is made here, in memory, and an unchanged session costs nothing.
 * The expiry window is unchanged.
 */
async function touchSessionIfStale(sessionId: string, lastSeenAt: string): Promise<void> {
  const lastSeen = new Date(lastSeenAt).getTime();
  if (Number.isFinite(lastSeen) && lastSeen >= Date.now() - 60_000) return;
  await touchSession(sessionId);
}

/**
 * Session-derived context. Never throws: returns null when unauthenticated.
 *
 * Wrapped in `cache()` so the layout, the page and `getLocale()` share one
 * resolution per request instead of repeating the session lookup, the user row,
 * the membership list, the business row and the last-seen write for every one
 * of them.
 */
export const getWorkspace = cache(async (): Promise<WorkspaceContext | null> => {
  await ensureSeeded();
  await ensureBootstrapPasswords();

  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  return resolveSessionContext(token);
});

/** For pages: unauthenticated visitors are sent to /login. */
export async function requireWorkspace(
  permission: Permission = "financial:read",
): Promise<WorkspaceContext> {
  const context = await getWorkspace();
  if (!context) redirect("/login");
  if (!can(context.role, permission)) redirect("/");
  return context;
}

/** For server actions: null means "not allowed", and nothing was written. */
export async function authorize(permission: Permission): Promise<WorkspaceContext | null> {
  const context = await getWorkspace();
  if (!context) return null;
  return can(context.role, permission) ? context : null;
}

export type SignInResult =
  | { ok: true; token: string; expiresAt: string }
  | { ok: false; reason: "invalid" | "locked" | "no_workspace" };

export async function signInWithPassword(
  emailInput: string,
  password: string,
  meta: SessionMeta = {},
): Promise<SignInResult> {
  await ensureSeeded();
  await ensureBootstrapPasswords();

  // The browser is never trusted for syntax, and the same normal form is used
  // for the lookup whether the address was typed here or sent directly.
  const emailCheck = validateEmail(emailInput);
  if (!emailCheck.ok) return { ok: false, reason: "invalid" };
  const email = normalizeEmail(emailCheck.email);

  // The new maximum is not applied to sign-in: an older account may hold a
  // longer password. Only absurd payloads are refused.
  if (!password || passwordCharacterCount(password) > PASSWORD_SIGN_IN_MAX_LENGTH) {
    return { ok: false, reason: "invalid" };
  }

  const throttleKey = `${email}|${meta.ip ?? "unknown"}`;
  if (!(await consumeLoginAttempt(throttleKey))) return { ok: false, reason: "locked" };

  const user = email
    ? await one<UserRow>(
        `SELECT id, name, email, password_hash FROM users
         WHERE lower(email) = ? ORDER BY created_at LIMIT 1`,
        [email],
      )
    : null;

  const valid = verifyPassword(password, user?.password_hash ?? null);
  if (!valid || !user) {
    return { ok: false, reason: "invalid" };
  }

  await resetLoginAttempts(throttleKey);
  await pruneExpiredSessions();

  const membership = await one<{ business_id: string }>(
    `SELECT business_id FROM business_members WHERE user_id = ? ORDER BY created_at, business_id LIMIT 1`,
    [user.id],
  );
  if (!membership) return { ok: false, reason: "no_workspace" };

  const session = await createSession(user.id, membership.business_id, meta);
  await logAudit(membership.business_id, "session", session.sessionId, "signed_in", user.id, "Signed in", {
    ip: meta.ip ?? null,
  });
  return { ok: true, token: session.token, expiresAt: session.expiresAt };
}

export async function signOutCurrentSession(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await deleteSessionByToken(token);
}

export type SwitchResult = "ok" | "unauthenticated" | "forbidden";

export async function switchBusinessForSession(businessId: string): Promise<SwitchResult> {
  const context = await getWorkspace();
  if (!context) return "unauthenticated";
  const target = context.memberships.find((membership) => membership.businessId === businessId);
  if (!target) return "forbidden";
  await setSessionBusiness(context.sessionId, businessId);
  await logAudit(
    businessId,
    "session",
    context.sessionId,
    "business_switched",
    context.user.id,
    "Switched business",
    { from: context.business.id, to: businessId },
  );
  return "ok";
}

export type PasswordChangeResult =
  | { ok: true; token: string; expiresAt: string }
  | {
      ok: false;
      reason: "unauthenticated" | "invalid" | "weak" | "same" | "locked";
      problem?: PasswordProblem;
    };

/**
 * Self-service password rotation.
 *
 * The current password is required even though the caller holds a session — a
 * borrowed unlocked browser must not be enough to take over the account. On
 * success every existing session for the user is revoked (including the one that
 * asked), and a fresh session is minted for this device, so a stolen cookie or
 * an open mirror of the old login stops working immediately.
 */
export async function changeOwnPassword(
  currentPassword: string,
  nextPassword: string,
  meta: SessionMeta = {},
): Promise<PasswordChangeResult> {
  const context = await getWorkspace();
  if (!context) return { ok: false, reason: "unauthenticated" };

  const throttleKey = `password-change|${context.user.id}|${meta.ip ?? "unknown"}`;
  if (!(await consumeLoginAttempt(throttleKey))) return { ok: false, reason: "locked" };

  const row = await one<{ password_hash: string | null }>(
    `SELECT password_hash FROM users WHERE id = ?`,
    [context.user.id],
  );
  if (!row || !verifyPassword(currentPassword, row.password_hash)) {
    return { ok: false, reason: "invalid" };
  }

  // The new policy applies only to a password being chosen now. The current
  // password was verified above with the stored hash, whatever its age.
  const policy = validatePassword(nextPassword);
  if (!policy.ok) return { ok: false, reason: "weak", problem: policy.reason };
  if (verifyPassword(nextPassword, row.password_hash)) return { ok: false, reason: "same" };

  await resetLoginAttempts(throttleKey);
  const nextHash = hashPassword(nextPassword);
  const businessId = context.business.id;
  const userId = context.user.id;

  // One atomic write: change the hash, revoke every existing session, and issue
  // this device a fresh one. A partial result would leave the account either
  // locked out or still reachable with a stolen cookie.
  const issued = buildSession(userId, businessId, meta);
  await transaction(() => {
    run(`UPDATE users SET password_hash = ? WHERE id = ?`, [nextHash, userId]);
    queueRun(`DELETE FROM sessions WHERE user_id = ?`, [userId]);
    queueCreateSession(issued);
  });
  const created = {
    token: issued.token,
    expiresAt: issued.expiresAt,
    sessionId: issued.sessionId,
  };

  await logAudit(businessId, "user", userId, "password_changed", userId, "Password changed", {
    sessionsRevoked: true,
    newSession: created.sessionId,
  });

  return { ok: true, token: created.token, expiresAt: created.expiresAt };
}

/** Used by the operator tooling to rotate a password. */
export async function setUserPassword(userId: string, password: string): Promise<void> {
  const policy = validatePassword(password);
  if (!policy.ok) throw new Error(`Password does not meet the policy: ${policy.reason}`);
  await run(`UPDATE users SET password_hash = ? WHERE id = ?`, [hashPassword(password), userId]);
}

export { ROLES, ROLE_PERMISSIONS, can, isRole, permissionsOf } from "./permissions";
export type { Permission, Role } from "./permissions";
