import { NextResponse } from "next/server";
import { answerQuestion } from "@/lib/assistant/answers";
import { getWorkspace } from "@/lib/auth/context";
import { getDashboard } from "@/lib/queries/dashboard";
import { getLocale } from "@/lib/workspace";
import { outstandingOf } from "@/lib/queries/parties";
import { businessDate } from "@/lib/timezone";

export const dynamic = "force-dynamic";

const MAX_QUESTION = 300;

/**
 * A question is answered on the server, against this session's business only.
 * Party names are resolved there too, so a name from another tenant's books can
 * never be matched.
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

  const question =
    body && typeof body === "object" && typeof (body as { question?: unknown }).question === "string"
      ? (body as { question: string }).question.trim()
      : "";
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

  const locale = await getLocale();
  const data = await getDashboard(context.business.id, context.business.timezone);
  const topCustomer = data.topCustomers[0];
  const topSupplier = data.topSuppliers[0];

  const reply = await answerQuestion(question, {
    businessId: context.business.id,
    locale,
    today: businessDate(new Date(), context.business.timezone),
    timeZone: context.business.timezone,
    summary: {
      from: data.from,
      to: data.to,
      received: data.received,
      paid: data.paid,
      net: data.net,
      income: data.incomeBooked,
      expenses: data.expenseBooked,
      profit: data.profit,
      receivable: data.receivable,
      payable: data.payable,
      customerAdvances: data.customerAdvances,
      supplierAdvances: data.supplierAdvances,
      cashMinor: data.cashMinor,
      bankMinor: data.bankMinor,
      totalMinor: data.totalMinor,
      monthEntries: data.monthEntries,
      verifiedEntries: data.verifiedEntries,
      verifiedValue: data.verifiedValue,
      declaredClaims: data.declaredClaims,
      unverifiedEntries: data.unverifiedEntries,
      topCustomer: topCustomer
        ? { name: topCustomer.name, outstanding: outstandingOf(topCustomer) }
        : null,
      topSupplier: topSupplier
        ? { name: topSupplier.name, outstanding: outstandingOf(topSupplier) }
        : null,
    },
  });

  return NextResponse.json(
    { reply },
    { headers: { "Cache-Control": "no-store" } },
  );
}
