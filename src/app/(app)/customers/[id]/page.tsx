import { notFound, redirect } from "next/navigation";
import { PartyDetail } from "@/components/party-detail";
import { getParty, getPartyTotals } from "@/lib/queries/parties";
import { listOpenItems, unappliedForParty } from "@/lib/queries/outstanding";
import { listTransactionsForParty } from "@/lib/queries/transactions";
import { listUpiProfiles } from "@/lib/upi/service";
import { businessDate } from "@/lib/timezone";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";

export default async function CustomerDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const locale = await getLocale();
  const { business } = await requireWorkspace();
  const party = await getParty(business.id, id);
  if (!party) notFound();
  if (party.kind !== "customer") redirect(`/suppliers/${party.id}`);

  const today = businessDate(new Date(), business.timezone);
  // A payment request needs a saved UPI ID to be payable. Without one the
  // action is not offered at all, rather than leading to a dead end.
  const upiProfiles = await listUpiProfiles(business.id);

  return (
    <PartyDetail
      party={party}
      totals={await getPartyTotals(business.id, party.id)}
      transactions={await listTransactionsForParty(business.id, party.id)}
      openItems={(await listOpenItems(business.id, "customer", today)).filter(
        (item) => item.party_id === party.id,
      )}
      unappliedMinor={await unappliedForParty(business.id, party.id, "customer")}
      canRequestPayment={upiProfiles.length > 0}
      locale={locale}
    />
  );
}
