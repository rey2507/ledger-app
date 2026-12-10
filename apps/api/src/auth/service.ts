import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { normalizeIndianPhone } from "./phone.js";
import { generateOtp, type OtpSender } from "./otp.js";

export const SESSION_COOKIE = "ledger_session";
const OTP_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type AuthContext = { userId: number; businessId: number; phone: string };

export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sameSecret(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)}******${phone.slice(-2)}`;
}

export class AuthService {
  constructor(private readonly pool: Pool, private readonly sender: OtpSender, private readonly now: () => Date = () => new Date()) {}

  async requestOtp(value: unknown): Promise<{ status: "ok"; phone: string }> {
    const phone = normalizeIndianPhone(value);
    const recent = await this.pool.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM otp_challenges WHERE phone = $1 AND created_at >= $2", [phone, new Date(this.now().getTime() - 15 * 60 * 1000)]);
    if (Number(recent.rows[0].count) >= 3) throw new Error("Too many OTP requests. Try again later");
    const code = generateOtp();
    await this.sender.send(phone, code);
    await this.pool.query("INSERT INTO otp_challenges (phone, code_hash, expires_at) VALUES ($1, $2, $3)", [phone, hashSecret(code), new Date(this.now().getTime() + OTP_TTL_MS)]);
    return { status: "ok", phone: maskPhone(phone) };
  }

  async verifyOtp(value: unknown, code: unknown): Promise<{ context: AuthContext; token: string }> {
    const phone = normalizeIndianPhone(value);
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new Error("OTP must be a 6-digit code");
    const client = await this.pool.connect();
    let finished = false;
    try {
      await client.query("BEGIN");
      const challenge = await client.query<{ id: number; code_hash: string; expires_at: Date; attempts: number }>("SELECT id, code_hash, expires_at, attempts FROM otp_challenges WHERE phone = $1 AND used_at IS NULL ORDER BY created_at DESC LIMIT 1 FOR UPDATE", [phone]);
      if (!challenge.rowCount) throw new Error("OTP is invalid or expired");
      const current = challenge.rows[0];
      if (current.expires_at.getTime() <= this.now().getTime()) {
        await client.query("UPDATE otp_challenges SET used_at = $1 WHERE id = $2", [this.now(), current.id]);
        await client.query("COMMIT");
        finished = true;
        throw new Error("OTP is invalid or expired");
      }
      if (current.attempts >= 5) {
        await client.query("UPDATE otp_challenges SET used_at = $1 WHERE id = $2", [this.now(), current.id]);
        await client.query("COMMIT");
        finished = true;
        throw new Error("Too many OTP attempts");
      }
      if (!sameSecret(hashSecret(code), current.code_hash)) {
        const attempts = current.attempts + 1;
        await client.query("UPDATE otp_challenges SET attempts = $1, used_at = CASE WHEN $1 >= 5 THEN $2 ELSE used_at END WHERE id = $3", [attempts, this.now(), current.id]);
        await client.query("COMMIT");
        finished = true;
        throw new Error(attempts >= 5 ? "Too many OTP attempts" : "Invalid OTP");
      }
      await client.query("UPDATE otp_challenges SET used_at = $1 WHERE id = $2", [this.now(), current.id]);
      const userResult = await client.query<{ id: number }>("SELECT id FROM users WHERE phone = $1", [phone]);
      let userId: number;
      let businessId: number;
      if (userResult.rowCount) {
        userId = Number(userResult.rows[0].id);
        const membership = await client.query<{ business_id: number }>("SELECT business_id FROM business_memberships WHERE user_id = $1 ORDER BY id LIMIT 1", [userId]);
        if (membership.rowCount) {
          businessId = Number(membership.rows[0].business_id);
        } else {
          businessId = await this.assignBusiness(client, userId, phone);
        }
      } else {
        const user = await client.query<{ id: number }>("INSERT INTO users (phone) VALUES ($1) RETURNING id", [phone]);
        userId = Number(user.rows[0].id);
        businessId = await this.assignBusiness(client, userId, phone);
      }
      const token = randomBytes(32).toString("hex");
      await client.query("INSERT INTO sessions (user_id, business_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)", [userId, businessId, hashSecret(token), new Date(this.now().getTime() + SESSION_TTL_MS)]);
      await client.query("COMMIT");
      finished = true;
      return { context: { userId, businessId, phone }, token };
    } catch (error) {
      if (!finished) await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async assignBusiness(client: PoolClient, userId: number, phone: string): Promise<number> {
    await client.query("SELECT pg_advisory_xact_lock($1)", [918273]);
    const membershipCount = await client.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM business_memberships");
    let businessId = 1;
    if (Number(membershipCount.rows[0].count) > 0) {
      const business = await client.query<{ id: number }>("INSERT INTO businesses (name) VALUES ($1) RETURNING id", [`Business ${phone}`]);
      businessId = Number(business.rows[0].id);
    }
    await client.query("INSERT INTO business_memberships (user_id, business_id, role) VALUES ($1, $2, 'owner')", [userId, businessId]);
    return businessId;
  }

  async getSession(token: string | undefined): Promise<AuthContext | null> {
    if (!token) return null;
    const result = await this.pool.query<{ user_id: number; business_id: number; phone: string }>("SELECT s.user_id, s.business_id, u.phone FROM sessions s JOIN users u ON u.id = s.user_id JOIN business_memberships m ON m.user_id = s.user_id AND m.business_id = s.business_id WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > $2", [hashSecret(token), this.now()]);
    if (!result.rowCount) return null;
    return { userId: Number(result.rows[0].user_id), businessId: Number(result.rows[0].business_id), phone: result.rows[0].phone };
  }

  async logout(token: string | undefined): Promise<void> {
    if (token) await this.pool.query("UPDATE sessions SET revoked_at = $1 WHERE token_hash = $2 AND revoked_at IS NULL", [this.now(), hashSecret(token)]);
  }
}
