import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { all, one, queueRun, run, transaction } from "../db";
import { logAudit } from "../ledger";
import { ensureSeeded } from "../seed";
import { ensureBootstrapPasswords } from "./bootstrap";
import { MIN_PASSWORD_LENGTH, hashPassword, verifyPassword } from "./password";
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

/** Session-derived context. Never throws: returns null when unauthenticated. */
export async function getWorkspace(): Promise<WorkspaceContext | null> {
  await ensureSeeded();
  await ensureBootstrapPasswords();

  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const session = await findSession(token);
  if (!session) return null;

  const user = await one<{ id: string; name: string; email: string | null }>(
    `SELECT id, name, email FROM users WHERE id = ?`,
    [session.user_id],
  );
  if (!user) {
    await deleteSessionById(session.id);
    return null;
  }

  const memberships = await listMemberships(user.id);
  if (memberships.length === 0) {
    // A user with no membership cannot be shown any books.
    await deleteSessionById(session.id);
    return null;
  }

  const active =
    memberships.find((membership) => membership.businessId === session.active_business_id) ??
    memberships[0];
  if (active.businessId !== session.active_business_id) {
    await setSessionBusiness(session.id, active.businessId);
  }

  const business = await one<Business>(`SELECT * FROM business WHERE id = ?`, [active.businessId]);
  if (!business) {
    await deleteSessionById(session.id);
    return null;
  }

  await touchSession(session.id);

  return {
    sessionId: session.id,
    user,
    business,
    role: active.role,
    memberships,
  };
}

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

  const email = emailInput.trim().toLowerCase();
  const throttleKey = `${email}|${meta.ip ?? "unknown"}`;
  if (!consumeLoginAttempt(throttleKey)) return { ok: false, reason: "locked" };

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

  resetLoginAttempts(throttleKey);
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
  | { ok: false; reason: "unauthenticated" | "invalid" | "weak" | "same" | "locked" };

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
  if (!consumeLoginAttempt(throttleKey)) return { ok: false, reason: "locked" };

  const row = await one<{ password_hash: string | null }>(
    `SELECT password_hash FROM users WHERE id = ?`,
    [context.user.id],
  );
  if (!row || !verifyPassword(currentPassword, row.password_hash)) {
    return { ok: false, reason: "invalid" };
  }

  if (nextPassword.length < MIN_PASSWORD_LENGTH) return { ok: false, reason: "weak" };
  if (verifyPassword(nextPassword, row.password_hash)) return { ok: false, reason: "same" };

  resetLoginAttempts(throttleKey);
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
  await run(`UPDATE users SET password_hash = ? WHERE id = ?`, [hashPassword(password), userId]);
}

export { ROLES, ROLE_PERMISSIONS, can, isRole, permissionsOf } from "./permissions";
export type { Permission, Role } from "./permissions";
