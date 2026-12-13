import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { all, newId, one, queueRun, run, type SqlParam } from "../db";

/**
 * Sessions are server-side records. The browser only ever holds an opaque
 * random token; the database stores its SHA-256, so a leaked database file does
 * not hand over live sessions.
 */
export const SESSION_COOKIE = "khata_session";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SessionRecord {
  id: string;
  user_id: string;
  active_business_id: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}

export interface SessionMeta {
  userAgent?: string | null;
  ip?: string | null;
}

export interface IssuedSession {
  token: string;
  expiresAt: string;
  sessionId: string;
}

const INSERT_SESSION = `INSERT INTO sessions (id, user_id, active_business_id, token_hash, user_agent, ip, created_at, last_seen_at, expires_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Builds a session record without touching the database.
 *
 * Password rotation revokes every session and issues a new one in the same
 * atomic write, so the record has to exist before the batch is assembled.
 */
export function buildSession(
  userId: string,
  businessId: string,
  meta: SessionMeta = {},
): IssuedSession & { params: SqlParam[] } {
  const token = randomBytes(32).toString("base64url");
  const id = newId();
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  return {
    token,
    expiresAt,
    sessionId: id,
    params: [
      id,
      userId,
      businessId,
      hashToken(token),
      meta.userAgent?.slice(0, 300) ?? null,
      meta.ip?.slice(0, 60) ?? null,
      createdAt,
      createdAt,
      expiresAt,
    ],
  };
}

/** Queues the INSERT for a built session. Only valid inside a write batch. */
export function queueCreateSession(issued: IssuedSession & { params: SqlParam[] }): void {
  queueRun(INSERT_SESSION, issued.params);
}

/** Issues a session on its own (outside any other write). */
export async function createSession(
  userId: string,
  businessId: string,
  meta: SessionMeta = {},
): Promise<IssuedSession> {
  const issued = buildSession(userId, businessId, meta);
  await run(INSERT_SESSION, issued.params);
  return { token: issued.token, expiresAt: issued.expiresAt, sessionId: issued.sessionId };
}

/** Returns a live session, or null for unknown/expired tokens. */
export async function findSession(token: string): Promise<SessionRecord | null> {
  if (!token) return null;
  const row = await one<SessionRecord>(
    `SELECT id, user_id, active_business_id, created_at, last_seen_at, expires_at
     FROM sessions WHERE token_hash = ?`,
    [hashToken(token)],
  );
  if (!row) return null;
  if (row.expires_at <= new Date().toISOString()) {
    await deleteSessionById(row.id);
    return null;
  }
  return row;
}

/** Sliding expiry, written at most once a minute to keep reads cheap. */
export async function touchSession(id: string): Promise<void> {
  const now = new Date();
  await run(
    `UPDATE sessions SET last_seen_at = ?, expires_at = ?
     WHERE id = ? AND last_seen_at < ?`,
    [
      now.toISOString(),
      new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
      id,
      new Date(now.getTime() - 60_000).toISOString(),
    ],
  );
}

export async function setSessionBusiness(id: string, businessId: string): Promise<void> {
  await run(`UPDATE sessions SET active_business_id = ? WHERE id = ?`, [businessId, id]);
}

export async function deleteSessionById(id: string): Promise<void> {
  await run(`DELETE FROM sessions WHERE id = ?`, [id]);
}

export async function deleteSessionByToken(token: string): Promise<void> {
  if (!token) return;
  await run(`DELETE FROM sessions WHERE token_hash = ?`, [hashToken(token)]);
}

export async function deleteSessionsForUser(userId: string): Promise<void> {
  await run(`DELETE FROM sessions WHERE user_id = ?`, [userId]);
}

export interface SessionSummary {
  id: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

/** Every live session for one user, newest first. Used by device revocation. */
export async function listSessionsForUser(
  userId: string,
  currentSessionId: string | null,
): Promise<SessionSummary[]> {
  const rows = await all<{
    id: string;
    user_agent: string | null;
    ip: string | null;
    created_at: string;
    last_seen_at: string;
    expires_at: string;
  }>(
    `SELECT id, user_agent, ip, created_at, last_seen_at, expires_at
     FROM sessions WHERE user_id = ? AND expires_at > ?
     ORDER BY last_seen_at DESC`,
    [userId, new Date().toISOString()],
  );
  return rows.map((row) => ({
    id: row.id,
    userAgent: row.user_agent,
    ip: row.ip,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    current: row.id === currentSessionId,
  }));
}

/** Revocation is scoped to the owner: knowing a session id is not authorisation. */
export async function revokeSessionForUser(userId: string, sessionId: string): Promise<boolean> {
  const result = await run(`DELETE FROM sessions WHERE id = ? AND user_id = ?`, [sessionId, userId]);
  return result.changes > 0;
}

export async function pruneExpiredSessions(): Promise<void> {
  await run(`DELETE FROM sessions WHERE expires_at <= ?`, [new Date().toISOString()]);
}
