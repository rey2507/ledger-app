import { PartyList } from "@/components/party-list";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";

export default async function SuppliersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const { business } = await requireWorkspace();
  const search = typeof params.q === "string" ? params.q : "";

  return (
    <PartyList businessId={business.id} kind="supplier" locale={locale} search={search} />
  );
}
