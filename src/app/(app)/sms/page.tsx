import Link from "next/link";
import { Badge, EmptyState, PageHeader, Panel, StatStrip } from "@/components/ui";
import { Icon } from "@/components/icons";
import { PairDevice } from "@/components/sms/pair-device";
import {
  confirmSmsEventAction,
  deleteSmsContentAction,
  dismissSmsEventAction,
  markPersonalAction,
  revokeDeviceAction,
  setAiConsentAction,
  setDeviceStatusAction,
} from "@/lib/actions/sms";
import { requireWorkspace } from "@/lib/auth/context";
import { can } from "@/lib/auth/permissions";
import { formatDate, getTranslator } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { businessDate } from "@/lib/timezone";
import { getLocale } from "@/lib/workspace";
import { accountOptions, partyOptions } from "@/lib/queries/form-options";
import { listDevices } from "@/lib/sms/devices";
import { smsErrorText } from "@/lib/sms/errors";
import {
  listRecentEvents,
  listReviewEvents,
  smsSummary,
  type SmsEventRow,
  type SmsEventStatus,
} from "@/lib/sms/service";
import { openBills } from "@/lib/upi/service";

const STATUS_KEY: Record<SmsEventStatus, Parameters<ReturnType<typeof getTranslator>>[0]> = {
  detected: "sms.status.detected",
  needs_review: "sms.status.needs_review",
  proposed: "sms.status.proposed",
  recorded: "sms.status.recorded",
  reconciled: "sms.status.reconciled",
  duplicate: "sms.status.duplicate",
  personal: "sms.status.personal",
  dismissed: "sms.status.dismissed",
  failed: "sms.status.failed",
};

function statusTone(status: SmsEventStatus) {
  if (status === "reconciled") return "positive" as const;
  if (status === "recorded") return "info" as const;
  if (status === "proposed") return "warning" as const;
  if (status === "duplicate" || status === "personal" || status === "dismissed") return "neutral" as const;
  if (status === "failed") return "negative" as const;
  return "warning" as const;
}

function confidenceTone(band: "high" | "medium" | "low") {
  return band === "high" ? ("positive" as const) : band === "medium" ? ("warning" as const) : ("negative" as const);
}

function ReviewCard({
  event,
  locale,
  timeZone,
  people,
  bills,
  accounts,
  defaultAccountId,
  t,
}: {
  event: SmsEventRow;
  locale: Awaited<ReturnType<typeof getLocale>>;
  timeZone: string;
  people: { id: string; name: string }[];
  bills: { id: string; ref: string; party_id: string; party_name: string; remaining_minor: number }[];
  accounts: { id: string; name: string; kind: string }[];
  defaultAccountId: string;
  t: ReturnType<typeof getTranslator>;
}) {
  const directionKey = event.direction === "credit" ? "sms.review.credit" : "sms.review.debit";
  return (
    <div className="rounded-panel border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="nums text-lg font-semibold text-ink">
              {event.amount_minor ? formatMoney(event.amount_minor, locale) : "—"}
            </span>
            <Badge tone={event.direction === "credit" ? "positive" : "negative"}>
              {t(directionKey)}
            </Badge>
            <Badge tone={confidenceTone(event.confidence_band)}>
              {t("sms.review.confidence")} {Math.round(Number(event.confidence) * 100)}%
            </Badge>
            {event.status === "proposed" && <Badge tone="warning">{t("sms.status.proposed")}</Badge>}
          </div>
          <p className="mt-1 text-[12px] text-muted">
            {t("sms.review.source", {
              sender: event.sender,
              when: formatDate(event.received_at, locale, "short", timeZone),
            })}
            {event.bank_code ? ` · ${event.bank_code}` : ""}
          </p>
        </div>
        {event.suggested_party_id ? (
          <span className="badge">{event.party_name ?? t("sms.review.counterparty")}</span>
        ) : (
          <span className="text-[11px] text-warning">{t("sms.review.needsParty")}</span>
        )}
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] sm:grid-cols-3">
        {event.counterparty_name && (
          <div>
            <dt className="text-[10px] uppercase tracking-[0.06em] text-muted">{t("sms.review.counterparty")}</dt>
            <dd className="text-ink">{event.counterparty_name}</dd>
          </div>
        )}
        {event.upi_reference && (
          <div>
            <dt className="text-[10px] uppercase tracking-[0.06em] text-muted">{t("sms.review.reference")}</dt>
            <dd className="nums text-ink">{event.upi_reference}</dd>
          </div>
        )}
        {event.balance_minor ? (
          <div>
            <dt className="text-[10px] uppercase tracking-[0.06em] text-muted">{t("sms.review.balance")}</dt>
            <dd className="nums text-ink">{formatMoney(event.balance_minor, locale)}</dd>
          </div>
        ) : null}
      </dl>

      {event.review_reason === "low_confidence" && (
        <p className="mt-2 rounded-field bg-warning-soft px-2 py-1 text-[11px] text-warning">
          {t("sms.review.lowConfidence")}
        </p>
      )}
      {event.ai_used === 1 && event.ai_note && (
        <p className="mt-2 text-[11px] text-muted">
          {t("sms.review.aiNote", { note: event.ai_note })}
        </p>
      )}

      <form action={confirmSmsEventAction} className="mt-3 grid gap-2 sm:grid-cols-2">
        <input type="hidden" name="eventId" value={event.id} />
        <div>
          <label htmlFor={`party-${event.id}`} className="label">
            {t("sms.review.party")}
          </label>
          <select
            id={`party-${event.id}`}
            name="partyId"
            className="field"
            defaultValue={event.suggested_party_id ?? ""}
            required
          >
            <option value="">{t("sms.review.choose")}</option>
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`account-${event.id}`} className="label">
            {t("sms.review.account")}
          </label>
          <select id={`account-${event.id}`} name="accountId" className="field" defaultValue={defaultAccountId} required>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label htmlFor={`invoice-${event.id}`} className="label">
            {t("sms.review.invoice")}
          </label>
          <select
            id={`invoice-${event.id}`}
            name="invoiceId"
            className="field"
            defaultValue={event.suggested_invoice_id ?? ""}
          >
            <option value="">{t("sms.review.noBill")}</option>
            {bills.map((bill) => (
              <option key={bill.id} value={bill.id}>
                {bill.party_name} · {bill.ref} · {formatMoney(bill.remaining_minor, locale)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <button type="submit" className="btn-primary h-9">
            {t("sms.review.record")}
          </button>
          <span className="text-[11px] text-muted">{t("sms.review.evidence")}</span>
        </div>
      </form>

      <div className="mt-2 flex flex-wrap gap-2 border-t border-line pt-2">
        <form action={dismissSmsEventAction}>
          <input type="hidden" name="eventId" value={event.id} />
          <button type="submit" className="btn-ghost h-8 text-[12px]">
            {t("sms.review.notTransaction")}
          </button>
        </form>
        <form action={markPersonalAction}>
          <input type="hidden" name="eventId" value={event.id} />
          <button type="submit" className="btn-ghost h-8 text-[12px]">
            {t("sms.review.personal")}
          </button>
        </form>
      </div>
    </div>
  );
}

export default async function SmsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const context = await requireWorkspace("financial:read");
  const { business, role } = context;
  const canManage = can(role, "business:write");
  const canWrite = can(role, "transaction:write");
  const today = businessDate(new Date(), business.timezone);

  const [summary, devices, review, recent, accounts, customers, suppliers, customerBills, supplierBills] =
    await Promise.all([
      smsSummary(business.id, business.timezone),
      listDevices(business.id),
      canWrite ? listReviewEvents(business.id, 25) : Promise.resolve([]),
      listRecentEvents(business.id, 25),
      accountOptions(business.id),
      partyOptions(business.id, "customer"),
      partyOptions(business.id, "supplier"),
      openBills(business.id, "customer", today),
      openBills(business.id, "supplier", today),
    ]);

  const errorCode = typeof params.error === "string" ? params.error : null;
  const recorded = typeof params.recorded === "string" ? params.recorded : null;
  const saved = typeof params.saved === "string" ? params.saved : null;
  const imported = typeof params.imported === "string" ? params.imported : null;
  const deleted = typeof params.deleted === "string" ? params.deleted : null;
  const defaultAccount =
    accounts.find((account) => account.kind === "upi") ??
    accounts.find((account) => account.kind === "bank") ??
    accounts[0];
  const defaultAccountId = defaultAccount?.id ?? "";

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("sms.title")}
        subtitle={t("sms.subtitle")}
        actions={
          <Link href="/sms/import" className="btn-secondary h-9">
            <Icon name="upload" className="size-4" />
            {t("sms.openImport")}
          </Link>
        }
      />

      {errorCode && (
        <p
          role="alert"
          className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative"
        >
          {smsErrorText(t, errorCode)}
        </p>
      )}
      {!errorCode && recorded && (
        <p className="rounded-field border border-positive/20 bg-positive-soft px-3 py-2 text-[12px] text-positive">
          {t("sms.review.record")} · {recorded}
        </p>
      )}
      {!errorCode && imported !== null && (
        <p className="rounded-field border border-positive/20 bg-positive-soft px-3 py-2 text-[12px] text-positive">
          {t("sms.imported", {
            imported,
            duplicates: typeof params.duplicates === "string" ? params.duplicates : "0",
            rejected: typeof params.rejected === "string" ? params.rejected : "0",
          })}
        </p>
      )}
      {!errorCode && deleted !== null && (
        <p className="rounded-field border border-positive/20 bg-positive-soft px-3 py-2 text-[12px] text-positive">
          {t("sms.deleted", { n: deleted })}
        </p>
      )}
      {!errorCode && saved && (
        <p className="rounded-field border border-positive/20 bg-positive-soft px-3 py-2 text-[12px] text-positive">
          {t("sms.saved")}
        </p>
      )}

      <StatStrip
        items={[
          {
            label: t("sms.summary.devices"),
            value: String(summary.devices),
            note:
              summary.lastSync === null
                ? t("sms.device.never")
                : formatDate(summary.lastSync, locale, "short", business.timezone),
            tone: summary.errors > 0 ? "warning" : "neutral",
          },
          {
            label: t("sms.summary.detected"),
            value: String(summary.detected),
            note: t("sms.summary.recorded") + `: ${summary.recorded}`,
          },
          {
            label: t("sms.summary.review"),
            value: String(summary.review),
            tone: summary.review > 0 ? "warning" : "positive",
          },
          {
            label: t("sms.summary.duplicates"),
            value: String(summary.duplicate),
            note: `${summary.reconciled} ${t("sms.status.reconciled").toLowerCase()}`,
          },
        ]}
      />

      <div className="rounded-panel border border-warning/20 bg-warning-soft px-4 py-3">
        <p className="text-[12px] font-semibold text-ink">{t("sms.notice.title")}</p>
        <p className="mt-1 text-[12px] text-muted">{t("sms.notice.body")}</p>
        <p className="mt-1 text-[11px] text-muted">{t("sms.notice.disclosure")}</p>
        <p className="mt-1 text-[11px] text-muted">{t("sms.notice.policy")}</p>
      </div>

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="min-w-0 space-y-5 lg:col-span-5">
          <Panel title={t("sms.devices.title")} hint={t("sms.devices.hint")}>
            {canManage && (
              <div className="mb-4 rounded-field border border-line bg-canvas p-3">
                <p className="text-[12px] font-semibold text-ink">{t("sms.pair.title")}</p>
                <p className="mb-2 text-[11px] text-muted">{t("sms.pair.hint")}</p>
                <PairDevice locale={locale} />
              </div>
            )}
            {devices.length === 0 ? (
              <p className="text-[12px] text-muted">{t("sms.devices.empty")}</p>
            ) : (
              <ul className="space-y-3">
                {devices.map((device) => (
                  <li key={device.id} className="rounded-field border border-line p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-[13px] font-semibold text-ink">{device.label}</p>
                        <p className="text-[11px] text-muted">
                          {t("sms.device.lastSync", {
                            when:
                              device.last_sync_at === null
                                ? t("sms.device.never")
                                : formatDate(device.last_sync_at, locale, "short", business.timezone),
                          })}
                        </p>
                        <p className="text-[11px] text-muted">
                          {t("sms.device.permission", { state: device.permission_state })}
                        </p>
                        {device.last_error ? (
                          <p className="text-[11px] text-negative">
                            {t("sms.device.lastError", { error: device.last_error })}
                          </p>
                        ) : null}
                      </div>
                      <Badge tone={device.status === "active" ? "positive" : device.status === "pending" ? "warning" : "neutral"}>
                        {t(
                          device.status === "active"
                            ? "sms.device.active"
                            : device.status === "pending"
                              ? "sms.device.pending"
                              : device.status === "paused"
                                ? "sms.device.paused"
                                : "sms.device.revoked",
                        )}
                      </Badge>
                    </div>
                    <p className="mt-1 text-[11px] text-muted">
                      {device.remote_ai_consent === 1 ? t("sms.device.aiOn") : t("sms.device.aiOff")}
                    </p>
                    {canManage && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <form action={setDeviceStatusAction}>
                          <input type="hidden" name="deviceId" value={device.id} />
                          <input type="hidden" name="status" value={device.status === "paused" ? "active" : "paused"} />
                          <button type="submit" className="btn-secondary h-8 text-[11px]">
                            {t(device.status === "paused" ? "sms.device.resume" : "sms.device.pause")}
                          </button>
                        </form>
                        <form action={setAiConsentAction}>
                          <input type="hidden" name="deviceId" value={device.id} />
                          <input type="hidden" name="consent" value={device.remote_ai_consent === 1 ? "off" : "on"} />
                          <button type="submit" className="btn-secondary h-8 text-[11px]">
                            {t(device.remote_ai_consent === 1 ? "sms.device.stopAi" : "sms.device.allowAi")}
                          </button>
                        </form>
                        <form action={deleteSmsContentAction}>
                          <input type="hidden" name="deviceId" value={device.id} />
                          <button type="submit" className="btn-ghost h-8 text-[11px]">
                            {t("sms.device.delete")}
                          </button>
                        </form>
                        <form action={revokeDeviceAction}>
                          <input type="hidden" name="deviceId" value={device.id} />
                          <button type="submit" className="btn-ghost h-8 text-[11px] text-negative">
                            {t("sms.device.revoke")}
                          </button>
                        </form>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title={t("sms.privacy.title")}>
            <ul className="space-y-2 text-[12px] text-muted">
              <li>{t("sms.privacy.onDevice")}</li>
              <li>{t("sms.privacy.otp")}</li>
              <li>{t("sms.privacy.ai")}</li>
              <li>{t("sms.privacy.delete")}</li>
              <li>{t("sms.privacy.revoke")}</li>
              <li>{t("sms.privacy.tenant")}</li>
            </ul>
            <p className="mt-2 text-[11px] text-muted">{t("sms.device.deleteHint")}</p>
            {canManage && (
              <form action={deleteSmsContentAction} className="mt-3">
                <button type="submit" className="btn-secondary h-8 text-[11px]">
                  {t("sms.device.delete")}
                </button>
              </form>
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-5 lg:col-span-7">
          <Panel title={t("sms.review.title")} hint={t("sms.review.hint")}>
            {!canWrite ? (
              <p className="text-[12px] text-muted">{t("sms.error.forbidden")}</p>
            ) : review.length === 0 ? (
              <EmptyState icon="transactions" title={t("sms.review.empty")} body={t("sms.review.hint")} />
            ) : (
              <div className="space-y-4">
                {review.map((event) => (
                  <ReviewCard
                    key={event.id}
                    event={event}
                    locale={locale}
                    timeZone={business.timezone}
                    people={event.direction === "credit" ? customers : suppliers}
                    bills={event.direction === "credit" ? customerBills : supplierBills}
                    accounts={accounts}
                    defaultAccountId={defaultAccountId}
                    t={t}
                  />
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>

      <Panel title={t("sms.recent.title")} hint={t("sms.recent.hint")}>
        {recent.length === 0 ? (
          <p className="text-[12px] text-muted">{t("sms.recent.empty")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-[12px]">
              <thead className="text-[10px] uppercase tracking-[0.06em] text-muted">
                <tr>
                  <th className="py-1 pr-3 font-medium">{t("sms.recent.when")}</th>
                  <th className="py-1 pr-3 font-medium">{t("sms.recent.what")}</th>
                  <th className="py-1 pr-3 text-right font-medium">{t("sms.recent.amount")}</th>
                  <th className="py-1 pr-3 font-medium">{t("sms.recent.status")}</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((event) => (
                  <tr key={event.id} className="border-t border-line align-top">
                    <td className="py-2 pr-3 whitespace-nowrap text-muted">
                      {formatDate(event.received_at, locale, "short", business.timezone)}
                    </td>
                    <td className="py-2 pr-3">
                      <p className="text-ink">
                        {event.counterparty_name ?? event.bank_code ?? event.sender}
                        {event.upi_reference ? ` · ${event.upi_reference}` : ""}
                      </p>
                      <p className="text-[11px] text-muted">
                        {event.sender} · {event.confidence_band} · {Math.round(Number(event.confidence) * 100)}%
                      </p>
                    </td>
                    <td className="nums py-2 pr-3 text-right whitespace-nowrap">
                      {event.amount_minor ? formatMoney(event.amount_minor, locale) : "—"}
                      {event.direction && (
                        <span className={event.direction === "credit" ? " text-positive" : " text-negative"}>
                          {event.direction === "credit" ? " ↓" : " ↑"}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      <Badge tone={statusTone(event.status)}>{t(STATUS_KEY[event.status])}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
