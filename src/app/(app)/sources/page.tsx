import Link from "next/link";
import { cn } from "@/lib/format";
import { Badge, Notice } from "@/components/ui";
import { Icon, type IconName } from "@/components/icons";
import { ChatIngest } from "@/components/sources/chat-ingest";
import { ContactPicker } from "@/components/sources/contact-picker";
import { DeviceGate, DeviceRequirement } from "@/components/sources/device-support";
import { FolderSync } from "@/components/sources/folder-sync";
import { ReasonList } from "@/components/sources/reasons";
import { UpiAcquire } from "@/components/sources/upi-acquire";
import {
  connectSourceAction,
  deletePayeeAction,
  disconnectSourceAction,
  dismissItemAction,
  forgetItemAction,
  savePayeeAction,
} from "@/lib/actions/acquisition";
import {
  listPaymentProfiles,
  listReviewItems,
  listSourceStates,
  pipelineActivity,
  reviewCounts,
  type PaymentProfileRow,
  type ReviewItem,
  type SourceStateRow,
} from "@/lib/acquisition/store";
import { folderSummary } from "@/lib/acquisition/folder-store";
import { suggestForItem, type ItemSuggestions } from "@/lib/acquisition/suggest";
import { describeRun, syncHealth } from "@/lib/acquisition/sync";
import {
  listSyncStates,
  recentRuns,
  type SyncRunRow,
  type SyncStateRow,
} from "@/lib/acquisition/sync-store";
import { implementedSources, providerSources } from "@/lib/acquisition/registry";
import type { AcquisitionSourceType, SourceDescriptor } from "@/lib/acquisition/types";
import { requireWorkspace } from "@/lib/auth/context";
import { can } from "@/lib/auth/permissions";
import { formatDate, getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { partyOptions } from "@/lib/queries/form-options";
import { getUserLanguages } from "@/lib/languages/service";
import { getLocale } from "@/lib/workspace";

export const dynamic = "force-dynamic";

/** Sources whose permission is granted deliberately, once, on this screen. */
const CONNECTABLE = new Set<AcquisitionSourceType>([
  "upi_qr",
  "contacts",
  "whatsapp",
  "folder",
]);

/** Where a source is set up. One Connect button per source, in its own section. */
const SECTION: Partial<Record<AcquisitionSourceType, string>> = {
  upi_qr: "#upi",
  upi_link: "#upi",
  contacts: "#contacts",
  whatsapp: "#whatsapp",
  folder: "#folder",
};

const FLASH: Record<string, DictKey> = {
  connected: "sources.flash.connected",
  disconnected: "sources.flash.disconnected",
  saved: "sources.flash.saved",
  conflict: "sources.flash.conflict",
  deleted: "sources.flash.deleted",
  added: "sources.flash.added",
  dismissed: "sources.flash.dismissed",
};

const ERRORS: Record<string, DictKey> = {
  forbidden: "sources.error.forbidden",
  invalidVpa: "sources.error.invalidVpa",
  payeeRequired: "sources.error.payeeRequired",
  duplicatePayee: "sources.error.duplicatePayee",
  nameRequired: "sources.error.nameRequired",
  unknown_source: "sources.error.unknown_source",
  not_available: "sources.error.not_available",
};

function firstParam(value: string | string[] | undefined): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0) return value[0] ?? null;
  return null;
}

function permissionLabel(state: SourceStateRow | null, t: ReturnType<typeof getTranslator>): string {
  if (!state) return t("sources.permission.not_requested");
  return t(`sources.permission.${state.permission}` as DictKey);
}

function timestamp(value: string | null, locale: Locale, t: ReturnType<typeof getTranslator>): string {
  return value ? formatDate(value, locale, "short") : t("sources.status.never");
}

/**
 * A shelf: a heading, one clause of explanation, and a hairline that carries the
 * eye to the rows.
 *
 * Eight equal cards said every source mattered equally and said it eight times.
 * Sources differ in exactly two ways a reader cares about — whether they are
 * already working, and whether they can work at all — so the page groups by
 * those and lets the hairline do the separating.
 */
function Shelf({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children?: React.ReactNode;
}) {
  return (
    <section>
      <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
        <h2 className="text-[13.5px] font-semibold tracking-[-0.003em] text-ink">{title}</h2>
        <p className="order-last basis-full text-[12px] leading-relaxed text-ink-faint sm:order-none sm:max-w-[46ch] sm:basis-auto">
          {hint}
        </p>
        <span aria-hidden="true" className="hidden h-px flex-1 self-center bg-line sm:block" />
      </div>
      {children}
    </section>
  );
}

const STAMP_STYLE = {
  on: "border-positive/30 bg-positive-soft text-positive",
  ready: "border-line bg-sunken text-ink-soft",
  needs: "border-accent/25 bg-accent-soft text-accent-ink",
} as const;

/**
 * State as a stamp, not a badge: a squarer corner than any other shape on the
 * page, always on the same edge, so "what this is right now" is read before the
 * name is.
 */
function Stamp({ tone, children }: { tone: keyof typeof STAMP_STYLE; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-[3px] border px-2 py-[3px] text-[10.5px] font-semibold leading-[1.6] tracking-[0.02em]",
        STAMP_STYLE[tone],
      )}
    >
      {tone === "on" && <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

const PLATE_STYLE = {
  live: "bg-brand-soft text-brand-solid",
  idle: "bg-sunken text-brand",
  muted: "border border-line text-ink-faint",
} as const;

const SOURCE_ICON: Record<AcquisitionSourceType, IconName> = {
  upi_qr: "qr",
  upi_link: "transfer",
  document: "file",
  folder: "folder",
  contacts: "customers",
  whatsapp: "whatsapp",
  bank_statement: "bank",
  sms: "phone",
  email: "mail",
  account_aggregator: "bank",
  payment_provider: "accounts",
  whatsapp_business: "whatsapp",
};

/**
 * One source: what it reads, whether it is connected, how it last behaved, and
 * the one thing the person can do about it.
 *
 * The row states the name and what the source reads; everything the ledger knows
 * about it waits behind one disclosure, because a person scanning this page is
 * deciding whether a source exists, not reading its spec sheet. A row never
 * offers Connect for a source this build cannot read.
 */
function SourceRow({
  source,
  state,
  sync,
  run,
  reviewCount,
  pendingFolder,
  baseline,
  locale,
}: {
  source: SourceDescriptor;
  state: SourceStateRow | null;
  sync?: SyncStateRow | null;
  run?: SyncRunRow | null;
  reviewCount: number;
  /** Files indexed but not yet read, for the folder source. */
  pendingFolder?: number;
  /** What the pre-existing pipeline already discovered, if this source has one. */
  baseline?: { count: number; lastAt: string | null };
  locale: Locale;
}) {
  const t = getTranslator(locale);
  const connected = state?.status === "connected" && state.permission === "granted";
  const discovered = Math.max(state?.items_discovered ?? 0, baseline?.count ?? 0);
  const lastSuccess = state?.last_success_at ?? baseline?.lastAt ?? run?.finished_at ?? null;
  const health = syncHealth(
    {
      status: state?.status ?? null,
      permission: state?.permission ?? null,
      lastAttemptAt: state?.last_attempt_at ?? null,
      lastSuccessAt: lastSuccess,
      retryCount: sync?.retry_count ?? 0,
      nextRetryAt: sync?.next_retry_at ?? null,
      lastErrorClass: sync?.last_error_class ?? null,
    },
    new Date(),
  );
  const failedCount = sync?.items_failed ?? 0;

  /*
   * The stamp answers one question: is the connected source working? A source
   * that is not connected has no health to report, so it carries no stamp. Its
   * device requirement, when it has one, is stated in words by
   * DeviceRequirement and checked in the browser — never read from the registry.
   */
  const stampTone: keyof typeof STAMP_STYLE =
    health === "healthy" ? "on" : health === "failed" || health === "retrying" ? "needs" : "ready";

  const stampLabel = connected ? t(`sources.health.${health}` as DictKey) : null;

  /*
   * One action row, built once: the border belongs to the row, so a source that
   * cannot be set up on this device leaves no empty rule behind. Set up is shown
   * only when the browser can use the source (DeviceGate). A connected source
   * keeps Open and Disconnect on every device, because disconnecting must always
   * be possible.
   */
  const actionRow = connected ? (
    <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-line pt-3">
      {source.href && (
        <Link href={source.href} className="btn-secondary h-9 px-3 text-[12.5px]">
          {t("sources.open")}
        </Link>
      )}
      <form action={disconnectSourceAction}>
        <input type="hidden" name="source" value={source.type} />
        <button type="submit" className="btn-ghost h-9 px-2.5 text-[12.5px] text-ink-soft">
          {t("sources.disconnect")}
        </button>
      </form>
    </div>
  ) : CONNECTABLE.has(source.type) ? (
    <DeviceGate type={source.type}>
      <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <Link href={SECTION[source.type] ?? "#upi"} className="btn-secondary h-9 px-3 text-[12.5px]">
          {t("sources.setup")}
        </Link>
      </div>
    </DeviceGate>
  ) : source.href ? (
    <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-line pt-3">
      <Link href={source.href} className="btn-secondary h-9 px-3 text-[12.5px]">
        {t("sources.open")}
      </Link>
    </div>
  ) : null;

  return (
    <li>
      <details className="group">
        <summary className="grid cursor-pointer list-none grid-cols-[42px_minmax(0,1fr)_18px] items-center gap-x-3.5 gap-y-2 px-1 py-4 [&::-webkit-details-marker]:hidden sm:grid-cols-[46px_minmax(0,1fr)_auto_auto] sm:gap-x-4 sm:py-[17px]">
          <span
            aria-hidden="true"
            className={cn(
              "grid size-[42px] place-items-center rounded-[11px] sm:size-[46px] sm:rounded-[12px]",
              PLATE_STYLE[connected ? "live" : source.implemented ? "idle" : "muted"],
            )}
          >
            <Icon name={SOURCE_ICON[source.type] ?? "sources"} className="size-[21px]" />
          </span>
          <span className="min-w-0">
            <span
              className={cn(
                "block text-[15.5px] font-medium leading-[1.3] tracking-[-0.006em]",
                source.implemented ? "text-ink" : "text-[14.5px] text-ink-soft",
              )}
            >
              {t(`sources.type.${source.type}` as DictKey)}
            </span>
            <span
              className={cn(
                "mt-1 block max-w-[58ch] text-[12.5px] leading-[1.5]",
                source.implemented ? "text-ink-soft" : "text-ink-faint",
              )}
            >
              {source.reads}
            </span>
            {/* What this device needs, when it lacks it. This answers "can I set
                this up here?"; a connected source keeps its health stamp and its
                actions instead, on every device. */}
            {!connected && (
              <DeviceRequirement type={source.type} locale={locale} className="mt-1.5 max-w-[58ch]" />
            )}
          </span>
          {stampLabel && (
            <span className="col-start-2 row-start-2 justify-self-start sm:col-start-3 sm:row-start-1">
              <Stamp tone={stampTone}>{stampLabel}</Stamp>
            </span>
          )}
          <span className="col-start-3 row-start-1 inline-flex items-center gap-1.5 justify-self-end text-[11.5px] text-ink-faint sm:col-start-4">
            <span className="hidden sm:inline">{t("sources.details")}</span>
            <Icon
              name="chevronRight"
              className="size-3.5 transition-transform group-open:rotate-90"
            />
          </span>
        </summary>

        {source.implemented ? (
          <div className="mb-4 rounded-field border border-line bg-paper/60 p-4 sm:ms-[62px]">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5 sm:gap-x-6 lg:grid-cols-4">
              <div>
                <dt className="text-[11px] text-ink-faint">{t("sources.status.permission")}</dt>
                <dd className="mt-0.5 text-[12.5px] text-ink">{permissionLabel(state, t)}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-faint">
                  {t("sources.status.lastSuccess")}
                </dt>
                <dd className="mt-0.5 text-[12.5px] text-ink">{timestamp(lastSuccess, locale, t)}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-faint">
                  {t("sources.status.items", { n: discovered })}
                </dt>
                <dd className="mt-0.5 text-[12.5px] text-ink">
                  {t("sources.status.review", { n: reviewCount })}
                  {failedCount > 0 && ` · ${t("sources.status.failed", { n: failedCount })}`}
                  {source.type === "folder" && (pendingFolder ?? 0) > 0 &&
                    ` · ${t("folder.queued")} ${pendingFolder}`}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-faint">{t("sources.automation")}</dt>
                <dd className="mt-0.5 text-[12.5px] text-ink">
                  {source.automation === "automatic"
                    ? t("sources.automatic")
                    : source.automation === "on_request"
                      ? t("sources.onRequest")
                      : t("sources.manual")}
                </dd>
              </div>
              {state?.last_attempt_at && (
                <div>
                  <dt className="text-[11px] text-ink-faint">{t("sources.status.lastAttempt")}</dt>
                  <dd className="mt-0.5 text-[12.5px] text-ink">
                    {timestamp(state.last_attempt_at, locale, t)}
                  </dd>
                </div>
              )}
            </dl>

            {run && (
              <p className="mt-3 text-[11.5px] leading-relaxed text-ink-soft">
                {t("sources.status.lastRun")}:{" "}
                {describeRun({
                  found: run.found,
                  added: run.added,
                  changed: run.changed,
                  duplicates: run.duplicates,
                  failed: run.failed,
                })}
              </p>
            )}

            {state?.last_error && (
              <p className="mt-2 text-[11.5px] leading-relaxed text-negative">
                {t("sources.status.error")}: {state.last_error}
                {sync?.next_retry_at &&
                  ` · ${t("sources.health.retrying")} ${timestamp(sync.next_retry_at, locale, t)}`}
              </p>
            )}

            {actionRow}

            <p className="mt-2.5 text-[11px] leading-relaxed text-ink-faint">
              {source.permissions.length > 0
                ? t("sources.permissions", { list: source.permissions.join(", ") })
                : t("sources.permissions.none")}
            </p>
            {source.limit && (
              <p className="mt-1 text-[11px] leading-relaxed text-ink-faint">{source.limit}</p>
            )}
          </div>
        ) : (
          source.limit && (
            <p className="mb-4 rounded-field border border-line bg-paper/40 p-4 text-[11px] leading-relaxed text-ink-faint sm:ms-[62px]">
              {source.limit}
            </p>
          )
        )}
      </details>
    </li>
  );
}

function ReviewCard({
  item,
  locale,
  suggestions,
}: {
  item: ReviewItem;
  locale: Locale;
  suggestions: ItemSuggestions;
}) {
  const t = getTranslator(locale);
  const amount =
    typeof item.fields.amountMinor?.value === "number" ? item.fields.amountMinor.value : null;
  const payeeValue = item.fields.payeeName?.value ?? item.fields.contactName?.value ?? null;
  const payee = typeof payeeValue === "string" ? payeeValue : null;
  const text = item.evidence_text ?? "";

  return (
    <li className="px-3.5 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-[10.5px] text-ink-faint">
            <span className="rounded-full border border-line bg-paper px-2 py-[1px]">
              {t(`sources.type.${item.source_type}` as DictKey)}
            </span>
            <span>{formatDate(item.retrieved_at, locale, "short")}</span>
            {item.party_name ? (
              <span className="text-ink-soft">
                {t("sources.review.matched")} {item.party_name}
              </span>
            ) : (
              <span>{t("sources.review.unmatched")}</span>
            )}
          </p>
          <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-ink">
            {payee ? `${payee} · ` : ""}
            {text}
          </p>
          <ReasonList reasons={item.reasons} locale={locale} className="mt-1.5" />
          <SuggestionLines item={item} suggestions={suggestions} locale={locale} />
        </div>
        {amount !== null && (
          <span className="text-[12.5px] font-medium tabular-nums text-ink">
            {formatMoney(amount, locale)}
          </span>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Link
          /* The item id travels with the sentence, so Add can use the item's
             own structure instead of only re-reading this string. */
          href={`/intake?${new URLSearchParams({ item: item.id, text: `${payee ?? ""} ${text}`.trim() }).toString()}`}
          className="btn-secondary h-8 px-2.5 text-[11.5px]"
        >
          <Icon name="edit" className="size-3.5" />
          {t("sources.review.prepare")}
        </Link>
        <form action={dismissItemAction}>
          <input type="hidden" name="itemId" value={item.id} />
          <button type="submit" className="btn-ghost h-8 px-2 text-[11.5px] text-ink-soft">
            {t("sources.review.dismiss")}
          </button>
        </form>
        <form action={forgetItemAction}>
          <input type="hidden" name="itemId" value={item.id} />
          <button type="submit" className="btn-ghost h-8 px-2 text-[11.5px] text-negative">
            {t("sources.review.forget")}
          </button>
        </form>
      </div>
    </li>
  );
}

/**
 * What the records already know, shown before asking.
 *
 * A person match may be acted on for a UPI reading (it saves the payee with the
 * person), but nothing is applied automatically: the suggestion is visible, the
 * click is the person's, and the amount is never inserted into a draft here.
 */
function SuggestionLines({
  item,
  suggestions,
  locale,
}: {
  item: ReviewItem;
  suggestions: ItemSuggestions;
  locale: Locale;
}) {
  const t = getTranslator(locale);
  const payee = typeof item.fields.payeeName?.value === "string" ? item.fields.payeeName.value : null;
  const vpa = typeof item.fields.vpa?.value === "string" ? item.fields.vpa.value : null;
  const top = suggestions.parties[0] ?? null;
  const canSavePayee =
    top !== null &&
    payee !== null &&
    vpa !== null &&
    item.match_party_id === null &&
    (item.source_type === "upi_qr" || item.source_type === "upi_link");

  if (
    suggestions.parties.length === 0 &&
    !suggestions.amount &&
    suggestions.references.length === 0 &&
    suggestions.documents.length === 0
  ) {
    return null;
  }

  return (
    <div className="mt-2 rounded-field border border-line bg-paper/60 px-2.5 py-2 text-[11px] leading-relaxed text-ink-soft">
      <p className="text-[10px] font-medium uppercase tracking-[0.06em] text-ink-faint">
        {t("sources.suggest.title")}
      </p>
      <ul className="mt-1 space-y-0.5">
        {top && (
          <li>
            {top.name} · {top.kind} · {top.detail}
            {canSavePayee && top && (
              <form action={savePayeeAction} className="mt-1 inline-block">
                <input type="hidden" name="vpa" value={vpa ?? ""} />
                <input type="hidden" name="payeeName" value={payee ?? ""} />
                <input type="hidden" name="partyId" value={top.id} />
                <input type="hidden" name="itemId" value={item.id} />
                <button
                  type="submit"
                  className="rounded-full border border-line bg-paper px-2 py-0.5 text-[10.5px] text-accent-ink"
                >
                  {t("sources.suggest.save", { name: top.name })}
                </button>
              </form>
            )}
          </li>
        )}
        {suggestions.amount && (
          <li>
            {t("sources.suggest.amount", {
              amount: formatMoney(suggestions.amount.amountMinor, locale),
              n: suggestions.amount.count,
            })}
          </li>
        )}
        {suggestions.references[0] && (
          <li>{t("sources.suggest.reference", { reference: suggestions.references[0] })}</li>
        )}
        {suggestions.documents[0] && (
          <li>
            {t("sources.suggest.document", {
              reference: suggestions.documents[0].invoiceNo ?? suggestions.documents[0].filename,
            })}
          </li>
        )}
      </ul>
    </div>
  );
}

function PayeeList({ profiles, locale }: { profiles: PaymentProfileRow[]; locale: Locale }) {
  const t = getTranslator(locale);
  if (profiles.length === 0) {
    return <p className="text-[11.5px] text-ink-faint">{t("sources.upi.savedEmpty")}</p>;
  }
  return (
    <ul className="divide-y divide-line rounded-field border border-line">
      {profiles.map((profile) => (
        <li key={profile.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink">
              {profile.payee_name}
              {profile.status === "conflict" && (
                <Badge tone="negative">{t("sources.upi.conflict")}</Badge>
              )}
            </p>
            <p className="font-mono text-[11px] text-ink-faint">{profile.vpa}</p>
            <p className="text-[11px] text-ink-soft">
              {profile.party_name ? `${profile.party_name} · ` : ""}
              {profile.times_used === 1
                ? t("sources.upi.usedOnce")
                : t("sources.upi.timesUsed", { n: profile.times_used })}
            </p>
          </div>
          <form action={deletePayeeAction}>
            <input type="hidden" name="profileId" value={profile.id} />
            <button type="submit" className="btn-ghost h-8 px-2 text-[11.5px] text-ink-soft">
              {t("sources.upi.delete")}
            </button>
          </form>
        </li>
      ))}
    </ul>
  );
}

function ConnectPanel({
  source,
  title,
  hint,
  locale,
}: {
  source: AcquisitionSourceType;
  title: string;
  hint: string;
  locale: Locale;
}) {
  const t = getTranslator(locale);
  return (
    <div className="rounded-field border border-dashed border-line-strong bg-paper/50 px-3.5 py-3">
      <p className="text-[12px] font-medium text-ink">{title}</p>
      <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-soft">{hint}</p>
      <form action={connectSourceAction} className="mt-2.5">
        <input type="hidden" name="source" value={source} />
        <button type="submit" className="btn-primary h-9 text-[12px]">
          <Icon name="check" className="size-3.5" />
          {t("sources.connect")}
        </button>
      </form>
    </div>
  );
}

export default async function SourcesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business, role, user } = await requireWorkspace();
  const canWrite = can(role, "transaction:write");
  const preferences = await getUserLanguages(user.id);
  const languages = preferences?.languages ?? [locale];

  const [states, review, counts, profiles, parties, activity, syncStates, runs, folders] =
    await Promise.all([
      listSourceStates(business.id),
      listReviewItems(business.id, 12),
      reviewCounts(business.id),
      listPaymentProfiles(business.id, 12),
      partyOptions(business.id),
      pipelineActivity(business.id),
      listSyncStates(business.id),
      recentRuns(business.id, 40),
      folderSummary(business.id),
    ]);

  const syncOf = (type: AcquisitionSourceType) =>
    syncStates.find((row) => row.source_type === type) ?? null;
  const runOf = (type: AcquisitionSourceType) =>
    runs.find((row) => row.source_type === type) ?? null;

  // What the records already say about each item, looked up before the card asks
  // for anything. Nothing is applied here; the card shows the suggestion.
  const suggestions = await Promise.all(
    review.map((item) => {
      const direction =
        item.fields.direction?.value === "in" || item.fields.direction?.value === "out"
          ? (item.fields.direction.value as "in" | "out")
          : null;
      return suggestForItem(business.id, {
        name:
          typeof item.fields.payeeName?.value === "string"
            ? item.fields.payeeName.value
            : typeof item.fields.contactName?.value === "string"
              ? item.fields.contactName.value
              : null,
        phone: typeof item.fields.phone?.value === "string" ? item.fields.phone.value : null,
        vpa: typeof item.fields.vpa?.value === "string" ? item.fields.vpa.value : null,
        reference:
          typeof item.fields.reference?.value === "string" ? item.fields.reference.value : null,
        amountMinor:
          typeof item.fields.amountMinor?.value === "number"
            ? item.fields.amountMinor.value
            : null,
        matchedPartyId: item.match_party_id,
        direction,
      });
    }),
  );

  // Documents, statements and SMS keep their evidence in the pipelines that
  // already existed, so their counts come from there rather than from the
  // acquisition registry (which would otherwise show zero for all three).
  const baselineOf = (type: AcquisitionSourceType) => {
    if (type === "document") return activity.documents;
    if (type === "bank_statement") return activity.statements;
    if (type === "sms") return activity.sms;
    return undefined;
  };

  const stateOf = (type: AcquisitionSourceType) =>
    states.find((state) => state.source_type === type) ?? null;
  const connected = (type: AcquisitionSourceType) => {
    const state = stateOf(type);
    return state?.status === "connected" && state.permission === "granted";
  };

  const implemented = implementedSources();
  const providers = providerSources();
  const connectedSources = implemented.filter((source) => connected(source.type));
  const availableSources = implemented.filter((source) => !connected(source.type));
  const waitingForReview = Object.values(counts).reduce((sum, n) => sum + n, 0);

  const flashKey = ["connected", "disconnected", "saved", "conflict", "deleted", "added", "dismissed"]
    .map((key) => ({ key, value: firstParam(params[key]) }))
    .find((entry) => entry.value);
  const errorCode = firstParam(params.error);

  const upiReady = connected("upi_qr");
  const folderReady = connected("folder");
  const contactsReady = connected("contacts");
  const chatReady = connected("whatsapp");

  return (
    <div className="space-y-5">
      {/*
        The masthead is the one place the page raises its voice: a serif title at
        reading size, one sentence about what this screen is, then the three
        numbers a person opens it to check. No eyebrow repeating the nav label.
      */}
      <header>
        <h1 className="font-display text-[34px] leading-[1.02] tracking-[-0.012em] text-ink sm:text-[42px]">
          {t("sources.title")}
        </h1>
        <p className="mt-2.5 max-w-[58ch] text-[14px] leading-[1.55] text-ink-soft">
          {t("sources.subtitle")}
        </p>
        <div className="mt-5 flex flex-wrap items-baseline gap-x-6 gap-y-1.5 border-t border-line pt-3.5 text-[12.5px] text-ink-faint">
          <span>
            <span className="money me-1.5 font-semibold text-ink">{connectedSources.length}</span>
            {t("sources.tally.connected")}
          </span>
          <span>
            <span className="money me-1.5 font-semibold text-ink">{waitingForReview}</span>
            {t("sources.tally.review")}
          </span>
          <span>
            <span className="money me-1.5 font-semibold text-ink">{providers.length}</span>
            {t("sources.tally.provider")}
          </span>
        </div>
        <p className="mt-3 text-[11.5px] text-ink-faint">{t("sources.how")}</p>
      </header>

      {flashKey && (
        <Notice tone="positive" title={t(FLASH[flashKey.key] ?? "sources.flash.connected")} />
      )}
      {errorCode && (
        <Notice tone="negative" title={t(ERRORS[errorCode] ?? "sources.error.forbidden")} />
      )}

      {review.length > 0 && (
        <section className="panel overflow-hidden">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3.5 sm:px-5">
            <div>
              <h2 className="text-[15.5px] font-medium tracking-[-0.006em] text-ink">{t("sources.review.title")}</h2>
              <p className="mt-0.5 text-[11.5px] text-ink-soft">{t("sources.review.hint")}</p>
            </div>
            <Badge tone="info">
              <span aria-hidden="true">{review.length}</span>
              <span className="sr-only">{t("sources.review.count", { n: review.length })}</span>
            </Badge>
          </div>
          <ul className="divide-y divide-line">
            {review.map((item, index) => (
              <ReviewCard
                key={item.id}
                item={item}
                locale={locale}
                suggestions={suggestions[index]}
              />
            ))}
          </ul>
        </section>
      )}

      <Notice tone="neutral" title={t("sources.notice.security")} icon="lock" />

      {/*
        The catalogue: three shelves separated by hairlines instead of eight
        equal cards. Each shelf answers one question — what already works, what
        this device can do, what needs a provider — and each row states only the
        name and what it reads. Detail is earned by opening the row.
      */}
      <div className="space-y-8">
        <Shelf
          title={t("sources.connected.title")}
          hint={
            connectedSources.length === 0
              ? t("sources.connected.none")
              : t("sources.connected.hint")
          }
        >
          {connectedSources.length > 0 && (
            <ul className="mt-3 divide-y divide-line border-y border-line">
              {connectedSources.map((source) => (
                <SourceRow
                  key={source.type}
                  source={source}
                  state={stateOf(source.type)}
                  sync={syncOf(source.type)}
                  run={runOf(source.type)}
                  reviewCount={counts[source.type] ?? 0}
                  pendingFolder={folders.pending}
                  baseline={baselineOf(source.type)}
                  locale={locale}
                />
              ))}
            </ul>
          )}
        </Shelf>

        <Shelf title={t("sources.setup.title")} hint={t("sources.setup.hint")}>
          <ul className="mt-3 divide-y divide-line border-y border-line">
            {availableSources.map((source) => (
              <SourceRow
                key={source.type}
                source={source}
                state={stateOf(source.type)}
                sync={syncOf(source.type)}
                run={runOf(source.type)}
                reviewCount={counts[source.type] ?? 0}
                pendingFolder={folders.pending}
                baseline={baselineOf(source.type)}
                locale={locale}
              />
            ))}
          </ul>
        </Shelf>

        {providers.length > 0 && (
          <Shelf title={t("sources.provider.title")} hint={t("sources.provider.hint")}>
            <ul className="mt-3 divide-y divide-line border-y border-line">
              {providers.map((source) => (
                <SourceRow
                  key={source.type}
                  source={source}
                  state={stateOf(source.type)}
                  sync={syncOf(source.type)}
                  run={runOf(source.type)}
                  reviewCount={counts[source.type] ?? 0}
                  pendingFolder={folders.pending}
                  baseline={baselineOf(source.type)}
                  locale={locale}
                />
              ))}
            </ul>
          </Shelf>
        )}
      </div>

      {/* UPI: a QR is read here, and the payee is saved for next time. */}
      <section id="upi" className="panel scroll-mt-24 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[15.5px] font-medium tracking-[-0.006em] text-ink">
              <Icon name="moneyIn" className="size-4 text-ink-soft" />
              {t("sources.upi.title")}
            </h2>
            <p className="mt-0.5 max-w-[62ch] text-[11.5px] leading-relaxed text-ink-soft">
              {t("sources.upi.hint")}
            </p>
          </div>
          <Badge tone={upiReady ? "positive" : "neutral"} dot>
            {upiReady ? t("sources.status.connected") : t("sources.status.disconnected")}
          </Badge>
        </div>

        <div className="mt-3">
          {upiReady ? (
            canWrite ? (
              <UpiAcquire
                locale={locale}
                parties={parties.map((party) => ({
                  id: party.id,
                  name: party.name,
                  kind: party.kind,
                }))}
              />
            ) : (
              <p className="text-[12px] text-ink-soft">{t("intake.readOnly")}</p>
            )
          ) : (
            <ConnectPanel
              source="upi_qr"
              title={t("sources.connect.needed")}
              hint={t("sources.upi.hint")}
              locale={locale}
            />
          )}
        </div>

        <div className="mt-4 border-t border-line pt-3">
          <h3 className="text-[12.5px] font-medium text-ink">{t("sources.upi.saved")}</h3>
          <div className="mt-2">
            <PayeeList profiles={profiles} locale={locale} />
          </div>
        </div>
      </section>

      {/* Folder: an index you can delete, not a watcher. */}
      <section id="folder" className="panel scroll-mt-24 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[15.5px] font-medium tracking-[-0.006em] text-ink">
              <Icon name="file" className="size-4 text-ink-soft" />
              {t("sources.folder.title")}
            </h2>
            <p className="mt-0.5 max-w-[62ch] text-[11.5px] leading-relaxed text-ink-soft">
              {t("sources.folder.hint")}
            </p>
          </div>
          <Badge tone={folderReady ? "positive" : "neutral"} dot>
            {folderReady ? t("sources.status.connected") : t("sources.status.disconnected")}
          </Badge>
        </div>

        <div className="mt-3">
          {canWrite ? (
            folderReady ? (
              // A connected folder stays manageable on every device, even when
              // this browser cannot open a folder again.
              <FolderSync locale={locale} connected={folderReady} languages={languages} />
            ) : (
              <DeviceGate
                type="folder"
                fallback={
                  <DeviceRequirement
                    type="folder"
                    locale={locale}
                    className="rounded-field border border-dashed border-line-strong bg-paper/50 px-3.5 py-3 text-[12px]"
                  />
                }
              >
                <FolderSync locale={locale} connected={folderReady} languages={languages} />
              </DeviceGate>
            )
          ) : (
            <p className="text-[12px] text-ink-soft">{t("intake.readOnly")}</p>
          )}
        </div>
      </section>

      {/* Contacts: the picker shows its own sheet; nothing is read in bulk. */}
      <section id="contacts" className="panel scroll-mt-24 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[15.5px] font-medium tracking-[-0.006em] text-ink">
              <Icon name="phone" className="size-4 text-ink-soft" />
              {t("sources.contacts.title")}
            </h2>
            <p className="mt-0.5 max-w-[62ch] text-[11.5px] leading-relaxed text-ink-soft">
              {t("sources.contacts.hint")}
            </p>
          </div>
          <Badge tone={contactsReady ? "positive" : "neutral"} dot>
            {contactsReady ? t("sources.status.connected") : t("sources.status.disconnected")}
          </Badge>
        </div>

        <div className="mt-3">
          {contactsReady ? (
            canWrite ? (
              <ContactPicker locale={locale} />
            ) : (
              <p className="text-[12px] text-ink-soft">{t("intake.readOnly")}</p>
            )
          ) : (
            <DeviceGate
              type="contacts"
              fallback={
                <DeviceRequirement
                  type="contacts"
                  locale={locale}
                  className="rounded-field border border-dashed border-line-strong bg-paper/50 px-3.5 py-3 text-[12px]"
                />
              }
            >
              <ConnectPanel
                source="contacts"
                title={t("sources.connect.needed")}
                hint={t("sources.contacts.hint")}
                locale={locale}
              />
            </DeviceGate>
          )}
        </div>
      </section>

      {/* Conversations: an export the person shares, read message by message. */}
      <section id="whatsapp" className="panel scroll-mt-24 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[15.5px] font-medium tracking-[-0.006em] text-ink">
              <Icon name="whatsapp" className="size-4 text-ink-soft" />
              {t("sources.chat.title")}
            </h2>
            <p className="mt-0.5 max-w-[62ch] text-[11.5px] leading-relaxed text-ink-soft">
              {t("sources.chat.hint")}
            </p>
          </div>
          <Badge tone={chatReady ? "positive" : "neutral"} dot>
            {chatReady ? t("sources.status.connected") : t("sources.status.disconnected")}
          </Badge>
        </div>

        <div className="mt-3">
          {chatReady ? (
            canWrite ? (
              <ChatIngest locale={locale} />
            ) : (
              <p className="text-[12px] text-ink-soft">{t("intake.readOnly")}</p>
            )
          ) : (
            <ConnectPanel
              source="whatsapp"
              title={t("sources.connect.needed")}
              hint={t("sources.chat.hint")}
              locale={locale}
            />
          )}
        </div>
      </section>

      <p className="pb-1 text-[11px] text-ink-faint">
        <Link href="/intake" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
          <Icon name="plus" className="size-3" />
          {t("nav.add")}
        </Link>
        {" · "}
        <Link href="/upi/import" className="underline-offset-4 hover:underline">
          {t("intake.statement.link")}
        </Link>
      </p>
    </div>
  );
}
