import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { sessionCookieOptions } from "./auth/routes.js";

describe("startup configuration", () => {
  it("refuses startup with missing variables and names only the variables", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({})).not.toThrow(/secret|password|postgresql:\/\//i);
  });

  it("requires HTTPS for production", () => {
    expect(() => loadConfig({ DATABASE_URL: "placeholder", NODE_ENV: "production", PUBLIC_BASE_URL: "http://example.invalid" })).toThrow("https");
  });
});

describe("session cookie transport", () => {
  it("is secure only for HTTPS deployments", () => {
    expect(sessionCookieOptions(false).secure).toBe(false);
    expect(sessionCookieOptions(true).secure).toBe(true);
  });
});
