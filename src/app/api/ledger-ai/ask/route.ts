import { NextResponse } from "next/server";
import { answerLedgerQuestion } from "@/lib/ledger-ai/answer";
import { reserveLedgerAiCall } from "@/lib/ai/budget";
import { getWorkspace } from "@/lib/auth/context";
import { getLocale } from "@/lib/workspace";
import { businessDate } from "@/lib/timezone";

export const dynamic = "force-dynamic";

const MAX_QUESTION = 400;
const MAX_LANGUAGE = 16;

/**
 * One Ledger AI question, answered against this session's active business.
 *
 * The route resolves the workspace, claims a provider slot, and hands the
 * question to the ledger service. That service computes the figures and may ask
 * the model to explain them. No request body can name a business, a business
 * date or a ledger id: those come from the session.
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

  const locale = await getLocale();
  const day = businessDate(new Date(), context.business.timezone);
  const allowed = await reserveLedgerAiCall({
    businessId: context.business.id,
    day,
  })
    .then((result) => result.ok)
    .catch(() => false);

  const answer = await answerLedgerQuestion({
    question,
    businessId: context.business.id,
    timeZone: context.business.timezone,
    locale,
    language,
    today: day,
    allowModel: allowed,
  });

  return NextResponse.json(answer, { headers: { "Cache-Control": "no-store" } });
}
