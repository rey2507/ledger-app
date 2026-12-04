import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icons";
import { ReverseDialog } from "@/components/reverse-dialog";
import { Badge, KeyValue, Panel, TypeTag, VerificationBadge } from "@/components/ui";
import { attachFileAction, verifyTransactionAction } from "@/lib/actions/transactions";
import {
  AUTHORITY_LABELS,
  METHOD_LABELS,
  SOURCE_LABELS,
  TX_META,
  VERIFICATION_META,
  VERIFICATION_SOURCES,
  VERIFICATION_STATUSES,
  VERIFIED_STATUSES,
  isCreditType,
  isEvidenceAuthority,
  type PaymentMethod,
  type VerificationSource,
  type VerificationStatus,
} from "@/lib/domain";
import { cn, formatBytes } from "@/lib/format";
import { formatDate, formatTime, getTranslator, type DictKey } from "@/lib/i18n";
import { entryBalances } from "@/lib/ledger";
import { formatMoney } from "@/lib/money";
import { getInvoiceSettlement } from "@/lib/queries/outstanding";
import {
  getAttachments,
  getAuditTrail,
  getLines,
  getTransaction,
} from "@/lib/queries/transactions";
import { getEvidence } from "@/lib/verification";
import { getLocale } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";

export default async function TransactionDetailPage({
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
  const { business } = await requireWorkspace();

  // Scoped by the session's business: another tenant's id is a 404, not a view.
  const tx = await getTransaction(business.id, id);
  if (!tx) notFound();

  const lines = await getLines(business.id, tx.id);
  const balanced = entryBalances(lines);
  const debitTotal = lines.reduce((sum, line) => sum + Number(line.debit_minor), 0);
  const creditTotal = lines.reduce((sum, line) => sum + Number(line.credit_minor), 0);
  const attachments = await getAttachments(business.id, tx.id);
  const audit = await getAuditTrail(business.id, tx.id);
  const evidence = await getEvidence(business.id, tx.id);
  const settlement = isCreditType(tx.type)
    ? await getInvoiceSettlement(business.id, tx.id)
    : null;
  const authority = isEvidenceAuthority(tx.verification_authority)
    ? tx.verification_authority
    : "none";

  const meta = TX_META[tx.type];
  const direction = meta?.direction ?? "neutral";
  const canEdit = tx.status === "posted" && tx.type !== "reversal";
  const attachError = typeof query.attach === "string" ? query.attach : "";
  const verification = VERIFICATION_META[tx.verification_status];

  return (
    <div className="mx-auto max-w-[1100px]">
      <Link href="/transactions" className="btn-ghost -ms-2 mb-3">
        <Icon name="arrowLeft" className="size-3.5 rtl:-scale-x-100" />
        {t("tx.title")}
      </Link>

      <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="font-mono text-[11.5px] tracking-tight text-ink-faint">{tx.ref}</p>
          <h1 className="mt-1 font-display text-[30px] leading-[1.15] text-ink sm:text-[34px]">
            {tx.description}
          </h1>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <TypeTag type={tx.type} locale={locale} />
            {!(tx.status === "reversed" && tx.verification_status === "reversed") && (
              <Badge tone={tx.status === "reversed" ? "negative" : "neutral"}>
                {t(`status.${tx.status}` as DictKey)}
              </Badge>
            )}
            <VerificationBadge status={tx.verification_status} locale={locale} />
            <span className="text-[11.5px] text-ink-faint">
              {formatDate(tx.business_date, locale, "long")} · {formatTime(tx.occurred_at, locale, business.timezone)}
            </span>
          </div>
        </div>
        <div className="text-end">
          <p
            className={cn(
              "nums font-display text-[34px] leading-none",
              direction === "in" && "text-positive",
              direction === "out" && "text-negative",
              direction === "neutral" && "text-ink",
            )}
          >
            {direction === "in" ? "+" : direction === "out" ? "−" : ""}
            {formatMoney(tx.amount_minor, locale)}
          </p>
          <p className="mt-1 text-[10.5px] tracking-wide text-ink-faint">{tx.currency}</p>
        </div>
      </header>

      {tx.status === "reversed" && (
        <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-panel border border-negative/20 bg-negative-soft px-4 py-3 text-[12.5px] text-negative">
          <Icon name="reverse" className="size-4 shrink-0" />
          <span>{t("tx.reversedNotice", { date: formatDate(tx.updated_at, locale, "long") })}</span>
          {tx.reversal_ref && tx.reversed_by_id && (
            <Link
              href={`/transactions/${tx.reversed_by_id}`}
              className="font-medium underline underline-offset-2"
            >
              {tx.reversal_ref}
            </Link>
          )}
        </div>
      )}

      {tx.type === "reversal" && tx.reverses_ref && tx.reverses_id && (
        <div className="mb-5 flex flex-wrap items-center gap-x-2 rounded-panel border border-line bg-surface px-4 py-3 text-[12.5px] text-ink-soft">
          <Icon name="reverse" className="size-4 shrink-0 text-ink-faint" />
          {t("tx.reverses")}
          <Link
            href={`/transactions/${tx.reverses_id}`}
            className="font-mono text-[11.5px] font-medium text-brand underline underline-offset-2"
          >
            {tx.reverses_ref}
          </Link>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="min-w-0 space-y-5 lg:col-span-7">
          <Panel title={t("tx.postings")} hint={t("tx.postingsHint")} flush>
            <ul className="divide-y divide-line md:hidden">
              {lines.map((line) => (
                <li key={line.id} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-[13px] text-ink">{line.ledger_name}</span>
                    <span
                      className={cn(
                        "nums shrink-0 whitespace-nowrap text-[12.5px] font-medium",
                        line.debit_minor ? "text-ink" : "text-positive",
                      )}
                    >
                      {line.debit_minor
                        ? formatMoney(line.debit_minor, locale)
                        : formatMoney(line.credit_minor, locale)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-[11px] text-ink-faint">{line.memo}</span>
                    <span className="shrink-0 text-[10.5px] uppercase tracking-wide text-ink-faint">
                      {line.debit_minor ? t("tx.debit") : t("tx.credit")}
                    </span>
                  </div>
                </li>
              ))}
              <li className="bg-paper/70 px-4 py-2.5">
                <p className="text-[10.5px] uppercase tracking-wide text-ink-faint">{t("tx.total")}</p>
                <p className="mt-0.5 flex flex-wrap gap-x-4 text-[12px] text-ink">
                  <span>
                    {t("tx.debit")} <span className="nums">{formatMoney(debitTotal, locale)}</span>
                  </span>
                  <span>
                    {t("tx.credit")} <span className="nums">{formatMoney(creditTotal, locale)}</span>
                  </span>
                </p>
              </li>
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="rule-table min-w-[440px]">
                <thead>
                  <tr>
                    <th scope="col">{t("tx.column.details")}</th>
                    <th scope="col" className="w-[140px] text-end">
                      {t("tx.debit")}
                    </th>
                    <th scope="col" className="w-[140px] text-end">
                      {t("tx.credit")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => (
                    <tr key={line.id}>
                      <td>
                        <span className="block text-[13px] text-ink">{line.ledger_name}</span>
                        {line.memo && (
                          <span className="mt-0.5 block text-[11px] text-ink-faint">{line.memo}</span>
                        )}
                      </td>
                      <td className="nums text-end text-[13px]">
                        {line.debit_minor ? formatMoney(line.debit_minor, locale) : ""}
                      </td>
                      <td className="nums text-end text-[13px]">
                        {line.credit_minor ? formatMoney(line.credit_minor, locale) : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-paper/70">
                    <td className="px-4 py-2.5 text-[12px] font-medium text-ink-soft">{t("tx.total")}</td>
                    <td className="nums px-4 py-2.5 text-end text-[12.5px] font-medium">
                      {formatMoney(debitTotal, locale)}
                    </td>
                    <td className="nums px-4 py-2.5 text-end text-[12.5px] font-medium">
                      {formatMoney(creditTotal, locale)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="border-t border-line px-4 py-2.5">
              <Badge tone={balanced ? "positive" : "negative"} dot>
                {balanced ? t("tx.balanced") : t("tx.unbalanced")}
              </Badge>
            </div>
          </Panel>

          <Panel title={t("tx.evidence")} hint={t("tx.evidenceHint")}>
            <div className="flex flex-wrap items-center gap-2">
              <VerificationBadge status={tx.verification_status} locale={locale} />
              <span className="text-[12px] text-ink-soft">
                {t(`source.${tx.verification_source}` as DictKey)}
              </span>
              <span className="rounded-full border border-line bg-paper px-2 py-[2px] text-[10.5px] text-ink-soft">
                {t(`authority.${authority}` as DictKey)}
              </span>
            </div>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-faint">{verification?.description}</p>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-faint">
              {t(`authority.${authority}.hint` as DictKey)}
            </p>

            {evidence.length > 0 && (
              <ul className="mt-3 divide-y divide-line border-t border-line">
                {evidence.map((row) => (
                  <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                    <span className="text-[12px] text-ink">
                      {t(`source.${row.evidence_type}` as DictKey)}
                      {row.reference ? ` · ${row.reference}` : ""}
                    </span>
                    <span className="text-[10.5px] text-ink-faint">
                      {t(`authority.${row.authority}` as DictKey)}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-3">
              <KeyValue
                items={[
                  { label: t("tx.sourceRef"), value: tx.evidence_ref ?? "—" },
                  {
                    label: t("tx.meta.updated"),
                    value: `${formatDate(tx.updated_at, locale, "medium", business.timezone)} ${formatTime(tx.updated_at, locale, business.timezone)}`,
                  },
                ]}
              />
            </div>

            <details className="mt-2 border-t border-line pt-3">
              <summary className="cursor-pointer list-none text-[12px] font-medium text-brand [&::-webkit-details-marker]:hidden">
                {t("action.verify")}
              </summary>
              <form action={verifyTransactionAction} className="mt-3 grid gap-3 sm:grid-cols-2">
                <input type="hidden" name="id" value={tx.id} />
                <div>
                  <label htmlFor="verificationStatus" className="label">
                    {t("tx.verifyTitle")}
                  </label>
                  <select
                    id="verificationStatus"
                    name="verificationStatus"
                    defaultValue={tx.verification_status}
                    className="field h-9"
                  >
                    {VERIFICATION_STATUSES.map((status) => (
                      <option
                        key={status}
                        value={status}
                        disabled={
                          VERIFIED_STATUSES.includes(status) && authority !== "authoritative"
                        }
                      >
                        {t(`verify.${status}` as DictKey)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="verificationSource" className="label">
                    {t("tx.source")}
                  </label>
                  <select
                    id="verificationSource"
                    name="verificationSource"
                    defaultValue={tx.verification_source}
                    className="field h-9"
                  >
                    {VERIFICATION_SOURCES.map((source) => (
                      <option key={source} value={source}>
                        {t(`source.${source}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="evidenceRef" className="label">
                    {t("tx.sourceRef")}
                  </label>
                  <input
                    id="evidenceRef"
                    name="evidenceRef"
                    defaultValue={tx.evidence_ref ?? ""}
                    className="field h-9"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="note" className="label">
                    {t("tx.verificationNote")}
                  </label>
                  <textarea id="note" name="note" rows={2} className="field resize-y" />
                </div>
                <p className="text-[11px] leading-relaxed text-ink-faint sm:col-span-2">
                  {t("tx.verifyClaimNote")}
                </p>
                <div className="sm:col-span-2">
                  <button type="submit" className="btn-primary h-9">
                    {t("action.saveChanges")}
                  </button>
                </div>
              </form>
            </details>
          </Panel>

          <Panel title={t("tx.attachments")} hint={t("attach.hint")}>
            {attachError && (
              <p className="mb-3 rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative">
                {t(`attach.${attachError}` as DictKey)}
              </p>
            )}
            {attachments.length === 0 ? (
              <p className="text-[12.5px] text-ink-faint">{t("tx.noAttachments")}</p>
            ) : (
              <ul className="divide-y divide-line">
                {attachments.map((file) => (
                  <li key={file.id} className="flex items-center justify-between gap-3 py-2">
                    <a
                      href={`/api/attachments/${file.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="flex min-w-0 items-center gap-2 text-[12.5px] text-ink hover:underline"
                    >
                      <Icon name="file" className="size-4 shrink-0 text-ink-faint" />
                      <span className="truncate">{file.filename}</span>
                    </a>
                    <span className="shrink-0 text-[11px] text-ink-faint">
                      {formatBytes(file.size_bytes)}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <form
              action={attachFileAction}
              encType="multipart/form-data"
              className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3"
            >
              <input type="hidden" name="id" value={tx.id} />
              <div className="min-w-[180px] flex-1">
                <label htmlFor="file" className="sr-only">
                  {t("tx.attachments")}
                </label>
                <input
                  id="file"
                  type="file"
                  name="file"
                  accept="image/png,image/jpeg,image/webp,application/pdf"
                  className="field h-9 py-1.5 text-[12px] file:me-2 file:rounded file:border-0 file:bg-sunken file:px-2 file:py-0.5 file:text-[11px] file:text-ink-soft"
                />
              </div>
              <button type="submit" className="btn-secondary h-9">
                <Icon name="upload" className="size-3.5" />
                {t("action.attach")}
              </button>
            </form>
            <p className="hint">{t("attach.types")}</p>
          </Panel>
        </div>

        <div className="min-w-0 space-y-5 lg:col-span-5">
          <Panel title={t("tx.detail")}>
            <KeyValue
              items={[
                {
                  label: t("tx.column.date"),
                  value: `${formatDate(tx.business_date, locale, "medium")} · ${formatTime(tx.occurred_at, locale, business.timezone)}`,
                },
                { label: t("tx.column.type"), value: meta ? t(`type.${tx.type}`) : tx.type },
                ...(tx.party_name && tx.party_id
                  ? [
                      {
                        label: tx.party_kind === "supplier" ? t("form.supplier") : t("form.party"),
                        value: tx.party_name,
                        href: `/${tx.party_kind === "supplier" ? "suppliers" : "customers"}/${tx.party_id}`,
                      },
                    ]
                  : []),
                ...(tx.category_name
                  ? [{ label: t("form.category"), value: tx.category_name }]
                  : []),
                ...(tx.type === "transfer"
                  ? [
                      {
                        label: t("form.fromAccount"),
                        value: tx.account_name ?? "—",
                        href: tx.account_id ? `/accounts/${tx.account_id}` : undefined,
                      },
                      {
                        label: t("form.toAccount"),
                        value: tx.counter_account_name ?? "—",
                        href: tx.counter_account_id ? `/accounts/${tx.counter_account_id}` : undefined,
                      },
                    ]
                  : tx.account_name
                    ? [
                        {
                          label: t("form.account"),
                          value: tx.account_name,
                          href: tx.account_id ? `/accounts/${tx.account_id}` : undefined,
                        },
                      ]
                    : []),
                ...(tx.method
                  ? [
                      {
                        label: t("form.method"),
                        value: t(`method.${tx.method}` as DictKey),
                      },
                    ]
                  : []),
                { label: t("tx.reference"), value: tx.reference_no ?? "—" },
                ...(isCreditType(tx.type) && settlement
                  ? [
                      { label: t("form.dueDate"), value: settlement.invoice.due_date ?? "—" },
                      {
                        label: t("tx.settled"),
                        value: formatMoney(settlement.allocatedMinor, locale),
                      },
                      {
                        label: t("tx.remaining"),
                        value: formatMoney(settlement.remainingMinor, locale),
                      },
                    ]
                  : []),
                { label: t("tx.meta.createdBy"), value: tx.created_by_name ?? "—" },
                {
                  label: t("tx.meta.created"),
                  value: `${formatDate(tx.created_at, locale, "medium", business.timezone)} ${formatTime(tx.created_at, locale, business.timezone)}`,
                },
              ]}
            />

            <div className="mt-3 border-t border-line pt-3">
              <p className="text-[11px] text-ink-faint">{t("tx.notes")}</p>
              <p className="mt-1 whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-soft">
                {tx.notes || t("tx.noNotes")}
              </p>
            </div>
          </Panel>

          <Panel title={t("action.edit")}>
            <div className="flex flex-wrap gap-2">
              {canEdit && (
                <>
                  <Link href={`/transactions/${tx.id}/edit`} className="btn-secondary h-9">
                    <Icon name="edit" className="size-4" />
                    {t("action.edit")}
                  </Link>
                  <ReverseDialog id={tx.id} reference={tx.ref} locale={locale} />
                </>
              )}
              {!canEdit && (
                <p className="text-[12.5px] text-ink-faint">
                  {tx.type === "reversal" ? t("tx.reverses") : t("status.reversed")}
                </p>
              )}
            </div>
          </Panel>

          <Panel title={t("tx.history")} hint={t("tx.historyHint")}>
            <ol className="space-y-3">
              {audit.map((event) => (
                <li key={event.id} className="flex gap-2.5">
                  <span className="mt-[6px] size-1.5 shrink-0 rounded-full bg-line-strong" />
                  <div className="min-w-0">
                    <p className="text-[12.5px] text-ink">
                      {t(`audit.${event.action}` as DictKey)}
                    </p>
                    <p className="mt-0.5 text-[11px] text-ink-faint">
                      {event.actor_name} · {formatDate(event.created_at, locale, "medium")}{" "}
                      {formatTime(event.created_at, locale, business.timezone)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </Panel>
        </div>
      </div>
    </div>
  );
}
