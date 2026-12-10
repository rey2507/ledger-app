import { describe, expect, it } from "vitest";
import { ConsoleOtpSender, ProviderOtpSender } from "./otp.js";
import { FixedWindowRateLimiter } from "./rate-limit.js";

describe("OTP adapters and rate limiting", () => {
  it("refuses ConsoleOtpSender in production", async () => {
    await expect(new ConsoleOtpSender("production", () => undefined).send("+919876543210", "123456")).rejects.toThrow("only available in development");
  });

  it("requires provider configuration", async () => {
    await expect(new ProviderOtpSender({}).send("+919876543210", "123456")).rejects.toThrow("SMS provider not configured");
  });

  it("limits requests in a fixed window", () => {
    const limiter = new FixedWindowRateLimiter();
    expect(limiter.allow("ip", 3, 1000, 0)).toBe(true);
    expect(limiter.allow("ip", 3, 1000, 1)).toBe(true);
    expect(limiter.allow("ip", 3, 1000, 2)).toBe(true);
    expect(limiter.allow("ip", 3, 1000, 3)).toBe(false);
    expect(limiter.allow("ip", 3, 1000, 1001)).toBe(true);
  });
});
