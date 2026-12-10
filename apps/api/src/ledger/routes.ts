import type { FastifyInstance } from "fastify";
import { requireSession } from "../auth/routes.js";
import type { AuthService } from "../auth/service.js";
import type { LedgerStore } from "./store.js";

function idempotencyKey(request: { headers: Record<string, unknown> }): string {
  const value = request.headers["idempotency-key"];
  if (typeof value !== "string" || value.trim() === "") throw new Error("Idempotency-Key header is required");
  return value.trim();
}

function errorResponse(reply: { code: (status: number) => unknown; send: (body: unknown) => unknown }, error: unknown) {
  const message = error instanceof Error ? error.message : "Invalid request";
  reply.code(message === "Contact not found" || message === "Entry not found" ? 404 : 400);
  return reply.send({ error: message });
}

export function registerLedgerRoutes(app: FastifyInstance, store: LedgerStore, auth: AuthService): void {
  app.post<{ Body: { name?: unknown; phone?: unknown; city?: unknown; city_status?: unknown } }>("/api/contacts", async (request, reply) => {
    const context = await requireSession(auth, request, reply); if (!context) return;
    try { return await store.forBusiness(context.businessId).createContact(request.body); } catch (error) { return errorResponse(reply, error); }
  });

  app.get("/api/contacts", async (request, reply) => { const context = await requireSession(auth, request, reply); return context ? store.forBusiness(context.businessId).listContacts() : undefined; });
  app.get("/api/summary", async (request, reply) => { const context = await requireSession(auth, request, reply); return context ? store.forBusiness(context.businessId).summary() : undefined; });

  app.post<{ Body: { sale_type?: unknown; contact_id?: unknown; amount_rupees?: unknown } }>("/api/sales", async (request, reply) => {
    const context = await requireSession(auth, request, reply); if (!context) return;
    try { return await store.forBusiness(context.businessId).recordSale({ ...request.body, idempotency_key: idempotencyKey(request) }); } catch (error) { return errorResponse(reply, error); }
  });

  app.post<{ Body: { contact_id?: unknown; amount_rupees?: unknown } }>("/api/collections", async (request, reply) => {
    const context = await requireSession(auth, request, reply); if (!context) return;
    try { return await store.forBusiness(context.businessId).recordCollection({ ...request.body, idempotency_key: idempotencyKey(request) }); } catch (error) { return errorResponse(reply, error); }
  });

  app.post<{ Params: { id: string } }>("/api/entries/:id/reverse", async (request, reply) => {
    const context = await requireSession(auth, request, reply); if (!context) return;
    try { return await store.forBusiness(context.businessId).reverseEntry(Number(request.params.id), idempotencyKey(request)); } catch (error) { return errorResponse(reply, error); }
  });

  app.get<{ Params: { id: string } }>("/api/contacts/:id/balance", async (request, reply) => {
    const context = await requireSession(auth, request, reply); if (!context) return;
    try { return await store.forBusiness(context.businessId).contactBalance(Number(request.params.id)); } catch (error) { return errorResponse(reply, error); }
  });
}
