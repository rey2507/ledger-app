import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AuthService, SESSION_COOKIE } from "./service.js";
import { FixedWindowRateLimiter } from "./rate-limit.js";

function authError(reply: FastifyReply, error: unknown) {
  return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid request" });
}

export async function requireSession(auth: AuthService, request: FastifyRequest, reply: FastifyReply) {
  const context = await auth.getSession(request.cookies?.[SESSION_COOKIE]);
  if (!context) {
    reply.code(401).send({ error: "Phone verification required" });
    return null;
  }
  return context;
}

export function sessionCookieOptions(secure: boolean) {
  return { httpOnly: true, secure, sameSite: "lax" as const, path: "/", maxAge: 30 * 24 * 60 * 60 };
}

export function registerAuthRoutes(app: FastifyInstance, auth: AuthService, secureCookies: boolean): void {
  const limiter = new FixedWindowRateLimiter();
  app.post<{ Body: { phone?: unknown } }>("/api/auth/request-otp", async (request, reply) => {
    if (!limiter.allow(`request:${request.ip}`, 10, 15 * 60 * 1000)) return reply.code(429).send({ error: "Too many login requests. Try again later" });
    try { return await auth.requestOtp(request.body?.phone); } catch (error) { return authError(reply, error); }
  });

  app.post<{ Body: { phone?: unknown; code?: unknown } }>("/api/auth/verify-otp", async (request, reply) => {
    if (!limiter.allow(`verify:${request.ip}`, 20, 15 * 60 * 1000)) return reply.code(429).send({ error: "Too many verification requests. Try again later" });
    try {
      const result = await auth.verifyOtp(request.body?.phone, request.body?.code);
      reply.setCookie(SESSION_COOKIE, result.token, sessionCookieOptions(secureCookies));
      return { status: "ok" };
    } catch (error) { return authError(reply, error); }
  });

  app.get("/api/auth/me", async (request, reply) => {
    const context = await requireSession(auth, request, reply);
    return context ? { user_id: context.userId, business_id: context.businessId, phone: context.phone } : undefined;
  });

  app.post("/api/auth/logout", async (request, reply) => {
    await auth.logout(request.cookies?.[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, sessionCookieOptions(secureCookies));
    return { status: "ok" };
  });
}
