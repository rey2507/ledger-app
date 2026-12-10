import { afterEach, describe, expect, it } from "vitest";
import { buildApp, istTime } from "./app.js";

describe("GET /api/health", () => {
  let app: ReturnType<typeof buildApp> | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it("returns an IST timestamp after a successful database check", async () => {
    app = buildApp({
      healthCheck: async () => undefined,
      now: () => new Date("2026-12-09T12:00:00.000Z")
    });

    const response = await app.inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok", db: "ok", time_ist: "2026-12-09T17:30:00.000+05:30" });
  });

  it("uses IST across the midnight boundary", () => {
    expect(istTime(new Date("2026-12-09T18:30:00.000Z"))).toBe("2026-12-10T00:00:00.000+05:30");
  });

  it("blocks staging requests without the application access code", async () => {
    app = buildApp({ healthCheck: async () => undefined, environment: "staging", accessCode: "staging-code" });
    const blocked = await app.inject({ method: "GET", url: "/api/health" });
    expect(blocked.statusCode).toBe(401);
    const allowed = await app.inject({ method: "GET", url: "/api/health", headers: { "x-app-access-code": "staging-code" } });
    expect(allowed.statusCode).toBe(200);
  });

  it("returns a database error without crashing when the check fails", async () => {
    app = buildApp({
      healthCheck: async () => { throw new Error("database unavailable"); },
      now: () => new Date("2026-12-09T12:00:00.000Z")
    });

    const response = await app.inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "error", db: "error", time_ist: "2026-12-09T17:30:00.000+05:30" });
  });
});
