import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { createDatabase } from "../db/client.js";
import { LedgerStore } from "../ledger/store.js";
import { AuthService } from "./service.js";
import type { OtpSender } from "./otp.js";

if (!process.env.DATABASE_URL) console.warn("DATABASE_URL missing: auth integration tests skipped. Run npm run test:acceptance for the live gate.");

if (!process.env.DATABASE_URL) {
  describe.skip("Phase 1.5 auth integration", () => {
    it("requires DATABASE_URL", () => undefined);
  });
} else {
  describe("Phase 1.5 auth integration", () => {
    const database = createDatabase(process.env.DATABASE_URL);
    const sent: string[] = [];
    const sender: OtpSender = { async send(_phone, code) { sent.push(code); } };
    let now = new Date();
    const auth = new AuthService(database.pool, sender, () => now);
    const phone = (suffix: number) => `+9198765${suffix.toString().padStart(5, "0")}`;

    beforeAll(async () => {
      await database.pool.query("TRUNCATE sessions, otp_challenges, business_memberships, users, contacts, journal_lines, journal_entries, accounts, businesses RESTART IDENTITY CASCADE");
      await database.pool.query("INSERT INTO businesses (id, name) VALUES (1, 'Default business')");
      await database.pool.query("SELECT setval(pg_get_serial_sequence('businesses', 'id'), 1)");
      await database.pool.query("INSERT INTO accounts (business_id, code, name, kind) VALUES (1, 'cash', 'Cash', 'asset'), (1, 'sales', 'Sales', 'income'), (1, 'customer_receivable', 'Customer receivable', 'receivable'), (1, 'unallocated_customer_credit', 'Unallocated customer credit', 'liability')");
    });

    afterAll(async () => { await database.close(); });

    it("rejects wrong, expired, reused, and sixth-attempt OTPs", async () => {
      const firstPhone = phone(10001);
      await auth.requestOtp(firstPhone);
      await expect(auth.verifyOtp(firstPhone, "000000")).rejects.toThrow("Invalid OTP");
      const firstCode = sent.at(-1)!;
      const firstSession = await auth.verifyOtp(firstPhone, firstCode);
      expect(firstSession.context.businessId).toBe(1);
      await expect(auth.verifyOtp(firstPhone, firstCode)).rejects.toThrow("invalid or expired");

      const expiredPhone = phone(10002);
      await auth.requestOtp(expiredPhone);
      const expiredCode = sent.at(-1)!;
      now = new Date(now.getTime() + 6 * 60 * 1000);
      await expect(auth.verifyOtp(expiredPhone, expiredCode)).rejects.toThrow("invalid or expired");
      now = new Date();

      const attemptPhone = phone(10003);
      await auth.requestOtp(attemptPhone);
      for (let index = 0; index < 5; index += 1) await expect(auth.verifyOtp(attemptPhone, "000000")).rejects.toThrow();
      await expect(auth.verifyOtp(attemptPhone, "000000")).rejects.toThrow();
    });

    it("limits the fourth request in fifteen minutes", async () => {
      const requestPhone = phone(10004);
      await auth.requestOtp(requestPhone); await auth.requestOtp(requestPhone); await auth.requestOtp(requestPhone);
      await expect(auth.requestOtp(requestPhone)).rejects.toThrow("Too many OTP requests");
    });

    it("revokes and expires sessions and blocks staging requests without access code", async () => {
      const firstPhone = phone(10005);
      await auth.requestOtp(firstPhone); const first = await auth.verifyOtp(firstPhone, sent.at(-1)!);
      expect(await auth.getSession(first.token)).not.toBeNull();
      const firstContact = await new LedgerStore(database.pool).forBusiness(first.context.businessId).createContact({ name: "Business A contact", city_status: "unknown" });

      await auth.requestOtp(phone(10006)); const second = await auth.verifyOtp(phone(10006), sent.at(-1)!);
      expect(second.context.businessId).not.toBe(first.context.businessId);
      const secondContact = await new LedgerStore(database.pool).forBusiness(second.context.businessId).createContact({ name: "Business B contact", city_status: "unknown" });

      const app = buildApp({ healthCheck: async () => undefined, auth, store: new LedgerStore(database.pool), environment: "staging", accessCode: "staging-code" });
      const unauthenticated = await app.inject({ method: "GET", url: "/api/contacts", headers: { "x-app-access-code": "staging-code" } });
      expect(unauthenticated.statusCode).toBe(401);
      const crossBusiness = await app.inject({ method: "GET", url: `/api/contacts/${secondContact.id}/balance`, headers: { "x-app-access-code": "staging-code", cookie: `ledger_session=${first.token}` } });
      expect(crossBusiness.statusCode).toBe(404);
      const reverseCrossBusiness = await app.inject({ method: "GET", url: `/api/contacts/${firstContact.id}/balance`, headers: { "x-app-access-code": "staging-code", cookie: `ledger_session=${second.token}` } });
      expect(reverseCrossBusiness.statusCode).toBe(404);
      await auth.logout(first.token);
      expect(await auth.getSession(first.token)).toBeNull();
      now = new Date(now.getTime() + 31 * 24 * 60 * 60 * 1000);
      expect(await auth.getSession(second.token)).toBeNull();
      const blocked = await app.inject({ method: "GET", url: "/api/health" });
      expect(blocked.statusCode).toBe(401);
      const allowed = await app.inject({ method: "GET", url: "/api/health", headers: { "x-app-access-code": "staging-code" } });
      expect(allowed.statusCode).toBe(200);
      await app.close();
    });
  });
}
