import { NextResponse } from "next/server";
import type { AssistantSummary } from "@/lib/assistant";
import { getWorkspace } from "@/lib/auth/context";
import { getDashboard } from "@/lib/queries/dashboard";
import { outstandingOf } from "@/lib/queries/parties";

export const dynamic = "force-dynamic";

/**
 * The assistant's snapshot is financial data. It requires a session and reads
 * only that session's active business.
 */
export async function GET() {
  const context = await getWorkspace();
  if (!context) {
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const data = await getDashboard(context.business.id, context.business.timezone);
  const topCustomer = data.topCustomers[0];
  const topSupplier = data.topSuppliers[0];

  const snapshot: AssistantSummary = {
    received: data.received,
    paid: data.paid,
    net: data.net,
    receivable: data.receivable,
    payable: data.payable,
    cashMinor: data.cashMinor,
    bankMinor: data.bankMinor,
    totalMinor: data.totalMinor,
    monthEntries: data.monthEntries,
    verifiedEntries: data.verifiedEntries,
    topCustomer: topCustomer
      ? { name: topCustomer.name, outstanding: outstandingOf(topCustomer) }
      : null,
    topSupplier: topSupplier
      ? { name: topSupplier.name, outstanding: outstandingOf(topSupplier) }
      : null,
  };

  return NextResponse.json(
    { snapshot },
    { headers: { "Cache-Control": "no-store" } },
  );
}
