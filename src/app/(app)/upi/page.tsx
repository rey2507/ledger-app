import Link from "next/link";
import { EmptyState, PageHeader, Panel, StatStrip } from "@/components/ui";
import { Icon } from "@/components/icons";
import { RequestEvidenceBadge, RequestStatusBadge } from "@/components/upi/badges";
import { can } from "@/lib/auth/permissions";
import { requireWorkspace } from "@/lib/auth/context";
import { formatMoney } from "@/lib/money";
import { formatDate, getTranslator } from "@/lib/i18n";
import { businessDate } from "@/lib/timezone";
import { getLocale } from "@/lib/workspace";
import { upiErrorText } from "@/lib/upi/errors";
import {
  createPaymentRequestAction,
  addPartyUpiAction,
  setDefaultUpiProfileAction,
  setTrackOnlyDefaultAction,
} from "@/lib/actions/upi";
import {
  expirePaymentRequests,
  getUpiTrackingSettings,
  listPartyUpiIds,
  listPaymentRequests,
  listUpiProfiles,
  openBills,
  upiSummary,
} from "@/lib/upi/service";
import { effectiveRequestStatus, requestEvidence } from "@/lib/upi/types";
import { isProfileTracked, trackedProfiles } from "@/lib/upi/tracking";
import { accountOptions, partyOptions } from "@/lib/queries/form-options";
import { DynamicForm } from "@/components/forms/dynamic-form";
import type { DynamicFormSchema } from "@/lib/forms/schema";

export default async function UpiPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const context = await requireWorkspace();
  const { business, role } = context;
  const today = businessDate(new Date(), business.timezone);

  // Expiry is a derived lifecycle fact, not a financial change: a request past
  // its date stops being payable even if nobody opened the app that day.
  await expirePaymentRequests(business.id);

  const [profiles, summary, requests, accounts, customers, handles, bills, tracking] =
    await Promise.all([
      listUpiProfiles(business.id),
      upiSummary(business.id),
      listPaymentRequests(business.id, { limit: 25 }),
      accountOptions(business.id),
      partyOptions(business.id, "customer"),
      listPartyUpiIds(business.id, 8),
      openBills(business.id, "customer", today),
      getUpiTrackingSettings(business.id),
    ]);

  const canManage = can(role, "business:write");
  const canWrite = can(role, "transaction:write");
  const defaultOnly = Number(tracking.default_only) === 1;
  const trackable = trackedProfiles(profiles, defaultOnly);
  const defaultProfile = profiles.find((profile) => Number(profile.is_default) === 1) ?? null;
  const recentDescriptions = [
    ...new Set(requests.map((request) => request.description).filter(Boolean)),
  ].slice(0, 4);
  const errorCode = typeof params.error === "string" ? params.error : null;
  const saved = typeof params.saved === "string" ? params.saved : null;
  const now = new Date();

  // A customer's page hands over who the request is for and how much is owed,
  // so asking for payment starts with those answers already filled in.
  const requestInitial = {
    ...(typeof params.party === "string" ? { partyId: params.party } : {}),
    ...(typeof params.amount === "string" ? { amount: params.amount } : {}),
    ...(typeof params.description === "string" ? { description: params.description } : {}),
  };

  const requestSchema: DynamicFormSchema = {
    submitLabel: t("upi.request.create"),
    confirm: {
      title: t("upi.request.confirmTitle"),
      body: t("upi.request.confirmBody"),
    },
    fields: [
      {
        name: "upiProfileId",
        label: t("upi.request.profile"),
        kind: "select",
        required: true,
        defaultValue: defaultProfile?.id ?? trackable[0]?.id ?? "",
        options: trackable.map((profile) => ({
          value: profile.id,
          label: `${profile.upi_id} — ${profile.label}`,
        })),
      },
      {
        name: "invoiceId",
        label: t("upi.request.invoice"),
        kind: "select",
        placeholder: t("upi.request.noInvoice"),
        help: t("upi.request.invoiceHint"),
        options: bills.map((bill) => ({
          value: bill.id,
          label: `${bill.ref} — ${bill.party_name} — ${formatMoney(bill.remaining_minor, locale, { decimals: false })}`,
          // Choosing a bill fills the fields it already answers.
          meta: {
            amount: (Number(bill.remaining_minor) / 100).toFixed(2),
            partyId: bill.party_id,
            description: bill.ref,
          },
        })),
        autoFill: { amount: "amount", partyId: "partyId", description: "description" },
      },
      {
        name: "partyId",
        label: t("upi.request.customer"),
        kind: "select",
        placeholder: t("upi.request.noCustomer"),
        options: customers.map((customer) => ({ value: customer.id, label: customer.name })),
      },
      {
        name: "amount",
        label: t("upi.request.amount"),
        kind: "money",
        required: true,
        inputMode: "decimal",
        placeholder: "2,500.00",
      },
      {
        name: "description",
        label: t("upi.request.description"),
        kind: "text",
        required: true,
        maxLength: 120,
        placeholder: t("upi.request.descriptionPlaceholder"),
        suggestions: recentDescriptions,
      },
      {
        name: "days",
        label: t("upi.request.days"),
        kind: "integer",
        min: 1,
        max: 90,
        defaultValue: "7",
        inputMode: "numeric",
        help: t("upi.request.daysHint"),
      },
      {
        name: "note",
        label: t("upi.request.note"),
        kind: "textarea",
        maxLength: 500,
        placeholder: t("upi.request.notePlaceholder"),
      },
    ],
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("upi.title")}
        subtitle={t("upi.subtitle")}
        actions={
          <Link href="/upi/import" className="btn-secondary h-9">
            <Icon name="upload" className="size-4" />
            {t("upi.import.open")}
          </Link>
        }
      />

      {errorCode && (
        <p
          role="alert"
          className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative"
        >
          {upiErrorText(t, errorCode)}
        </p>
      )}
      {!errorCode && saved && (
        <p className="rounded-field border border-positive/20 bg-positive-soft px-3 py-2 text-[12px] text-positive">
          {t("upi.saved")}
        </p>
      )}

      <StatStrip
        items={[
          {
            label: t("upi.summary.awaiting"),
            value: formatMoney(summary.awaitingMinor, locale, { decimals: false }),
            note: t("upi.summary.awaitingNote", { n: summary.awaitingCount }),
          },
          {
            label: t("upi.summary.settled"),
            value: formatMoney(summary.settledMinor, locale, { decimals: false }),
            note: t("upi.summary.settledNote"),
          },
          {
            label: t("upi.summary.verified"),
            value: formatMoney(summary.verifiedMinor, locale, { decimals: false }),
            note: t("upi.summary.verifiedNote"),
            tone: summary.verifiedMinor > 0 ? "positive" : "neutral",
          },
          {
            label: t("upi.summary.unmatchedLines"),
            value: String(summary.unmatchedLines),
            note: t("upi.summary.unmatchedNote"),
            tone: summary.unmatchedLines > 0 ? "warning" : "neutral",
          },
        ]}
      />

      <div className="grid gap-5">
        <div className="min-w-0 space-y-5">
          <Panel title={t("upi.request.title")} hint={t("upi.request.hint")}>
            {profiles.length === 0 ? (
              <div className="space-y-3">
                <EmptyState
                  icon="moneyIn"
                  title={t("upi.request.noProfile")}
                  body={t("upi.request.noProfileHint")}
                />
                <Link href="/upi/setup" className="btn-primary h-10 w-full justify-center">
                  {t("upi.profile.find")}
                </Link>
              </div>
            ) : !canWrite ? (
              <p className="text-[12px] leading-relaxed text-ink-soft">{t("auth.readOnly")}</p>
            ) : trackable.length === 0 ? (
              <p className="text-[12px] leading-relaxed text-ink-soft">
                {t("upi.request.noneTracked")}
              </p>
            ) : (
              <DynamicForm
                locale={locale}
                action={createPaymentRequestAction}
                schema={requestSchema}
                initial={requestInitial}
              />
            )}
          </Panel>

          <Panel
            title={t("upi.requests.title")}
            hint={t("upi.requests.hint")}
            flush
            actions={
              <Link href="/upi/import" className="text-[12px] text-brand hover:underline">
                {t("upi.import.open")}
              </Link>
            }
          >
            {requests.length === 0 ? (
              <EmptyState
                icon="transactions"
                title={t("upi.requests.none")}
                body={t("upi.requests.noneHint")}
              />
            ) : (
              <ul className="divide-y divide-line">
                {requests.map((request) => {
                  const status = effectiveRequestStatus(request, now);
                  const evidence = requestEvidence(
                    status,
                    Number(request.settled_minor),
                    Number(request.verified_minor),
                  );
                  return (
                    <li key={request.id}>
                      <Link
                        href={`/upi/requests/${request.id}`}
                        className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-paper/50 active:bg-paper/70 sm:px-5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-mono text-[12px] font-medium text-ink">
                            {request.ref}
                          </p>
                          <p className="mt-0.5 truncate text-[11.5px] text-ink-soft">
                            {request.party_name ?? "—"}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <RequestStatusBadge status={status} locale={locale} />
                            <RequestEvidenceBadge evidence={evidence} locale={locale} />
                          </div>
                        </div>

                        <div className="shrink-0 text-end">
                          <p className="nums whitespace-nowrap text-[13.5px] font-medium text-ink">
                            {formatMoney(Number(request.amount_minor), locale)}
                          </p>
                          <p className="mt-0.5 whitespace-nowrap text-[10.5px] text-ink-soft">
                            {t("upi.requests.received")}{" "}
                            {formatMoney(Number(request.settled_minor), locale)}
                          </p>
                          <p className="mt-0.5 whitespace-nowrap text-[10.5px] text-ink-faint">
                            {formatDate(request.expires_at, locale, "short", business.timezone)}
                          </p>
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-5">
          <Panel
            title={t("upi.profile.title")}
            hint={t("upi.profile.hint")}
            actions={
              <Link href="/upi/setup" className="text-[12px] text-brand hover:underline">
                {t("upi.profile.find")}
              </Link>
            }
          >
            {profiles.length === 0 ? (
              <div className="space-y-3">
                <EmptyState
                  icon="moneyIn"
                  title={t("upi.profile.none")}
                  body={t("upi.profile.noneHint")}
                />
                <Link href="/upi/setup" className="btn-primary h-10 w-full justify-center">
                  {t("upi.profile.find")}
                </Link>
              </div>
            ) : (
              <>
                <ul className="space-y-2">
                  {profiles.map((profile) => {
                    const tracked = isProfileTracked(profile, defaultOnly);
                    const isDefault = Number(profile.is_default) === 1;
                    return (
                      <li
                        key={profile.id}
                        className="rounded-field border border-line bg-paper px-3 py-2.5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-mono text-[12.5px] font-medium text-ink">
                                {profile.upi_id}
                              </span>
                              {isDefault && (
                                <span className="rounded-full border border-brand/20 bg-brand-soft px-2 py-[1px] text-[10px] text-brand">
                                  {t("upi.profile.default")}
                                </span>
                              )}
                              <span
                                className={
                                  tracked
                                    ? "rounded-full border border-positive/25 bg-positive-soft px-2 py-[1px] text-[10px] text-positive"
                                    : "rounded-full border border-line bg-surface px-2 py-[1px] text-[10px] text-ink-faint"
                                }
                              >
                                {tracked ? t("upi.profile.tracked") : t("upi.profile.reference")}
                              </span>
                            </p>
                            <p className="mt-0.5 truncate text-[11px] text-ink-faint">
                              {profile.label} · {profile.payee_name}
                            </p>
                          </div>
                          {canManage && !isDefault && (
                            <form action={setDefaultUpiProfileAction}>
                              <input type="hidden" name="id" value={profile.id} />
                              <button type="submit" className="btn-ghost h-7 px-2 text-[11px]">
                                {t("upi.profile.setDefault")}
                              </button>
                            </form>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>

                <div className="mt-4 border-t border-line pt-3">
                  <form action={setTrackOnlyDefaultAction} className="space-y-2.5">
                    <label className="flex items-start gap-2.5">
                      <input
                        type="checkbox"
                        name="defaultOnly"
                        defaultChecked={defaultOnly}
                        className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]"
                      />
                      <span className="min-w-0">
                        <span className="block text-[12.5px] font-medium text-ink">
                          {t("upi.track.onlyDefault")}
                        </span>
                        <span className="mt-0.5 block text-[11.5px] leading-relaxed text-ink-soft">
                          {t("upi.track.onlyDefaultBody")}
                        </span>
                      </span>
                    </label>
                    <p className="rounded-field bg-sunken/60 px-2.5 py-2 text-[11px] leading-relaxed text-ink-soft">
                      {defaultOnly
                        ? t("upi.track.on", { upiId: defaultProfile?.upi_id ?? "—" })
                        : t("upi.track.off", { n: profiles.length })}
                    </p>
                    <p className="text-[11px] leading-relaxed text-ink-faint">
                      {t("upi.track.scope")}
                    </p>
                    {canManage && (
                      <button type="submit" className="btn-secondary h-9">
                        {t("upi.track.save")}
                      </button>
                    )}
                  </form>
                </div>
              </>
            )}
          </Panel>

          <Panel title={t("upi.handles.title")} hint={t("upi.handles.hint")}>
            {handles.length > 0 ? (
              <ul className="mb-3 space-y-1.5">
                {handles.map((handle) => (
                  <li key={handle.id} className="flex items-baseline justify-between gap-2 text-[12px]">
                    <span className="truncate text-ink">{handle.party_name}</span>
                    <span className="shrink-0 font-mono text-[11px] text-ink-faint">{handle.upi_id}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mb-3 text-[12px] leading-relaxed text-ink-faint">{t("upi.handles.empty")}</p>
            )}
            {canManage && customers.length > 0 && (
              <details className="border-t border-line pt-3">
                <summary className="cursor-pointer text-[12px] font-medium text-ink-soft">
                  {t("upi.handles.add")}
                </summary>
                <form action={addPartyUpiAction} className="mt-2 space-y-2.5">
                <select name="partyId" className="field" aria-label={t("upi.handles.party")} required>
                  <option value="">{t("upi.handles.party")}</option>
                  {customers.map((customer) => (
                    <option key={customer.id} value={customer.id}>
                      {customer.name}
                    </option>
                  ))}
                </select>
                <input
                  name="upiId"
                  className="field font-mono"
                  placeholder="customer@okaxis"
                  aria-label={t("upi.handles.upiId")}
                  required
                />
                  <button type="submit" className="btn-secondary h-9">
                    {t("upi.handles.add")}
                  </button>
                </form>
              </details>
            )}
          </Panel>

          <Panel title={t("upi.import.panelTitle")} hint={t("upi.import.panelHint")}>
            <dl className="space-y-2 text-[12px]">
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-ink-faint">{t("upi.summary.unmatchedLines")}</dt>
                <dd className="nums text-ink">{summary.unmatchedLines}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-ink-faint">{t("upi.requests.count")}</dt>
                <dd className="nums text-ink">{summary.requestCount}</dd>
              </div>
            </dl>
            <Link href="/upi/import" className="btn-secondary mt-3 h-9">
              <Icon name="upload" className="size-4" />
              {t("upi.import.open")}
            </Link>
          </Panel>

          <Panel title={t("upi.limits.title")} hint={t("upi.limits.hint")}>
            <p className="text-[12px] leading-relaxed text-ink-soft">{t("upi.limits.body")}</p>
            <p className="mt-2 text-[11.5px] leading-relaxed text-ink-faint">
              {t("upi.limits.deferred")}
            </p>
          </Panel>
        </div>
      </div>
    </div>
  );
}
