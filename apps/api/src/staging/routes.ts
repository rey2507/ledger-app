import type { FastifyInstance } from "fastify";
import type { StagingRelayOtpSender } from "./relay.js";

export function registerStagingRoutes(app: FastifyInstance, relay: StagingRelayOtpSender): void {
  app.get<{ Querystring: { phone?: string } }>("/api/staging/otp", async (request, reply) => {
    const code = relay.read(request.query.phone, request.headers.authorization);
    if (!code) return reply.code(404).send({ error: "Not found" });
    return { code };
  });
}
