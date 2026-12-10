import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { StagingRelayOtpSender } from "./relay.js";

describe("staging OTP relay", () => {
  it("refuses to send in production", async () => {
    await expect(new StagingRelayOtpSender("production", "relay", () => 0).send("+919876543210", "123456")).rejects.toThrow("not available in production");
  });

  it("requires the relay token, expires, and is single use", async () => {
    let now = 0;
    const relay = new StagingRelayOtpSender("staging", "relay-token", () => now);
    await relay.send("+919876543210", "123456");
    expect(relay.read("9876543210", undefined)).toBeNull();
    expect(relay.read("9876543210", "Bearer wrong")).toBeNull();
    expect(relay.read("9876543210", "Bearer relay-token")).toBe("123456");
    expect(relay.read("9876543210", "Bearer relay-token")).toBeNull();
    await relay.send("+919876543210", "654321");
    now = 5 * 60 * 1000;
    expect(relay.read("9876543210", "Bearer relay-token")).toBeNull();
  });

  it("protects the relay endpoint with a 404 token gate", async () => {
    let now = 0;
    const relay = new StagingRelayOtpSender("staging", "relay-token", () => now);
    await relay.send("+919876543210", "123456");
    const app = buildApp({ healthCheck: async () => undefined, environment: "test", relay });
    const missing = await app.inject({ method: "GET", url: "/api/staging/otp?phone=9876543210" });
    expect(missing.statusCode).toBe(404);
    await relay.send("+919876543210", "654321");
    const allowed = await app.inject({ method: "GET", url: "/api/staging/otp?phone=9876543210", headers: { authorization: "Bearer relay-token" } });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toEqual({ code: "654321" });
    await app.close();
  });
});
