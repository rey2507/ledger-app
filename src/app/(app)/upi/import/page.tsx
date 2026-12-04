import Link from "next/link";
import { Badge, EmptyState, PageHeader, Panel } from "@/components/ui";
import { Icon } from "@/components/icons";
import {
  ignoreStatementLineAction,
  importStatementAction,
  reconcileLineAction,
  recordStatementLineAction,
} from "@/lib/actions/upi";
import { can } from "@/lib/auth/permissions";
import { requireWorkspace } from "@/lib/auth/context";
import { formatDate, getTranslator, type DictKey } from "@/lib/i18n";
import { formatMoney, minorToInput } from "@/lib/money";
import { businessDate } from "@/lib/timezone";
import { getLocale } from "@/lib/workspace";
import { upiErrorText } from "@/lib/upi/errors";
import { accountOptions, partyOptions } from "@/lib/queries/form-options";
import {
  expirePaymentRequests,
  listPaymentRequests,
  listStatementImports,
  listStatementLines,
  listUnverifiedPayments,
  openBills,
} from "@/lib/upi/service";

const FILTERS = ["unmatched", "matched", "ignored", "all"] as const;
type Filter = (typeof FILTERS)[number];

function flag(params: Record<string, string | string[] | undefined>, key: string): string | null {
  const value = params[key];
  return typeof value === "string" ? value : null;
}

export default async function UpiImportPage({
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
  const canWrite = can(role, "transaction:write");

  const requested = flag(params, "status");
  const status: Filter = FILTERS.includes(requested as Filter) ? (requested as Filter) : "unmatched";

  await expirePaymentRequests(business.id);

  const [
    accounts,
    imports,
    lines,
    customerBills,
    supplierBills,
    customers,
    suppliers,
    requestRows,
    unverified,
  ] = await Promise.all([
    accountOptions(business.id),
    listStatementImports(business.id, 8),
    listStatementLines(business.id, { status, limit: 40, today, withSuggestions: true }),
    openBills(business.id, "customer", today),
    openBills(business.id, "supplier", today),
    partyOptions(business.id, "customer"),
    partyOptions(business.id, "supplier"),
    listPaymentRequests(business.id, { limit: 100 }),
    listUnverifiedPayments(business.id, 100),
  ]);

  const openRequests = requestRows.filter(
    (request) => request.status === "awaiting" || request.status === "partially_paid",
  );

  const errorCode = flag(params, "error");
  const imported = flag(params, "imported");
  const duplicates = flag(params, "duplicates");
  const skipped = flag(params, "skipped");
  const recorded = flag(params, "recorded");
  const reconciled = flag(params, "reconciled");
  const ignored = flag(params, "ignored");

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("upi.import.title")}
        subtitle={t("upi.import.hint")}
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
      {!errorCode && imported !== null && (
        <p className="rounded-field border border-positive/20 bg-positive-soft px-3 py-2 text-[12px] text-positive">
          {t("upi.import.result", {
            imported,
            duplicates: duplicates ?? "0",
            skipped: skipped ?? "0",
          })}
        </p>
      )}
      {!errorCode && recorded && (
        <p className="rounded-field border border-positive/20 bg-positive-soft px-3 py-2 text-[12px] text-positive">
          {t("upi.import.recordedNotice", { ref: recorded })}
        </p>
      )}
      {!errorCode && reconciled && (
        <p className="rounded-field border border-positive/20 bg-positive-soft px-3 py-2 text-[12px] text-positive">
          {t("upi.import.reconciledNotice", { ref: reconciled })}
        </p>
      )}
      {!errorCode && ignored && (
        <p className="rounded-field border border-line bg-surface-sunken px-3 py-2 text-[12px] text-ink-soft">
          {t("upi.import.ignoredNotice")}
        </p>
      )}

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-5">
          <Panel title={t("upi.import.uploadTitle")} hint={t("upi.import.uploadHint")}>
            {canWrite ? (
              <form action={importStatementAction} className="space-y-3" encType="multipart/form-data">
                <div>
                  <label htmlFor="import-account" className="label">
                    {t("upi.import.account")}
                  </label>
                  <select id="import-account" name="accountId" className="field" required>
                    <option value="">{t("upi.import.chooseAccount")}</option>
                    {accounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="import-file" className="label">
                    {t("upi.import.file")}
                  </label>
                  <input
                    id="import-file"
                    name="file"
                    type="file"
                    accept=".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    className="field h-auto py-2 text-[12px]"
                    required
                  />
                  <p className="hint">{t("upi.import.fileHint")}</p>
                </div>
                <button type="submit" className="btn-primary h-9">
                  <Icon name="upload" className="size-4" />
                  {t("upi.import.submit")}
                </button>
              </form>
            ) : (
              <p className="text-[12px] leading-relaxed text-ink-soft">{t("auth.readOnly")}</p>
            )}

            <p className="mt-4 border-t border-line pt-3 text-[11px] leading-relaxed text-ink-faint">
              {t("upi.import.privacy")}
            </p>
          </Panel>

          <Panel title={t("upi.import.recent")} hint={t("upi.import.recentHint")} className="mt-5" flush>
            {imports.length === 0 ? (
              <p className="px-5 py-4 text-[12.5px] text-ink-faint">{t("upi.import.none")}</p>
            ) : (
              <ul className="divide-y divide-line">
                {imports.map((entry) => (
                  <li key={entry.id} className="px-5 py-3">
                    <p className="truncate text-[12.5px] font-medium text-ink">{entry.filename}</p>
                    <p className="mt-0.5 text-[11px] text-ink-faint">
                      {entry.account_name} · {entry.format.toUpperCase()} ·{" "}
                      {formatDate(entry.created_at, locale, "medium", business.timezone)}
                    </p>
                    <p className="mt-1 text-[11.5px] text-ink-soft">
                      {t("upi.import.importedCount", {
                        imported: entry.imported_count,
                        duplicates: entry.duplicate_count,
                        skipped: entry.skipped_count,
                      })}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="min-w-0 lg:col-span-7">
          <Panel
            title={t("upi.import.linesTitle")}
            hint={t("upi.import.linesHint")}
            flush
            actions={
              <div className="flex items-center gap-1 rounded-field bg-sunken p-0.5">
                {FILTERS.map((filter) => (
                  <Link
                    key={filter}
                    href={`/upi/import?status=${filter}`}
                    aria-current={status === filter ? "page" : undefined}
                    className={
                      status === filter
                        ? "rounded-[5px] bg-surface px-2 py-1 text-[11.5px] font-medium text-ink shadow-sm"
                        : "rounded-[5px] px-2 py-1 text-[11.5px] text-ink-soft hover:text-ink"
                    }
                  >
                    {t(`upi.import.filter.${filter}`)}
                  </Link>
                ))}
              </div>
            }
          >
            {lines.length === 0 ? (
              <EmptyState
                icon="upload"
                title={t("upi.import.noLines")}
                body={t("upi.import.noLinesHint")}
              />
            ) : (
              <ul className="divide-y divide-line">
                {lines.map((line) => {
                  const credit = line.direction === "credit";
                  const parties = credit ? customers : suppliers;
                  const bills = credit ? customerBills : supplierBills;
                  const expected = credit ? "money_in" : "money_out";
                  const candidates = unverified.filter(
                    (payment) => payment.type === expected && payment.amount_minor === line.amount_minor,
                  );
                  const suggestion = line.suggestions[0];

                  return (
                    <li key={line.id} className="px-5 py-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[12px] text-ink-faint">
                          {formatDate(line.value_date, locale, "short")}
                        </span>
                        <span
                          className={
                            credit
                              ? "nums text-[13px] font-medium text-positive"
                              : "nums text-[13px] font-medium text-negative"
                          }
                        >
                          {credit ? "+" : "−"}
                          {formatMoney(Number(line.amount_minor), locale)}
                        </span>
                        <Badge tone={credit ? "positive" : "neutral"}>
                          {t(credit ? "upi.import.credit" : "upi.import.debit")}
                        </Badge>
                        <Badge tone="neutral">
                          {t(`method.${line.method}` as DictKey)}
                        </Badge>
                        {line.upi_reference && (
                          <span className="font-mono text-[10.5px] text-ink-faint">
                            {line.upi_reference}
                          </span>
                        )}
                        <span className="ms-auto text-[10.5px] text-ink-faint">
                          {line.account_name}
                        </span>
                      </div>

                      <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-ink-soft">
                        {line.narration}
                      </p>
                      {line.counterparty_vpa && (
                        <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
                          {line.counterparty_vpa}
                        </p>
                      )}

                      {line.status === "matched" ? (
                        <p className="mt-1.5 text-[11.5px] text-positive">
                          {t("upi.import.matchedTo")}{" "}
                          {line.matched_transaction_id ? (
                            <Link
                              href={`/transactions/${line.matched_transaction_id}`}
                              className="underline underline-offset-2"
                            >
                              {t("upi.import.viewEntry")}
                            </Link>
                          ) : (
                            "—"
                          )}
                        </p>
                      ) : line.status === "ignored" ? (
                        <p className="mt-1.5 text-[11.5px] text-ink-faint">
                          {t("upi.import.ignoredLine")}
                        </p>
                      ) : (
                        <>
                          <p className="mt-1.5 text-[11.5px] text-ink-faint">
                            {suggestion
                              ? t("upi.import.suggested", {
                                  name: suggestion.party_name ?? suggestion.request_ref ?? "—",
                                  confidence: t(`upi.import.confidence.${suggestion.confidence}` as DictKey),
                                  reasons: suggestion.reasons
                                .map((reason) => t(`upi.reason.${reason}` as DictKey))
                                .join(" · "),
                                })
                              : t("upi.import.noSuggestion")}
                          </p>

                          {canWrite && (
                            <details className="group mt-2 rounded-field border border-line bg-paper px-3 py-2">
                              <summary className="cursor-pointer text-[12px] font-medium text-ink-soft group-open:text-ink">
                                {t("upi.import.review")}
                              </summary>

                              <form
                                action={recordStatementLineAction}
                                className="mt-3 grid gap-2.5 sm:grid-cols-2"
                              >
                                <input type="hidden" name="lineId" value={line.id} />
                                <div className="sm:col-span-2">
                                  <label className="label" htmlFor={`party-${line.id}`}>
                                    {t("upi.import.party")}
                                  </label>
                                  <select
                                    id={`party-${line.id}`}
                                    name="partyId"
                                    className="field"
                                    defaultValue={suggestion?.party_id ?? ""}
                                    required
                                  >
                                    <option value="">{t("upi.import.chooseParty")}</option>
                                    {parties.map((party) => (
                                      <option key={party.id} value={party.id}>
                                        {party.name}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div>
                                  <label className="label" htmlFor={`invoice-${line.id}`}>
                                    {t("upi.import.invoice")}
                                  </label>
                                  <select
                                    id={`invoice-${line.id}`}
                                    name="invoiceId"
                                    className="field"
                                    defaultValue={suggestion?.invoice_id ?? ""}
                                  >
                                    <option value="">{t("upi.import.noInvoice")}</option>
                                    {bills.map((bill) => (
                                      <option key={bill.id} value={bill.id}>
                                        {bill.ref} — {bill.party_name} —{" "}
                                        {formatMoney(bill.remaining_minor, locale, { decimals: false })}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div>
                                  <label className="label" htmlFor={`allocate-${line.id}`}>
                                    {t("upi.import.allocate")}
                                  </label>
                                  <input
                                    id={`allocate-${line.id}`}
                                    name="allocate"
                                    inputMode="decimal"
                                    className="field nums"
                                    defaultValue={minorToInput(
                                      suggestion?.allocate_minor && suggestion.allocate_minor > 0
                                        ? suggestion.allocate_minor
                                        : line.amount_minor,
                                    )}
                                  />
                                </div>
                                <div className="sm:col-span-2">
                                  <label className="label" htmlFor={`request-${line.id}`}>
                                    {t("upi.import.request")}
                                  </label>
                                  <select
                                    id={`request-${line.id}`}
                                    name="requestId"
                                    className="field"
                                    defaultValue={suggestion?.request_id ?? ""}
                                  >
                                    <option value="">{t("upi.import.noRequest")}</option>
                                    {openRequests.map((request) => (
                                      <option key={request.id} value={request.id}>
                                        {request.ref} —{" "}
                                        {formatMoney(
                                          Number(request.amount_minor) - Number(request.settled_minor),
                                          locale,
                                          { decimals: false },
                                        )}{" "}
                                        — {request.party_name ?? t("upi.request.noCustomer")}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                {line.counterparty_vpa && (
                                  <label className="flex items-center gap-2 text-[11.5px] text-ink-soft sm:col-span-2">
                                    <input
                                      type="checkbox"
                                      name="learnUpiId"
                                      defaultChecked
                                      className="size-4 accent-[var(--color-brand)]"
                                    />
                                    {t("upi.import.learnUpi", { vpa: line.counterparty_vpa })}
                                  </label>
                                )}
                                <div className="sm:col-span-2">
                                  <button type="submit" className="btn-primary h-9">
                                    {t("upi.import.record")}
                                  </button>
                                </div>
                              </form>

                              {candidates.length > 0 && (
                                <form
                                  action={reconcileLineAction}
                                  className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3"
                                >
                                  <input type="hidden" name="lineId" value={line.id} />
                                  <label className="min-w-[180px] flex-1 text-[11.5px] text-ink-soft">
                                    {t("upi.import.existing")}
                                    <select
                                      name="transactionId"
                                      className="field mt-1"
                                      defaultValue={suggestion?.transaction_id ?? ""}
                                    >
                                      {candidates.map((payment) => (
                                        <option key={payment.id} value={payment.id}>
                                          {payment.ref} — {payment.party_name ?? "—"} —{" "}
                                          {formatMoney(payment.amount_minor, locale, { decimals: false })}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <button type="submit" className="btn-secondary h-9">
                                    {t("upi.import.reconcile")}
                                  </button>
                                </form>
                              )}

                              <form action={ignoreStatementLineAction} className="mt-2">
                                <input type="hidden" name="lineId" value={line.id} />
                                <button type="submit" className="btn-ghost h-8 px-2 text-[11.5px]">
                                  {t("upi.import.ignore")}
                                </button>
                              </form>
                            </details>
                          )}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-faint">
            <Icon name="alert" className="mt-[1px] size-3.5 shrink-0" />
            {t("upi.import.reasonNote")}
          </p>
        </div>
      </div>
    </div>
  );
}
