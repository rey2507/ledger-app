import { timingSafeEqual } from "node:crypto";
import { normalizeIndianPhone } from "../auth/phone.js";
import type { OtpSender } from "../auth/otp.js";

type RelayCode = { code: string; expiresAt: number };

export class StagingRelayOtpSender implements OtpSender {
  private readonly latest = new Map<string, RelayCode>();

  constructor(private readonly environment: string, private readonly relayToken?: string, private readonly now: () => number = () => Date.now()) {}

  async send(phone: string, code: string): Promise<void> {
    if (this.environment === "production") throw new Error("Staging OTP relay is not available in production");
    if (this.environment !== "staging" || !this.relayToken) throw new Error("OTP relay is not configured");
    this.latest.set(phone, { code, expiresAt: this.now() + 5 * 60 * 1000 });
  }

  read(phoneValue: unknown, authorization: string | undefined): string | null {
    if (!this.relayToken || !authorization?.startsWith("Bearer ")) return null;
    const supplied = Buffer.from(authorization.slice(7));
    const expected = Buffer.from(this.relayToken);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
    let phone: string;
    try { phone = normalizeIndianPhone(phoneValue); } catch { return null; }
    const entry = this.latest.get(phone);
    if (!entry || entry.expiresAt <= this.now()) { this.latest.delete(phone); return null; }
    this.latest.delete(phone);
    return entry.code;
  }
}
