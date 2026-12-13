import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icons";
import { ReverseDialog } from "@/components/reverse-dialog";
import { SaveSound } from "@/components/save-sound";
import {
  Badge,
  KeyValue,
  Notice,
  Panel,
  TypeTag,
  VerificationBadge,
} from "@/components/ui";
import { attachFileAction, verifyTransactionAction } from "@/lib/actions/transactions";
import {
  TX_META,
  VERIFICATION_STATUSES,
  VERIFIED_STATUSES,
  isCreditType,
  isEvidenceAuthority,
  type Tone,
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
import { isSoundDirection, soundFor } from "@/lib/sound";
import { getLocale, getSound } from "@/lib/workspace";
import { requireWorkspace } from "@/lib/auth/context";

/**
 * One recorded entry, in full.
 *
 * The amount and the evidence state sit together at the top, because the two
 * questions a reader has are "how much" and "how sure are we". Everything below
 * explains the entry: who and when, how it posts, what evidence exists, and who
 * changed what. An unverified entry says so in words, in its own colour, and is
 * never presented as a completed payment.
 */

function stateOf(
  status: string,
  verification: VerificationStatus,
): { tone: Tone; titleKey: DictKey; bodyKey: DictKey; icon: "alert" | "check" | "clock" | "reverse" } {
  if (status === "reversed" || verification === "reversed") {
    return {
      tone: "negative",
      titleKey: "tx.state.reversed",
      bodyKey: "tx.state.reversedBody",
      icon: "reverse",
    };
  }
  switch (verification) {
    case "successful":
    case "matched":
      return {
        tone: "positive",
        titleKey: "tx.state.verified",
        bodyKey: "tx.state.verifiedBody",
        icon: "check",
      };
    case "failed":
      return { tone: "negative", titleKey: "tx.state.failed", bodyKey: "tx.state.failedBody", icon: "alert" };
    case "pending":
      return { tone: "warning", titleKey: "tx.state.pending", bodyKey: "tx.state.pendingBody", icon: "clock" };
    case "needs_review":
    case "unmatched":
      return { tone: "warning", titleKey: "tx.state.review", bodyKey: "tx.state.reviewBody", icon: "alert" };
    case "refunded":
      return {
        tone: "info",
        titleKey: "tx.state.refunded",
        bodyKey: "tx.state.refundedBody",
        icon: "reverse",
      };
    default:
      return {
        tone: "neutral",
        titleKey: "tx.state.unverified",
        bodyKey: "tx.state.unverifiedBody",
        icon: "alert",
      };
  }
}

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
  const settlement = isCreditType(tx.type) ? await getInvoiceSettlement(business.id, tx.id) : null;
  const authority = isEvidenceAuthority(tx.verification_authority)
    ? tx.verification_authority
    : "none";

  const meta = TX_META[tx.type];
  const direction = meta?.direction ?? "neutral";
  const canEdit = tx.status === "posted" && tx.type !== "reversal";
  const attachError = typeof query.attach === "string" ? query.attach : "";
  const state = stateOf(tx.status, tx.verification_status);

  // A just-saved entry asks for its sound through the URL. The flag is checked
  // against this entry's own direction, so a link cannot make a transfer sound,
  // and it is removed in the browser before anything plays.
  const savedFlag = typeof query.saved === "string" ? query.saved : "";
  const savedSound =
    isSoundDirection(savedFlag) && soundFor(tx.type) === savedFlag ? savedFlag : null;
  // The component is rendered even when sound is off, so it can still remove the
  // flag. Only the playback itself depends on the setting.
  const soundOn = savedSound ? await getSound() : false;

  return (
    <div>
      {savedSound && (
        <SaveSound transactionId={tx.id} direction={savedSound} enabled={soundOn} />
      )}
      <Link href="/transactions" className="btn-ghost -ms-2 mb-3">
        <Icon name="arrowLeft" className="size-3.5 rtl:-scale-x-100" />
        {t("nav.activity")}
      </Link>

      {/* Amount and state ------------------------------------------------ */}
      <section className="panel mb-4 overflow-hidden">
        <div className="flex flex-col gap-4 px-5 py-5 sm:flex-row sm:items-start sm:justify-between sm:px-6">
          <div className="min-w-0">
            <p className="font-mono text-[11px] tracking-tight text-ink-faint">{tx.ref}</p>
            <h1 className="mt-1 font-display text-[27px] leading-[1.15] tracking-[-0.01em] text-ink sm:text-[31px]">
              {tx.description}
            </h1>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <TypeTag type={tx.type} locale={locale} />
              <VerificationBadge status={tx.verification_status} locale={locale} />
              {tx.status === "reversed" && tx.verification_status !== "reversed" && (
                <Badge tone="negative">{t("status.reversed")}</Badge>
              )}
              <span className="text-[11px] text-ink-faint">
                {formatDate(tx.business_date, locale, "long")} ·{" "}
                {formatTime(tx.occurred_at, locale, business.timezone)}
              </span>
            </div>
          </div>

          <div className="shrink-0 sm:text-end">
            <p
              className={cn(
                "money text-[32px] leading-none sm:text-[36px]",
                direction === "in" && "text-positive",
                direction === "out" && "text-negative",
                direction === "neutral" && "text-ink",
                tx.status === "reversed" && "text-ink-faint",
              )}
            >
              {direction === "in" ? "+" : direction === "out" ? "−" : ""}
              {formatMoney(tx.amount_minor, locale)}
            </p>
            <p className="mt-1.5 text-[10.5px] tracking-wide text-ink-faint">{tx.currency}</p>
            {tx.party_name && tx.party_id && (
              <Link
                href={`/${tx.party_kind === "supplier" ? "suppliers" : "customers"}/${tx.party_id}`}
                className="mt-2 inline-flex items-center gap-1.5 text-[12px] font-medium text-brand underline-offset-2 hover:underline"
              >
                <Icon name="customers" className="size-3.5" />
                {tx.party_name}
              </Link>
            )}
          </div>
        </div>

        <div className="border-t border-line px-5 py-3 sm:px-6">
          <Notice tone={state.tone} title={t(state.titleKey)} icon={state.icon}>
            {t(state.bodyKey)}
          </Notice>
        </div>
      </section>

      {tx.status === "reversed" && (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-field border border-negative/20 bg-negative-soft px-4 py-3 text-[12px] text-negative">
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
        <div className="mb-4 flex flex-wrap items-center gap-x-2 rounded-field border border-line bg-surface px-4 py-3 text-[12px] text-ink-soft">
          <Icon name="reverse" className="size-4 shrink-0 text-ink-faint" />
          {t("tx.reverses")}
          <Link
            href={`/transactions/${tx.reverses_id}`}
            className="font-mono text-[11px] font-medium text-brand underline underline-offset-2"
          >
            {tx.reverses_ref}
          </Link>
        </div>
      )}

      <div className="grid gap-4">
        <div className="min-w-0 space-y-4">
          {/* Identity ---------------------------------------------------- */}
          <Panel title={t("tx.what")} hint={t("tx.whatHint")}>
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
                        label: t("tx.person"),
                        value: tx.party_name,
                        href: `/${tx.party_kind === "supplier" ? "suppliers" : "customers"}/${tx.party_id}`,
                      },
                    ]
                  : [{ label: t("tx.person"), value: t("tx.noPerson") }]),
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
                  ? [{ label: t("form.method"), value: t(`method.${tx.method}` as DictKey) }]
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
              ]}
            />

            {tx.notes && (
              <div className="mt-3 border-t border-line pt-3">
                <p className="text-[11px] text-ink-faint">{t("tx.notes")}</p>
                <p className="mt-1 whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-soft">
                  {tx.notes}
                </p>
              </div>
            )}
          </Panel>

          {/* Postings ---------------------------------------------------- */}
          <Panel title={t("tx.postings")} hint={t("tx.postingsHint")} flush>
            <ul className="divide-y divide-line">
              {lines.map((line) => (
                <li key={line.id} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-[13px] text-ink">{line.ledger_name}</span>
                    <span
                      className={cn(
                        "money shrink-0 whitespace-nowrap text-[12.5px] font-medium",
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
                    <span className="shrink-0 text-[9.5px] uppercase tracking-wide text-ink-faint">
                      {line.debit_minor ? t("tx.debit") : t("tx.credit")}
                    </span>
                  </div>
                </li>
              ))}
              <li className="bg-paper/70 px-4 py-2.5">
                <p className="text-[9.5px] uppercase tracking-wide text-ink-faint">{t("tx.total")}</p>
                <p className="mt-0.5 flex flex-wrap gap-x-4 text-[12px] text-ink">
                  <span>
                    {t("tx.debit")} <span className="money">{formatMoney(debitTotal, locale)}</span>
                  </span>
                  <span>
                    {t("tx.credit")} <span className="money">{formatMoney(creditTotal, locale)}</span>
                  </span>
                </p>
              </li>
            </ul>
            <div className="border-t border-line px-4 py-2.5">
              <Badge tone={balanced ? "positive" : "negative"} dot>
                {balanced ? t("tx.balanced") : t("tx.unbalanced")}
              </Badge>
            </div>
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

        <div className="min-w-0 space-y-4">
          {/* Evidence and verification ----------------------------------- */}
          <Panel title={t("tx.evidence")} hint={t("tx.evidenceHint")}>
            <div className="flex flex-wrap items-center gap-2">
              <VerificationBadge status={tx.verification_status} locale={locale} />
              <span className="text-[12px] text-ink-soft">
                {t(`source.${tx.verification_source}` as DictKey)}
              </span>
              <span className="rounded-full border border-line bg-paper px-2 py-[2px] text-[10px] text-ink-soft">
                {t(`authority.${authority}` as DictKey)}
              </span>
            </div>

            <dl className="mt-3 divide-y divide-line border-y border-line">
              <div className="flex items-baseline justify-between gap-3 py-2">
                <dt className="text-[11.5px] text-ink-faint">{t("tx.reconciliation")}</dt>
                <dd className="text-end text-[12px] text-ink">
                  {t(`authority.${authority}` as DictKey)}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2">
                <dt className="text-[11.5px] text-ink-faint">{t("tx.sourceRef")}</dt>
                <dd className="min-w-0 truncate text-end font-mono text-[11px] text-ink">
                  {tx.evidence_ref ?? "—"}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2">
                <dt className="text-[11.5px] text-ink-faint">{t("tx.meta.updated")}</dt>
                <dd className="text-end text-[11.5px] text-ink">
                  {formatDate(tx.updated_at, locale, "medium", business.timezone)}{" "}
                  {formatTime(tx.updated_at, locale, business.timezone)}
                </dd>
              </div>
            </dl>

            <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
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
                    <span className="text-[10px] text-ink-faint">
                      {t(`authority.${row.authority}` as DictKey)}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <details className="mt-3 border-t border-line pt-3">
              <summary className="flex min-h-[36px] cursor-pointer list-none items-center gap-1.5 text-[12px] font-medium text-brand [&::-webkit-details-marker]:hidden">
                <Icon name="edit" className="size-3.5" />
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
                    className="field h-10"
                  >
                    {VERIFICATION_STATUSES.map((status) => (
                      <option
                        key={status}
                        value={status}
                        disabled={VERIFIED_STATUSES.includes(status) && authority !== "authoritative"}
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
                    className="field h-10"
                  >
                    {(["manual_entry", "upi_reference", "bank_statement", "payment_screenshot", "whatsapp_message", "bank_sms", "other"] as const).map(
                      (source) => (
                        <option key={source} value={source}>
                          {t(`source.${source}`)}
                        </option>
                      ),
                    )}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="evidenceRef" className="label">
                    {t("tx.sourceRef")}
                  </label>
                  <input id="evidenceRef" name="evidenceRef" defaultValue={tx.evidence_ref ?? ""} className="field h-10" />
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

          {/* Settlement -------------------------------------------------- */}
          {isCreditType(tx.type) && settlement && (
            <Panel title={t("tx.settled")} hint={t("party.billsHint")}>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-[10.5px] text-ink-faint">{t("tx.settled")}</p>
                  <p className="money mt-0.5 text-[16px] text-positive">
                    {formatMoney(settlement.allocatedMinor, locale)}
                  </p>
                </div>
                <div>
                  <p className="text-[10.5px] text-ink-faint">{t("tx.remaining")}</p>
                  <p
                    className={cn(
                      "money mt-0.5 text-[16px]",
                      settlement.remainingMinor > 0 ? "text-accent-ink" : "text-positive",
                    )}
                  >
                    {formatMoney(settlement.remainingMinor, locale)}
                  </p>
                </div>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunken">
                <div
                  className="h-full rounded-full bg-positive/70"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(
                        (settlement.allocatedMinor /
                          Math.max(Number(settlement.invoice.amount_minor), 1)) *
                          100,
                      ),
                    )}%`,
                  }}
                />
              </div>
              {settlement.invoice.due_date && (
                <p className="mt-2 flex items-center gap-1.5 text-[11px] text-ink-faint">
                  <Icon name="clock" className="size-3.5" />
                  {t("form.dueDate")}: {formatDate(settlement.invoice.due_date, locale, "medium")}
                </p>
              )}
            </Panel>
          )}

          {/* Audit ------------------------------------------------------- */}
          <Panel title={t("tx.history")} hint={t("tx.historyHint")}>
            <ol className="space-y-3">
              {audit.map((event) => (
                <li key={event.id} className="flex gap-2.5">
                  <span className="mt-[6px] size-1.5 shrink-0 rounded-full bg-line-strong" />
                  <div className="min-w-0">
                    <p className="text-[12px] text-ink">{t(`audit.${event.action}` as DictKey)}</p>
                    <p className="mt-0.5 text-[10.5px] text-ink-faint">
                      {event.actor_name} · {formatDate(event.created_at, locale, "medium")}{" "}
                      {formatTime(event.created_at, locale, business.timezone)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
            <p className="mt-3 border-t border-line pt-2.5 text-[10.5px] leading-relaxed text-ink-faint">
              {t("tx.meta.createdBy")}: {tx.created_by_name ?? "—"} ·{" "}
              {formatDate(tx.created_at, locale, "medium", business.timezone)}
            </p>
          </Panel>

          <Panel title={t("action.edit")}>
            <div className="flex flex-wrap gap-2">
              {canEdit ? (
                <>
                  <Link href={`/transactions/${tx.id}/edit`} className="btn-secondary h-9">
                    <Icon name="edit" className="size-4" />
                    {t("action.edit")}
                  </Link>
                  <ReverseDialog id={tx.id} reference={tx.ref} locale={locale} />
                </>
              ) : (
                <p className="text-[12px] text-ink-faint">
                  {tx.type === "reversal" ? t("tx.reverses") : t("status.reversed")}
                </p>
              )}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
