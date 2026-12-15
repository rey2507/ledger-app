import { NextResponse } from "next/server";
import { answerLedgerQuestion } from "@/lib/ledger-ai/answer";
import { appendTurn, rememberable, turnFromPlan } from "@/lib/ledger-ai/context";
import { readAiContext, writeAiContext } from "@/lib/ledger-ai/context-store";
import { reserveLedgerAiCall } from "@/lib/ai/budget";
import { getWorkspace } from "@/lib/auth/context";
import { one } from "@/lib/db";
import { getLocale } from "@/lib/workspace";
import { businessDate } from "@/lib/timezone";

export const dynamic = "force-dynamic";

const MAX_QUESTION = 300;
const PARTY_ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * The older assistant endpoint. It now delegates to the Ledger AI service, so
 * both routes read a question with the same parser and answer from the same
 * figures.
 *
 * The request and response shapes are unchanged for an existing caller:
 * `{question}` in, `{reply}` out, 300 characters. `meta` is added beside
 * `reply` and a caller may ignore it.
 *
 * The session scopes everything: the business, the context and any partyId are
 * checked here, never taken from the body.
 */
export async function POST(request: Request) {
  const context = await getWorkspace();
  if (!context) {
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const question = typeof record.question === "string" ? record.question.trim() : "";
  if (!question) {
    return NextResponse.json(
      { error: "question_required" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (question.length > MAX_QUESTION) {
    return NextResponse.json(
      { error: "question_too_long" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const requestedPartyId =
    typeof record.partyId === "string" && PARTY_ID.test(record.partyId) ? record.partyId : null;
  let selectedPartyId: string | null = null;
  if (requestedPartyId) {
    const row = await one<{ id: string }>(
      `SELECT id FROM parties
       WHERE id = ? AND business_id = ? AND is_archived = 0
       LIMIT 1`,
      [requestedPartyId, context.business.id],
    ).catch(() => null);
    selectedPartyId = row?.id ?? null;
  }

  const binding = {
    sessionId: context.sessionId,
    userId: context.user.id,
    businessId: context.business.id,
  };
  const locale = await getLocale();
  const day = businessDate(new Date(), context.business.timezone);
  const previous = await readAiContext(binding);
  const claim = async () => {
    const result = await reserveLedgerAiCall({
      businessId: context.business.id,
      day,
    }).catch(() => null);
    return !!result?.ok;
  };

  const answer = await answerLedgerQuestion({
    question,
    businessId: context.business.id,
    timeZone: context.business.timezone,
    locale,
    today: day,
    selectedPartyId,
    context: previous,
  }, { claim });

  if (answer.plan && rememberable(answer.plan)) {
    await writeAiContext(appendTurn(previous, binding, turnFromPlan(question, answer.plan)));
  }

  return NextResponse.json(
    { reply: answer.reply, meta: answer.meta },
    { headers: { "Cache-Control": "no-store" } },
  );
}
