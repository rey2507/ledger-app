import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import { registerAuthRoutes } from "./auth/routes.js";
import type { AuthService } from "./auth/service.js";
import { registerLedgerRoutes } from "./ledger/routes.js";
import type { LedgerStore } from "./ledger/store.js";
import { registerStagingRoutes } from "./staging/routes.js";
import type { StagingRelayOtpSender } from "./staging/relay.js";

export type HealthDependencies = {
  healthCheck: () => Promise<void>;
  now?: () => Date;
  store?: LedgerStore;
  auth?: AuthService;
  environment?: string;
  accessCode?: string;
  publicBaseUrl?: string;
  relay?: StagingRelayOtpSender;
  trustProxy?: boolean;
};

export function istTime(date: Date): string {
  const istMilliseconds = date.getTime() + (5.5 * 60 * 60 * 1000);
  return new Date(istMilliseconds).toISOString().replace("Z", "+05:30");
}

export function buildApp(dependencies: HealthDependencies): FastifyInstance {
  const app = Fastify({ logger: true, trustProxy: dependencies.trustProxy ?? false });
  const environment = dependencies.environment ?? process.env.NODE_ENV ?? "development";
  const accessCode = dependencies.accessCode ?? process.env.APP_ACCESS_CODE;

  app.register(cookie);
  app.register(async (instance) => {
    instance.addHook("onRequest", async (request, reply) => {
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("X-Frame-Options", "DENY");
      reply.header("Referrer-Policy", "no-referrer");
      reply.header("Content-Security-Policy", "default-src 'self'");
      if (environment !== "production" && environment !== "test") {
        if (!accessCode) return reply.code(503).send({ error: "Application access code is not configured" });
        if (request.headers["x-app-access-code"] !== accessCode) return reply.code(401).send({ error: "Application access code required" });
      }
    });

    instance.get("/api/health", async (_request, reply) => {
      try {
        await dependencies.healthCheck();
        return { status: "ok", db: "ok", time_ist: istTime((dependencies.now ?? (() => new Date()))()) };
      } catch {
        reply.code(503);
        return { status: "error", db: "error", time_ist: istTime((dependencies.now ?? (() => new Date()))()) };
      }
    });

    if (dependencies.auth) registerAuthRoutes(instance, dependencies.auth, dependencies.publicBaseUrl?.startsWith("https://") ?? false);
    if (dependencies.store && dependencies.auth) registerLedgerRoutes(instance, dependencies.store, dependencies.auth);
    if (dependencies.relay) registerStagingRoutes(instance, dependencies.relay);
  });

  return app;
}
