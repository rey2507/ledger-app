import { NextResponse } from "next/server";
import { getDriver, scalar, type Statement } from "@/lib/db";

/**
 * One-time provisioning endpoint for a newly published database.
 *
 * Why it exists: a published runtime has no filesystem and no shell. The only
 * write path into D1 is the Worker itself, and a ledger of 146 postings would
 * blow the 50-queries-per-invocation budget if each row were written on its own.
 * This route accepts pre-built statements and applies them in atomic batches, so
 * the existing ledger can be copied across exactly — ids, timestamps, totals and
 * audit trail included — instead of being re-seeded from scratch.
 *
 * It is closed unless BOTH of these are true:
 *   KHATA_IMPORT_ENABLED=1
 *   KHATA_IMPORT_TOKEN matches the x-khata-import-token header (constant time)
 * A missing token returns 404, so an unconfigured deployment does not advertise
 * the endpoint. Rotate the secret after the import; the route then stays shut.
 *
 * The caller is an operator holding the token, and the statements are SQL they
 * already control. It is not a public API and must never be reachable without
 * the secret.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Operator responses are never cacheable, not even a 404. */
const NO_STORE = { "cache-control": "no-store" } as const;

const MAX_STATEMENTS = 500;
const TABLES = [
  "business",
  "users",
  "business_members",
  "ledger_accounts",
  "financial_accounts",
  "parties",
  "party_roles",
  "party_accounts",
  "categories",
  "transactions",
  "journal_lines",
  "attachments",
  "verification_events",
  "party_aliases",
  "verification_evidence",
  "payment_allocations",
  "audit_events",
  "counters",
  "sessions",
] as const;

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

function denied(): Response {
  return new NextResponse("Not found", { status: 404, headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
  const token = process.env.KHATA_IMPORT_TOKEN?.trim();
  if (!token || process.env.KHATA_IMPORT_ENABLED !== "1") return denied();
  if (!safeEqual(request.headers.get("x-khata-import-token") ?? "", token)) return denied();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: NO_STORE });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "invalid_body" }, { status: 400, headers: NO_STORE });
  }

  const driver = await getDriver();
  const payload = body as { action?: string; statements?: unknown };

  // Aggregate-only readback, so the operator script can prove the copy matches.
  if (payload.action === "counts") {
    const counts: Record<string, number> = {};
    for (const table of TABLES) {
      counts[table] = Number(await scalar(`SELECT COUNT(*) AS n FROM ${table}`));
    }
    return NextResponse.json({
      driver: driver.kind,
      counts,
      transactions: await scalar(`SELECT COUNT(*) AS n FROM transactions`),
      journalLines: await scalar(`SELECT COUNT(*) AS n FROM journal_lines`),
      debit: await scalar(`SELECT COALESCE(SUM(debit_minor), 0) AS n FROM journal_lines`),
      credit: await scalar(`SELECT COALESCE(SUM(credit_minor), 0) AS n FROM journal_lines`),
      businesses: await scalar(`SELECT COUNT(*) AS n FROM business`),
      reversals: await scalar(
        `SELECT COUNT(*) AS n FROM transactions WHERE reversed_by_id IS NOT NULL`,
      ),
    }, { headers: NO_STORE });
  }

  if (!Array.isArray(payload.statements) || payload.statements.length === 0) {
    return NextResponse.json({ error: "no_statements" }, { status: 400, headers: NO_STORE });
  }
  if (payload.statements.length > MAX_STATEMENTS) {
    return NextResponse.json(
      { error: "too_many_statements", max: MAX_STATEMENTS },
      { status: 413, headers: NO_STORE },
    );
  }

  const statements: Statement[] = [];
  for (const entry of payload.statements) {
    const candidate = entry as { sql?: unknown; params?: unknown };
    if (typeof candidate.sql !== "string" || !Array.isArray(candidate.params)) {
      return NextResponse.json({ error: "invalid_statement" }, { status: 400, headers: NO_STORE });
    }
    statements.push({
      sql: candidate.sql,
      params: candidate.params as Statement["params"],
    });
  }

  // One batch = one atomic SQLite transaction and one query against the
  // invocation budget.
  try {
    await driver.batch(statements);
  } catch (error) {
    // The caller holds the operator token and is the only one who can see this;
    // the message is what makes a failed import diagnosable from outside.
    return NextResponse.json(
      {
        error: "batch_failed",
        // Bounded: a driver message is useful to the operator holding the token,
        // but an unbounded blob is not, and a response is not a log sink.
        message: (error instanceof Error ? error.message : String(error)).slice(0, 300),
      },
      { status: 400, headers: NO_STORE },
    );
  }
  return NextResponse.json({ ok: true, applied: statements.length }, { headers: NO_STORE });
}
