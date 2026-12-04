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
  createUpiProfileAction,
  addPartyUpiAction,
  setDefaultUpiProfileAction,
} from "@/lib/actions/upi";
import {
  expirePaymentRequests,
  listPartyUpiIds,
  listPaymentRequests,
  listUpiProfiles,
  openBills,
  upiSummary,
} from "@/lib/upi/service";
import { effectiveRequestStatus, requestEvidence } from "@/lib/upi/types";
import { accountOptions, partyOptions } from "@/lib/queries/form-options";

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

  const [profiles, summary, requests, accounts, customers, handles, bills] = await Promise.all([
    listUpiProfiles(business.id),
    upiSummary(business.id),
    listPaymentRequests(business.id, { limit: 25 }),
    accountOptions(business.id),
    partyOptions(business.id, "customer"),
    listPartyUpiIds(business.id, 8),
    openBills(business.id, "customer", today),
  ]);

  const canManage = can(role, "business:write");
  const canWrite = can(role, "transaction:write");
  const errorCode = typeof params.error === "string" ? params.error : null;
  const saved = typeof params.saved === "string" ? params.saved : null;
  const now = new Date();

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

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="min-w-0 space-y-5 lg:col-span-7">
          <Panel title={t("upi.request.title")} hint={t("upi.request.hint")}>
            {profiles.length === 0 ? (
              <EmptyState
                icon="moneyIn"
                title={t("upi.request.noProfile")}
                body={t("upi.request.noProfileHint")}
              />
            ) : canWrite ? (
              <form action={createPaymentRequestAction} className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label htmlFor="request-profile" className="label">
                    {t("upi.request.profile")}
                  </label>
                  <select id="request-profile" name="upiProfileId" className="field" required>
                    {profiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.label} — {profile.upi_id}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="request-amount" className="label">
                    {t("upi.request.amount")}
                  </label>
                  <input
                    id="request-amount"
                    name="amount"
                    inputMode="decimal"
                    className="field nums"
                    placeholder="2,500.00"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="request-days" className="label">
                    {t("upi.request.days")}
                  </label>
                  <input
                    id="request-days"
                    name="days"
                    type="number"
                    min={1}
                    max={90}
                    defaultValue={7}
                    className="field nums"
                  />
                  <p className="hint">{t("upi.request.daysHint")}</p>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="request-description" className="label">
                    {t("upi.request.description")}
                  </label>
                  <input
                    id="request-description"
                    name="description"
                    maxLength={120}
                    className="field"
                    placeholder={t("upi.request.descriptionPlaceholder")}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="request-party" className="label">
                    {t("upi.request.customer")}
                  </label>
                  <select id="request-party" name="partyId" className="field">
                    <option value="">{t("upi.request.noCustomer")}</option>
                    {customers.map((customer) => (
                      <option key={customer.id} value={customer.id}>
                        {customer.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="request-invoice" className="label">
                    {t("upi.request.invoice")}
                  </label>
                  <select id="request-invoice" name="invoiceId" className="field">
                    <option value="">{t("upi.request.noInvoice")}</option>
                    {bills.map((bill) => (
                      <option key={bill.id} value={bill.id}>
                        {bill.ref} — {bill.party_name} —{" "}
                        {formatMoney(bill.remaining_minor, locale, { decimals: false })}
                      </option>
                    ))}
                  </select>
                  <p className="hint">{t("upi.request.invoiceHint")}</p>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="request-note" className="label">
                    {t("upi.request.note")}
                  </label>
                  <input
                    id="request-note"
                    name="note"
                    maxLength={500}
                    className="field"
                    placeholder={t("upi.request.notePlaceholder")}
                  />
                </div>
                <div className="sm:col-span-2">
                  <button type="submit" className="btn-primary h-9">
                    <Icon name="plus" className="size-4" />
                    {t("upi.request.create")}
                  </button>
                </div>
              </form>
            ) : (
              <p className="text-[12px] leading-relaxed text-ink-soft">{t("auth.readOnly")}</p>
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
              <div className="overflow-x-auto">
                <table className="rule-table min-w-[640px]">
                  <thead>
                    <tr>
                      <th scope="col">{t("upi.requests.reference")}</th>
                      <th scope="col">{t("upi.requests.customer")}</th>
                      <th scope="col" className="text-end">
                        {t("upi.requests.amount")}
                      </th>
                      <th scope="col" className="text-end">
                        {t("upi.requests.received")}
                      </th>
                      <th scope="col">{t("upi.requests.status")}</th>
                      <th scope="col">{t("upi.requests.evidence")}</th>
                      <th scope="col" className="w-[110px] text-end">
                        {t("upi.requests.expiry")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map((request) => {
                      const status = effectiveRequestStatus(request, now);
                      const evidence = requestEvidence(
                        status,
                        Number(request.settled_minor),
                        Number(request.verified_minor),
                      );
                      return (
                        <tr key={request.id} className="relative">
                          <td>
                            <Link
                              href={`/upi/requests/${request.id}`}
                              className="font-mono text-[12px] font-medium text-ink after:absolute after:inset-0 after:content-['']"
                            >
                              {request.ref}
                            </Link>
                          </td>
                          <td className="text-[12.5px] text-ink-soft">
                            {request.party_name ?? "—"}
                          </td>
                          <td className="text-end nums text-[12.5px]">
                            {formatMoney(Number(request.amount_minor), locale)}
                          </td>
                          <td className="text-end nums text-[12.5px] text-ink-soft">
                            {formatMoney(Number(request.settled_minor), locale)}
                          </td>
                          <td>
                            <RequestStatusBadge status={status} locale={locale} />
                          </td>
                          <td>
                            <RequestEvidenceBadge evidence={evidence} locale={locale} />
                          </td>
                          <td className="text-end text-[11.5px] text-ink-faint">
                            {formatDate(request.expires_at, locale, "short", business.timezone)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-5 lg:col-span-5">
          <Panel title={t("upi.profile.title")} hint={t("upi.profile.hint")}>
            {profiles.length > 0 && (
              <ul className="mb-4 space-y-2.5">
                {profiles.map((profile) => (
                  <li
                    key={profile.id}
                    className="flex flex-wrap items-start justify-between gap-2 rounded-field border border-line bg-paper px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-[12.5px] font-medium text-ink">
                        <span className="truncate font-mono">{profile.upi_id}</span>
                        {profile.is_default === 1 && (
                          <span className="rounded-full border border-brand/20 bg-brand-soft px-2 py-[1px] text-[10px] text-brand">
                            {t("upi.profile.default")}
                          </span>
                        )}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-ink-faint">
                        {profile.label} · {profile.payee_name}
                      </p>
                    </div>
                    {canManage && profile.is_default !== 1 && (
                      <form action={setDefaultUpiProfileAction}>
                        <input type="hidden" name="id" value={profile.id} />
                        <button type="submit" className="btn-ghost h-7 px-2 text-[11px]">
                          {t("upi.profile.setDefault")}
                        </button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {canManage ? (
              <form action={createUpiProfileAction} className="space-y-3 border-t border-line pt-3">
                <div>
                  <label htmlFor="profile-upi" className="label">
                    {t("upi.profile.upiId")}
                  </label>
                  <input
                    id="profile-upi"
                    name="upiId"
                    className="field font-mono"
                    placeholder="shop@okhdfcbank"
                    autoComplete="off"
                    required
                  />
                  <p className="hint">{t("upi.profile.upiIdHint")}</p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="profile-payee" className="label">
                      {t("upi.profile.payeeName")}
                    </label>
                    <input
                      id="profile-payee"
                      name="payeeName"
                      className="field"
                      defaultValue={business.name}
                      maxLength={80}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="profile-label" className="label">
                      {t("upi.profile.label")}
                    </label>
                    <input
                      id="profile-label"
                      name="label"
                      className="field"
                      placeholder={t("upi.profile.labelPlaceholder")}
                      maxLength={60}
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="profile-account" className="label">
                    {t("upi.profile.account")}
                  </label>
                  <select id="profile-account" name="accountId" className="field">
                    <option value="">{t("upi.profile.noAccount")}</option>
                    {accounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </select>
                  <p className="hint">{t("upi.profile.accountHint")}</p>
                </div>
                <div>
                  <label htmlFor="profile-mc" className="label">
                    {t("upi.profile.merchantCode")}
                  </label>
                  <input
                    id="profile-mc"
                    name="merchantCode"
                    className="field nums"
                    maxLength={8}
                    placeholder="5411"
                  />
                  <p className="hint">{t("upi.profile.merchantCodeHint")}</p>
                </div>
                <label className="flex items-center gap-2 text-[12px] text-ink-soft">
                  <input type="checkbox" name="makeDefault" className="size-4 accent-[var(--color-brand)]" />
                  {t("upi.profile.makeDefault")}
                </label>
                <button type="submit" className="btn-primary h-9">
                  {t("upi.profile.add")}
                </button>
              </form>
            ) : (
              <p className="text-[12px] leading-relaxed text-ink-soft">{t("auth.readOnly")}</p>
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
              <form action={addPartyUpiAction} className="space-y-2.5 border-t border-line pt-3">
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
