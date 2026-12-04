import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { KeyValue, PageHeader, Panel, VerificationBadge } from "@/components/ui";
import { Icon } from "@/components/icons";
import { CopyField } from "@/components/upi/copy-field";
import { QrCode } from "@/components/upi/qr-code";
import { RequestEvidenceBadge, RequestStatusBadge } from "@/components/upi/badges";
import { cancelPaymentRequestAction, recordRequestPaymentAction } from "@/lib/actions/upi";
import { can } from "@/lib/auth/permissions";
import { requireWorkspace } from "@/lib/auth/context";
import { formatDate, getTranslator } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { businessDate } from "@/lib/timezone";
import { getLocale } from "@/lib/workspace";
import { upiErrorText } from "@/lib/upi/errors";
import { accountOptions, partyOptions } from "@/lib/queries/form-options";
import {
  expirePaymentRequests,
  getPaymentRequest,
  requestPayments,
} from "@/lib/upi/service";
import type { VerificationStatus } from "@/lib/domain";
import { effectiveRequestStatus, requestEvidence } from "@/lib/upi/types";
import { UPI_APPS, buildUpiIntent, buildUpiUri, upiAmount } from "@/lib/upi/upi";

export default async function PaymentRequestPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const context = await requireWorkspace();
  const { business, role } = context;

  await expirePaymentRequests(business.id);
  const request = await getPaymentRequest(business.id, id);
  if (!request) notFound();

  const payments = await requestPayments(business.id, request.id);
  const [accounts, customers] = await Promise.all([
    accountOptions(business.id),
    partyOptions(business.id, "customer"),
  ]);

  const status = effectiveRequestStatus(request);
  const evidence = requestEvidence(
    status,
    Number(request.settled_minor),
    Number(request.verified_minor),
  );
  const outstanding = Math.max(Number(request.amount_minor) - Number(request.settled_minor), 0);
  const payable = outstanding > 0 && status !== "cancelled" && status !== "expired";
  const canWrite = can(role, "transaction:write");
  const today = businessDate(new Date(), business.timezone);

  const headerList = await headers();
  const host = headerList.get("host") ?? "localhost:3000";
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const proto = headerList.get("x-forwarded-proto") ?? (localHost ? "http" : "https");
  const shareUrl = `${proto}://${host}/pay/${request.share_token}`;

  const target = {
    vpa: request.upi_id,
    payeeName: request.payee_name,
    amountMinor: payable ? outstanding : undefined,
    reference: request.ref,
    note: request.description,
  };
  const upiUri = buildUpiUri(target);
  const apps = UPI_APPS.map((app) => ({ app, href: buildUpiIntent(target, app.packageName) })).filter(
    (entry): entry is { app: (typeof UPI_APPS)[number]; href: string } => Boolean(entry.href),
  );

  const errorCode = typeof query.error === "string" ? query.error : null;
  const notice =
    query.created === "1"
      ? t("upi.request.created")
      : query.recorded === "1"
        ? t("upi.request.recorded")
        : query.cancelled === "1"
          ? t("upi.request.cancelled")
          : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title={`${request.ref}`}
        subtitle={request.description}
        meta={
          <div className="flex flex-wrap items-center gap-2">
            <RequestStatusBadge status={status} locale={locale} />
            <RequestEvidenceBadge evidence={evidence} locale={locale} />
            <span className="text-[11.5px] text-ink-faint">
              {formatMoney(Number(request.amount_minor), locale)}
              {outstanding !== Number(request.amount_minor) && (
                <> · {t("upi.request.outstanding")} {formatMoney(outstanding, locale)}</>
              )}
            </span>
          </div>
        }
        actions={
          <Link href="/upi" className="btn-secondary h-9">
            <Icon name="arrowLeft" className="size-4 rtl:-scale-x-100" />
            {t("upi.request.back")}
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
      {!errorCode && notice && (
        <p className="rounded-field border border-positive/20 bg-positive-soft px-3 py-2 text-[12px] text-positive">
          {notice}
        </p>
      )}

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="min-w-0 space-y-5 lg:col-span-7">
          <Panel title={t("upi.request.detailTitle")} hint={t("upi.request.detailHint")}>
            <KeyValue
              items={[
                { label: t("upi.request.reference"), value: <span className="font-mono">{request.ref}</span> },
                { label: t("upi.request.customer"), value: request.party_name ?? "—" },
                {
                  label: t("upi.request.amount"),
                  value: <span className="nums">{formatMoney(Number(request.amount_minor), locale)}</span>,
                },
                {
                  label: t("upi.request.received"),
                  value: (
                    <span className="nums">{formatMoney(Number(request.settled_minor), locale)}</span>
                  ),
                },
                {
                  label: t("upi.request.verifiedAmount"),
                  value: (
                    <span className="nums">{formatMoney(Number(request.verified_minor), locale)}</span>
                  ),
                },
                {
                  label: t("upi.request.issued"),
                  value: formatDate(request.issued_on, locale, "medium", business.timezone),
                },
                {
                  label: t("upi.request.expires"),
                  value: formatDate(request.expires_at, locale, "medium", business.timezone),
                },
                {
                  label: t("upi.request.receivingProfile"),
                  value: (
                    <span className="font-mono text-[12px]">
                      {request.upi_id} · {request.profile_label}
                    </span>
                  ),
                },
                ...(request.invoice_ref
                  ? [
                      {
                        label: t("upi.request.invoice"),
                        value: request.invoice_ref,
                        href: `/transactions/${request.invoice_transaction_id}`,
                      },
                    ]
                  : []),
                ...(request.note ? [{ label: t("upi.request.note"), value: request.note }] : []),
              ]}
            />
            <p className="mt-3 rounded-field border border-line bg-paper px-3 py-2 text-[11.5px] leading-relaxed text-ink-faint">
              {t("upi.request.evidenceNote")}
            </p>
          </Panel>

          <Panel title={t("upi.request.paymentsTitle")} hint={t("upi.request.paymentsHint")} flush>
            {payments.length === 0 ? (
              <p className="px-5 py-4 text-[12.5px] text-ink-faint">{t("upi.request.paymentsNone")}</p>
            ) : (
              <ul className="divide-y divide-line">
                {payments.map((payment) => (
                  <li key={payment.id} className="flex flex-wrap items-center gap-2 px-5 py-3">
                    <Link
                      href={`/transactions/${payment.transaction_id}`}
                      className="font-mono text-[12px] font-medium text-brand hover:underline"
                    >
                      {payment.transaction_ref}
                    </Link>
                    <span className="nums text-[13px] text-ink">
                      {formatMoney(Number(payment.amount_minor), locale)}
                    </span>
                    <VerificationBadge
                      status={payment.verification_status as VerificationStatus}
                      locale={locale}
                    />
                    <span className="ms-auto text-[11.5px] text-ink-faint">
                      {payment.statement_line_id
                        ? t("upi.request.fromStatement")
                        : t("upi.request.recordedByHand")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {canWrite && status !== "cancelled" && status !== "paid" && (
            <Panel title={t("upi.request.recordTitle")} hint={t("upi.request.recordHint")}>
              <form action={recordRequestPaymentAction} className="grid gap-3 sm:grid-cols-2">
                <input type="hidden" name="requestId" value={request.id} />
                {!request.party_id && (
                  <div className="sm:col-span-2">
                    <label htmlFor="record-party" className="label">
                      {t("upi.request.customer")}
                    </label>
                    <select id="record-party" name="partyId" className="field" required>
                      <option value="">{t("upi.request.noCustomer")}</option>
                      {customers.map((customer) => (
                        <option key={customer.id} value={customer.id}>
                          {customer.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label htmlFor="record-amount" className="label">
                    {t("upi.request.recordAmount")}
                  </label>
                  <input
                    id="record-amount"
                    name="amount"
                    inputMode="decimal"
                    className="field nums"
                    defaultValue={upiAmount(outstanding)}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="record-date" className="label">
                    {t("upi.request.recordDate")}
                  </label>
                  <input
                    id="record-date"
                    name="date"
                    type="date"
                    className="field"
                    defaultValue={today}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="record-account" className="label">
                    {t("upi.request.recordAccount")}
                  </label>
                  <select id="record-account" name="accountId" className="field">
                    <option value="">{t("upi.request.recordAccountAuto")}</option>
                    {accounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="record-reference" className="label">
                    {t("upi.request.recordReference")}
                  </label>
                  <input
                    id="record-reference"
                    name="reference"
                    maxLength={80}
                    className="field font-mono"
                    placeholder={t("upi.request.recordReferenceHint")}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="record-note" className="label">
                    {t("upi.request.note")}
                  </label>
                  <input id="record-note" name="note" maxLength={500} className="field" />
                </div>
                <div className="sm:col-span-2">
                  <button type="submit" className="btn-primary h-9">
                    {t("upi.request.recordSubmit")}
                  </button>
                </div>
              </form>
            </Panel>
          )}
        </div>

        <div className="min-w-0 space-y-5 lg:col-span-5">
          <Panel title={t("upi.request.payTitle")} hint={t("upi.request.payHint")}>
            {payable ? (
              <>
                <div className="mx-auto max-w-[220px] rounded-field border border-line bg-white p-2">
                  <QrCode value={upiUri} label={t("upi.request.qrLabel")} className="w-full" />
                </div>
                <p className="mt-2 text-center text-[11.5px] text-ink-faint">
                  {t("upi.request.qrHint")}
                </p>
                <div className="mt-3 grid gap-1.5">
                  {apps.map(({ app, href }) => (
                    <a key={app.id} href={href} className="btn-secondary h-9 justify-center">
                      {t("upi.request.openApp", { app: app.label })}
                    </a>
                  ))}
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
                  {t("upi.request.appsHint")}
                </p>
              </>
            ) : (
              <p className="text-[12.5px] leading-relaxed text-ink-soft">
                {status === "paid"
                  ? t("upi.request.alreadyPaid")
                  : status === "cancelled"
                    ? t("upi.request.cancelledNotice")
                    : t("upi.request.expiredNotice")}
              </p>
            )}
          </Panel>

          <Panel title={t("upi.request.shareTitle")} hint={t("upi.request.shareHint")}>
            <div className="space-y-3">
              <CopyField
                label={t("upi.request.shareLink")}
                value={shareUrl}
                copyLabel={t("upi.request.copy")}
                copiedLabel={t("upi.request.copied")}
                hint={t("upi.request.shareLinkHint")}
              />
              <CopyField
                label={t("upi.request.upiUri")}
                value={upiUri}
                copyLabel={t("upi.request.copy")}
                copiedLabel={t("upi.request.copied")}
                hint={t("upi.request.upiUriHint")}
              />
              <a href={shareUrl} target="_blank" rel="noreferrer" className="btn-ghost h-8 px-2 text-[12px]">
                <Icon name="arrowRight" className="size-3.5 rtl:-scale-x-100" />
                {t("upi.request.preview")}
              </a>
            </div>
          </Panel>

          {canWrite && (status === "awaiting" || status === "partially_paid") && (
            <Panel title={t("upi.request.cancelTitle")} hint={t("upi.request.cancelHint")}>
              <form action={cancelPaymentRequestAction}>
                <input type="hidden" name="id" value={request.id} />
                <button type="submit" className="btn-secondary h-9">
                  {t("upi.request.cancel")}
                </button>
              </form>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
