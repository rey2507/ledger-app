import { NextResponse } from "next/server";
import { driverKind, ping, scalar } from "@/lib/db";
import { getAttachmentStore } from "@/lib/attachments/store";

/**
 * Liveness and readiness for a hosted deployment.
 *
 * Deliberately unauthenticated and deliberately boring: it answers whether the
 * process can reach its ledger and write to its evidence store — the two things
 * a deployment must have, whichever runtime it is on (SQLite on a volume, or D1
 * plus R2 on Workers). It exposes no tenant data, no file paths and no
 * configuration values.
 *
 * A 503 means "do not route traffic here": the load balancer or container
 * orchestrator should restart the instance rather than serve 500s.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VERSION = "0.1.0";

export async function GET(): Promise<Response> {
  const startedAt = Date.now();
  const body: Record<string, unknown> = {
    status: "ok",
    version: VERSION,
    uptimeSeconds: Math.round(process.uptime()),
  };

  try {
    // Opens (and, on an empty database, initialises) the same store the
    // application uses, so a healthy answer really does mean "can serve".
    await ping();
    body.driver = await driverKind();
    body.schemaVersion = Number(
      (await scalar<string>(`SELECT COALESCE((SELECT value FROM schema_meta WHERE key = 'version'), '0')`)) ??
        0,
    );
    body.database = "ok";
    // No tenant counts: readiness needs to know that the schema answers, not how
    // many businesses exist. A public endpoint that reports book volume is a
    // disclosure with no operational value.
    await scalar<number>("SELECT COUNT(*) FROM business");
    // Feature readiness, not tenant data: whether the acquisition tables this
    // build writes to actually exist. A deployment that skipped a migration is
    // otherwise only discoverable by signing in and uploading a document.
    const tableExists = async (name: string) =>
      Number(
        await scalar<number>(
          `SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`,
          [name],
        ),
      ) > 0;
    body.schema = {
      intakeRegistry: await tableExists("intake_documents"),
      intakeSignatures: await tableExists("intake_document_signatures"),
      intakeClaims: await tableExists("intake_document_uses"),
    };
  } catch (error) {
    // The message only, never the configuration or a path: enough to diagnose a
    // missing binding or a failed migration from the deployment log.
    console.error(
      `[khata] health: database unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
    body.status = "error";
    body.database = "unavailable";
    return NextResponse.json(body, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  try {
    const store = await getAttachmentStore();
    await store.probe();
    body.uploads = "ok";
    body.storage = store.kind;
  } catch {
    body.status = "error";
    body.uploads = "not-writable";
    return NextResponse.json(body, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  body.checkMs = Date.now() - startedAt;

  return NextResponse.json(body, {
    headers: { "Cache-Control": "no-store" },
  });
}
