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

const MAX_QUESTION = 400;
const MAX_LANGUAGE = 16;
const PARTY_ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * One Ledger AI question, answered against this session's active business.
 *
 * The route resolves the workspace, opens the short-lived context, and hands the
 * question to the ledger service. That service reads the question with the one
 * parser, computes the figures from the ledger, and may ask the model to explain
 * them. Each provider call claims its own slot, so the daily counter matches the
 * calls actually made.
 *
 * No request body can name a business, a business date, a ledger id or a
 * context: those come from the session. A context from another session, user or
 * business is refused by its signature and its binding.
 *
 * `partyId` is the one choice a person may make: an option they saw in a
 * clarification list. It is checked against this business before use.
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
  const language =
    typeof record.language === "string" && record.language.length <= MAX_LANGUAGE
      ? record.language
      : null;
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
    language,
    today: day,
    selectedPartyId,
    context: previous,
  }, { claim });

  // Remember only a plan that could be followed up. A greeting, a write request
  // and an unreadable question are not remembered, so "and last month?" never
  // borrows them.
  if (answer.plan && rememberable(answer.plan)) {
    await writeAiContext(appendTurn(previous, binding, turnFromPlan(question, answer.plan)));
  }

  return NextResponse.json(answer, { headers: { "Cache-Control": "no-store" } });
}
