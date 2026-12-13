import { PageHeader } from "@/components/ui";
import { IntakeFlow } from "@/components/intake/intake-flow";
import { IntakeHelp } from "@/components/intake/intake-help";
import { requireWorkspace } from "@/lib/auth/context";
import { can } from "@/lib/auth/permissions";
import { getTranslator } from "@/lib/i18n";
import { prepareIntake } from "@/lib/intake/prepare";
import { getUserLanguages } from "@/lib/languages/service";
import { getFormOptions } from "@/lib/queries/form-options";
import { recentEntries } from "@/lib/queries/recent";
import { businessDate } from "@/lib/timezone";
import { getLocale } from "@/lib/workspace";

export const dynamic = "force-dynamic";

/**
 * The front door.
 *
 * What the person already has — an invoice, a conversation export, a spoken
 * sentence, a bank message — is read into prepared drafts. The ledger supplies
 * people, accounts and categories; the screen asks only about what is left.
 * Manual entry is a link, not the first thing offered.
 */
export default async function IntakePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business, role, user } = await requireWorkspace();

  // The assistant hands over a sentence here; the length cap keeps a handoff
  // from becoming a way to push an arbitrarily large body through the URL.
  const initialText = typeof params.text === "string" ? params.text.slice(0, 2000) : "";
  // A review item on /sources opens Add with its own id. The item's structured
  // fields are then read on the server, not flattened into the text above.
  const initialItemId = typeof params.item === "string" ? params.item.slice(0, 64) : "";

  // "Speak instead" and "Scan a document" on the overview open this screen on
  // the source the person picked. Only known sources are accepted.
  const requestedSource = typeof params.source === "string" ? params.source : "";
  const initialTab = (["document", "whatsapp", "voice", "text", "recent"] as const).find(
    (source) => source === requestedSource,
  );
  const canWrite = can(role, "transaction:write");

  const [options, drafts, recent, preferences] = await Promise.all([
    getFormOptions(business.id),
    canWrite && initialText.trim()
      ? prepareIntake(business.id, {
          text: initialText,
          today: businessDate(new Date(), business.timezone),
          timeZone: business.timezone,
          businessName: business.name,
          itemId: initialItemId || undefined,
        })
      : Promise.resolve([]),
    canWrite ? recentEntries(business.id, 5) : Promise.resolve([]),
    getUserLanguages(user.id),
  ]);

  // Speech and OCR use the languages the person chose. Interface strings for
  // these screens exist in English and Hindi; other locales fall back, which is
  // reported in the capability matrix rather than claimed as translated.
  const languages = preferences?.languages ?? [locale];

  return (
    <div className="mx-auto max-w-[960px] space-y-5">
      <PageHeader title={t("intake.title")} subtitle={t("intake.subtitle")} />

      {canWrite ? (
        <IntakeFlow
          locale={locale}
          initialText={initialText}
          initialItemId={initialItemId || undefined}
          initialDrafts={drafts}
          accounts={options.accounts}
          customers={options.customers}
          suppliers={options.suppliers}
          categories={options.categories}
          recent={recent}
          languages={languages}
          initialTab={initialTab}
        />
      ) : (
        <p className="panel px-5 py-4 text-[12.5px] leading-relaxed text-ink-soft">{t("intake.readOnly")}</p>
      )}

      <IntakeHelp locale={locale} />
    </div>
  );
}
