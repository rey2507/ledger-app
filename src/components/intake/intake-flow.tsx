"use client";

import Link from "next/link";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import {
  confirmIntakeAction,
  readIntakeAction,
  type IntakeActionState,
  type IntakeDocumentMeta,
  type IntakeReadState,
} from "@/lib/actions/intake";
import { EDITABLE_TX_TYPES, type EditableTxType } from "@/lib/domain";
import { cn } from "@/lib/format";
import { formatDate, getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import { languageByCode } from "@/lib/i18n/languages";
import { formatMoney, minorToInput, parseAmount } from "@/lib/money";
import type { PreparedIntake } from "@/lib/intake/prepare";
import { draftPending, type FieldOrigin, type PlanNote } from "@/lib/intake/plan";
import type { RecentEntry } from "@/lib/queries/recent";
import { Icon, type IconName } from "@/components/icons";
import { DocumentSource } from "./document-source";
import { OcrFailure, readPageImages, type OcrProgress } from "./ocr-client";
import { VoiceSource } from "./voice-source";

const CASH_TYPES: EditableTxType[] = EDITABLE_TX_TYPES.filter((type) => type !== "transfer");

interface Option {
  id: string;
  name: string;
}

const INITIAL_ACTION: IntakeActionState = { status: "idle" };

const TABS: { source: "document" | "whatsapp" | "voice" | "text" | "recent"; icon: IconName }[] = [
  { source: "document", icon: "file" },
  { source: "whatsapp", icon: "whatsapp" },
  { source: "voice", icon: "mic" },
  { source: "text", icon: "edit" },
  { source: "recent", icon: "clock" },
];

/**
 * Automatic acquisition, in one screen.
 *
 * The sources are not separate workflows: a document, a conversation, a spoken
 * sentence and typed text all produce the same prepared drafts, and every draft
 * is confirmed through the same posting engine. Manual entry stays one link
 * away, at the end, instead of being the first thing asked for.
 */
export function IntakeFlow({
  locale,
  initialText,
  initialDrafts,
  accounts,
  customers,
  suppliers,
  categories,
  recent,
  languages,
  initialTab,
  initialItemId,
}: {
  locale: Locale;
  initialText: string;
  /** The review item this draft was opened from, if any. */
  initialItemId?: string;
  initialDrafts: PreparedIntake[];
  accounts: Option[];
  customers: Option[];
  suppliers: Option[];
  categories: { id: string; name: string; kind: "income" | "expense" }[];
  recent: RecentEntry[];
  languages: string[];
  /** Deep link from the overview: open on the source the person chose. */
  initialTab?: (typeof TABS)[number]["source"];
}) {
  const t = getTranslator(locale);
  const [state, readAction, reading] = useActionState(readIntakeAction, {
    status: "idle",
    text: initialText,
    drafts: initialDrafts,
    document: null,
    source: initialText ? "text" : "document",
  } satisfies IntakeReadState);

  const [tab, setTab] = useState<(typeof TABS)[number]["source"]>(
    initialText.trim() ? "text" : (initialTab ?? "document"),
  );
  // The item travels with every read and with the confirm, so a re-read of the
  // text cannot drop the structure the item supplied.
  const itemId = initialItemId ?? "";

  const text = state.text || initialText;
  const drafts = state.drafts;

  // The amount on screen belongs to the screen, not to one card. The summary
  // above the cards, the card header and the field that is posted all read this
  // one value, so taking a suggestion cannot leave the summary behind.
  const [amountDrafts, setAmountDrafts] = useState<Record<number, string>>({});
  const amountOf = (draft: PreparedIntake) =>
    amountDrafts[draft.candidate.index] ??
    (draft.plan.amountMinor !== null ? minorToInput(draft.plan.amountMinor) : "");
  const setAmountOf = (index: number, value: string) =>
    setAmountDrafts((current) => ({ ...current, [index]: value }));

  const counted = drafts.filter((draft) => draft.plan.status !== "skipped");
  const unanswered = counted.filter((draft) =>
    draftPending(draft.plan, amountMinorOf(amountOf(draft))),
  );
  const ready = counted.length - unanswered.length;
  const needsAnswers = unanswered.length;
  const skipped = drafts.length - counted.length;

  // A scanned PDF comes back as page pictures. They are read here, one page at
  // a time, and the reading goes back through the same action keyed to the
  // document already registered — never through a second pipeline.
  const [ocr, setOcr] = useState<OcrProgress | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const scannedPages = state.document?.ocrPages;
  const scannedId = state.document?.id;

  useEffect(() => {
    if (!scannedPages || scannedPages.length === 0 || !scannedId) return;
    let cancelled = false;
    setOcrError(null);

    (async () => {
      try {
        const reading = await readPageImages(scannedPages, languages, (update) => {
          if (!cancelled) setOcr(update);
        });
        if (cancelled) return;
        const form = new FormData();
        form.set("source", "document");
        if (itemId) form.set("itemId", itemId);
        form.set("documentId", scannedId);
        form.set("ocrFromPdf", "1");
        form.set("ocrText", reading.text.slice(0, 20_000));
        form.set("ocrConfidence", String(Math.round(reading.confidence)));
        readAction(form);
      } catch (error) {
        if (!cancelled) {
          setOcrError(error instanceof OcrFailure ? error.reason : "unknown");
        }
      } finally {
        if (!cancelled) setOcr(null);
      }
    })();

    return () => {
      cancelled = true;
    };
    // The array is stable for one action result; progress updates must not
    // restart the recognition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scannedId, scannedPages]);

  const submitVoice = (spoken: string) => {
    const form = new FormData();
    form.set("source", "voice");
    if (itemId) form.set("itemId", itemId);
    form.set("text", spoken);
    readAction(form);
  };

  return (
    <div className="space-y-5">
      <section className="panel overflow-hidden">
        <div className="border-b border-line px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-[15px] font-medium tracking-[-0.005em] text-ink">
                {t("intake.choose.title")}
              </h2>
            </div>
            <span className="rounded-full border border-line bg-paper px-2.5 py-1 text-[10px] font-medium text-ink-soft">
              {t("intake.choose.private")}
            </span>
          </div>

        </div>

        <div
          role="tablist"
          aria-label={t("intake.choose.title")}
          className="grid grid-cols-2 gap-2 border-b border-line bg-paper/40 p-3 sm:grid-cols-5 sm:px-4"
        >
          {TABS.map((entry) => (
            <button
              key={entry.source}
              type="button"
              role="tab"
              aria-selected={tab === entry.source}
              onClick={() => setTab(entry.source)}
              className={cn(
                "flex min-h-[66px] flex-col items-start justify-between gap-1.5 rounded-xl border px-3 py-2.5 text-start transition-colors",
                tab === entry.source
                  ? "border-brand/40 bg-brand-soft text-brand shadow-sm"
                  : "border-line bg-surface text-ink-soft hover:border-line-strong hover:text-ink",
                entry.source === "recent" && "col-span-2 sm:col-span-1",
              )}
            >
              <Icon name={entry.icon} className="size-[17px]" />
              <span className="min-w-0">
                <span className="block truncate text-[11.5px] font-medium">
                  {t(`intake.tab.${entry.source}` as DictKey)}
                </span>
                <span
                  className={cn(
                    "mt-0.5 block text-[9.5px] leading-tight",
                    tab === entry.source ? "text-brand" : "text-ink-faint",
                  )}
                >
                  {t(`intake.tile.${entry.source}` as DictKey)}
                </span>
              </span>
            </button>
          ))}
        </div>

        <div role="tabpanel" aria-label={t(`intake.tab.${tab}` as DictKey)} className="px-4 py-4 sm:px-6">
          {tab === "document" && (
            <DocumentSource
              locale={locale}
              mode="document"
              pending={reading}
              languages={languages}
              onRead={(form) => readAction(form)}
            />
          )}

          {tab === "whatsapp" && (
            <DocumentSource
              locale={locale}
              mode="chat"
              pending={reading}
              languages={languages}
              onRead={(form) => readAction(form)}
            />
          )}

          {tab === "voice" && (
            <VoiceSource
              locale={locale}
              languages={languages}
              pending={reading}
              onRead={submitVoice}
            />
          )}

          {tab === "text" && (
            <form action={readAction} className="space-y-3">
              <input type="hidden" name="source" value="text" />
              {itemId && <input type="hidden" name="itemId" value={itemId} />}
              <div>
                <label htmlFor="intake-text" className="label">
                  {t("intake.capture.label")}
                </label>
                <textarea
                  id="intake-text"
                  name="text"
                  rows={4}
                  maxLength={20_000}
                  defaultValue={text}
                  placeholder={t("intake.capture.placeholder")}
                  className="field resize-y text-[13.5px] leading-relaxed"
                  autoComplete="off"
                />
                <p className="hint">{t("intake.capture.hint")}</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button type="submit" disabled={reading} className="btn-primary h-10 min-w-[132px]">
                  <Icon name="search" className="size-4" />
                  {reading ? t("intake.capture.reading") : t("intake.capture.submit")}
                </button>
                <p className="max-w-[40ch] text-[11px] leading-relaxed text-ink-faint">
                  {t("intake.capture.examples")}
                </p>
              </div>
            </form>
          )}

          {tab === "recent" && (
            <div className="space-y-2">
              <p className="text-[11.5px] leading-relaxed text-ink-soft">{t("intake.recent.hint")}</p>
              {recent.length === 0 ? (
                <p className="text-[12px] text-ink-faint">{t("intake.recent.none")}</p>
              ) : (
                <ul className="divide-y divide-line rounded-field border border-line">
                  {recent.map((entry) => (
                    <li key={entry.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] text-ink">
                          {entry.description || entry.partyName || t(`type.${entry.type}` as DictKey)}
                        </span>
                        <span className="block text-[11px] text-ink-faint">
                          {[
                            entry.partyName,
                            formatMoney(entry.amountMinor, locale),
                            formatDate(entry.date, locale, "short"),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                      <Link
                        href={`/transactions/new?${new URLSearchParams({
                          type: entry.type,
                          amount: (entry.amountMinor / 100).toFixed(2),
                          ...(entry.partyId ? { partyId: entry.partyId } : {}),
                          ...(entry.description ? { description: entry.description.slice(0, 80) } : {}),
                        }).toString()}`}
                        className="btn-secondary h-8 text-[12px]"
                      >
                        {t("intake.recent.use")}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              <p className="pt-1">
                <Link href="/transactions/new" className="text-[12px] text-ink-soft underline-offset-4 hover:underline">
                  {t("intake.capture.manual")}
                </Link>
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line bg-paper/50 px-5 py-3 text-[11.5px] sm:px-6">
          <Link href="/transactions/new" className="text-ink-soft underline-offset-4 hover:underline">
            {t("intake.capture.manual")}
          </Link>
          <span aria-hidden="true" className="text-ink-faint">·</span>
          <Link href="/upi/import" className="inline-flex items-center gap-1.5 text-ink-soft underline-offset-4 hover:underline">
            <Icon name="bank" className="size-3.5" />
            {t("intake.statement.link")}
          </Link>
        </div>
      </section>

      {state.status === "error" && (
        <p role="alert" className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative">
          {readError(t, state.message)}
        </p>
      )}

      {state.document && <DocumentBanner document={state.document} locale={locale} text={text} />}

      {scannedPages && scannedPages.length > 0 && drafts.length === 0 && (
        <section className="panel px-4 py-3 sm:px-5" aria-live="polite">
          <p className="flex items-center gap-2 text-[12.5px] font-medium text-ink">
            <Icon name="file" className="size-4 text-ink-soft" />
            {t("intake.upload.ocrPdf")}
          </p>
          {ocr ? (
            <div className="mt-2">
              <div className="flex items-center justify-between text-[11.5px] text-ink-soft">
                <span>
                  {ocr.phase === "rotate"
                    ? t("intake.upload.rotating", { page: String(ocr.page), pages: String(ocr.pages) })
                    : t("intake.upload.readingPage", {
                        page: String(Math.max(1, ocr.page)),
                        pages: String(ocr.pages || scannedPages.length),
                      })}
                </span>
                {ocr.percent !== null && <span className="nums">{ocr.percent}%</span>}
              </div>
              <div
                className="mt-1 h-1.5 overflow-hidden rounded-full bg-sunken"
                role="progressbar"
                aria-valuenow={ocr.percent ?? undefined}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full rounded-full bg-brand transition-[width]"
                  style={{ width: `${ocr.percent ?? 8}%` }}
                />
              </div>
            </div>
          ) : (
            !ocrError && (
              <p className="mt-1 flex items-center gap-2 text-[11.5px] text-ink-soft">
                <Icon name="search" className="size-3.5 animate-pulse" />
                {t("intake.upload.readingImage")}
              </p>
            )
          )}
          {ocrError && (
            <p
              role="alert"
              className="mt-2 rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] leading-relaxed text-negative"
            >
              {t("intake.upload.ocrPdfFailed")}{" "}
              <Link href="/transactions/new" className="underline underline-offset-2">
                {t("intake.card.manual")}
              </Link>
            </p>
          )}
        </section>
      )}

      {drafts.length > 0 && (
        <ol className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-faint" aria-label={t("intake.progress.label")}>
          <li className="rounded-full border border-line bg-surface px-2.5 py-1 text-ink-soft">
            {t("intake.progress.detected", { n: drafts.length })}
          </li>
          <li aria-hidden="true">→</li>
          <li className="rounded-full border border-positive/25 bg-positive-soft px-2.5 py-1 text-positive">
            {t("intake.progress.ready", { n: ready })}
          </li>
          {needsAnswers > 0 && (
            <>
              <li aria-hidden="true">→</li>
              <li className="rounded-full border border-accent/30 bg-accent-soft px-2.5 py-1 text-accent-ink">
                {t("intake.progress.asks", { n: needsAnswers })}
              </li>
            </>
          )}
          {skipped > 0 && (
            <>
              <li aria-hidden="true">→</li>
              <li className="rounded-full border border-line bg-surface px-2.5 py-1">
                {t("intake.progress.skipped", { n: skipped })}
              </li>
            </>
          )}
          {drafts.length >= 30 && (
            <li className="rounded-full border border-accent/30 bg-accent-soft px-2.5 py-1 text-accent-ink">
              {t("intake.progress.capped")}
            </li>
          )}
        </ol>
      )}

      {text.trim() && drafts.length === 0 && state.status !== "error" && (
        <div className="state-surface px-5 py-7 text-center">
          <span className="mx-auto mb-3 grid size-10 place-items-center rounded-full border border-line bg-surface text-ink-soft">
            <Icon name="sparkle" className="size-4" />
          </span>
          <p className="text-[13px] font-medium text-ink">{t("intake.none.title")}</p>
          <p className="mx-auto mt-1 max-w-[46ch] text-[12px] leading-relaxed text-ink-soft">
            {t("intake.none.body")}
          </p>
          <Link href="/transactions/new" className="btn-secondary mt-3 h-9">
            {t("intake.capture.manual")}
          </Link>
        </div>
      )}

      {!text.trim() && drafts.length === 0 && (
        <div className="state-surface px-5 py-7 text-center">
          <span className="mx-auto mb-3 grid size-10 place-items-center rounded-full border border-line bg-surface text-ink-soft">
            <Icon name="sparkle" className="size-4" />
          </span>
          <p className="text-[13px] font-medium text-ink">{t("intake.empty.title")}</p>
          <p className="mx-auto mt-1 max-w-[52ch] text-[12px] leading-relaxed text-ink-soft">
            {t("intake.empty.body")}
          </p>
        </div>
      )}

      {drafts.map((draft) => (
        <ReviewCard
          key={`${draft.candidate.index}-${draft.candidate.evidence.slice(0, 24)}`}
          draft={draft}
          text={text}
          locale={locale}
          accounts={accounts}
          customers={customers}
          suppliers={suppliers}
          categories={categories}
          source={state.source}
          document={state.document}
          amountText={amountOf(draft)}
          onAmountChange={(value) => setAmountOf(draft.candidate.index, value)}
          itemId={itemId}
        />
      ))}
    </div>
  );
}

/**
 * Shows what each filled field rests on.
 *
 * A printed total reads 90%; a bare number next to a verb reads 55%. The
 * evidence is the chip's tooltip, so a surprising value can be traced to the
 * words it came from without leaving the card.
 */
function ConfidenceRow({
  candidate,
  locale,
}: {
  candidate: PreparedIntake["candidate"];
  locale: Locale;
}) {
  const t = getTranslator(locale);
  const fields = candidate.fields;
  const readings: { key: string; label: string; confidence: number; evidence: string | null }[] = [];
  const push = (key: string, label: string, reading: typeof fields.amount) => {
    if (reading) readings.push({ key, label, confidence: reading.confidence, evidence: reading.evidence });
  };
  push("amount", t("intake.field.amount"), fields.amount);
  push("date", t("intake.field.date"), fields.date);
  push("party", t("intake.field.party"), fields.party);
  push("type", t("intake.field.type"), fields.type);
  push("total", t("intake.invoice.total"), fields.total);
  push("tax", t("intake.invoice.tax"), fields.tax);
  push("dueDate", t("intake.field.due"), fields.dueDate);
  push("reference", t("intake.field.reference"), fields.reference);

  if (readings.length === 0) return null;

  return (
    <ul
      className="flex flex-wrap gap-1.5 border-b border-line px-5 py-2.5 sm:px-6"
      aria-label={t("intake.card.confidence")}
    >
      {readings.map((reading) => (
        <li
          key={reading.key}
          title={reading.evidence ?? undefined}
          className={cn(
            "rounded-full border px-2 py-[1px] text-[10.5px]",
            reading.confidence >= 0.85
              ? "border-positive/25 bg-positive-soft text-positive"
              : reading.confidence >= 0.65
                ? "border-line bg-surface text-ink-soft"
                : "border-accent/30 bg-accent-soft text-accent-ink",
          )}
        >
          {reading.label}{" "}
          <span className="nums">{Math.round(reading.confidence * 100)}%</span>
        </li>
      ))}
    </ul>
  );
}

function DocumentBanner({
  document,
  locale,
  text,
}: {
  document: IntakeDocumentMeta;
  locale: Locale;
  text: string;
}) {
  const t = getTranslator(locale);
  const warningKey: Record<string, string> = {
    truncated: "intake.doc.truncated",
    partial_pdf: "intake.doc.partial",
    media_skipped: "intake.doc.media",
  };

  return (
    <section className="panel px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <Icon name="file" className="size-4 self-center text-ink-soft" />
        <span className="min-w-0 truncate text-[12.5px] font-medium text-ink">{document.name}</span>
        <span className="text-[11px] text-ink-faint">
          {document.kind === "pdf"
            ? t("intake.doc.pages", { n: document.pages })
            : t(`intake.source.${document.source}` as DictKey)}
        </span>
        {document.ocr && (
          <span className="rounded-full border border-line bg-paper px-2 py-[1px] text-[10px] text-ink-soft">
            {t("intake.doc.ocr")}
            {document.ocrConfidence != null ? ` · ${Math.round(document.ocrConfidence)}%` : ""}
          </span>
        )}
        {document.language && languageByCode(document.language) && (
          <span className="rounded-full border border-line bg-paper px-2 py-[1px] text-[10px] text-ink-soft">
            {languageByCode(document.language)?.native}
          </span>
        )}
      </div>

      {document.duplicate && (
        <p className="mt-2 flex flex-wrap items-baseline gap-2 rounded-field border border-accent/30 bg-accent-soft px-2.5 py-2 text-[11.5px] leading-relaxed text-accent-ink">
          <span>
            {document.duplicate.basis === "invoice"
              ? t("intake.doc.duplicateInvoice", {
                  ref: document.duplicate.reference ?? "",
                  name: document.duplicate.filename,
                  date: formatDate(document.duplicate.createdAt, locale, "medium"),
                })
              : document.duplicate.basis === "content"
                ? t("intake.doc.duplicateContent", {
                    name: document.duplicate.filename,
                    date: formatDate(document.duplicate.createdAt, locale, "medium"),
                  })
                : t("intake.doc.duplicate", {
                    date: formatDate(document.duplicate.createdAt, locale, "medium"),
                  })}
          </span>
          {document.duplicate.transactionIds[0] && (
            <Link href={`/transactions/${document.duplicate.transactionIds[0]}`} className="underline underline-offset-2">
              {t("intake.doc.duplicateUsed")}
            </Link>
          )}
        </p>
      )}

      {(document.warnings.length > 0 || (document.skippedPages ?? 0) > 0) && (
        <ul className="mt-2 space-y-1 text-[11.5px] leading-relaxed text-ink-soft">
          {(document.skippedPages ?? 0) > 0 && document.warnings.length === 0 && (
            <li className="flex gap-2">
              <span aria-hidden="true" className="text-ink-faint">·</span>
              <span>{t("intake.doc.skippedPages", { n: document.skippedPages ?? 0 })}</span>
            </li>
          )}
          {document.warnings.map((warning) => (
            <li key={warning} className="flex gap-2">
              <span aria-hidden="true" className="text-ink-faint">·</span>
              <span>{t((warningKey[warning] ?? "intake.doc.truncated") as DictKey)}</span>
            </li>
          ))}
        </ul>
      )}

      {text.trim() && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[11.5px] font-medium text-ink-soft">
            {t("intake.doc.text", { name: document.name })}
          </summary>
          <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-field border border-line bg-paper/60 p-2.5 font-mono text-[11px] leading-relaxed text-ink-soft">
            {text.slice(0, 4000)}
          </pre>
        </details>
      )}
    </section>
  );
}

function ReviewCard({
  draft,
  text,
  locale,
  accounts,
  customers,
  suppliers,
  categories,
  source,
  document,
  amountText,
  onAmountChange,
  itemId,
}: {
  draft: PreparedIntake;
  text: string;
  locale: Locale;
  accounts: Option[];
  customers: Option[];
  suppliers: Option[];
  categories: { id: string; name: string; kind: "income" | "expense" }[];
  source: IntakeReadState["source"];
  document: IntakeDocumentMeta | null;
  /** The amount on screen. Held by the screen so the summary agrees with it. */
  amountText: string;
  onAmountChange: (value: string) => void;
  /** The review item this draft came from, carried into the confirm. */
  itemId: string;
}) {
  const t = getTranslator(locale);
  const uid = useId();
  const [state, formAction] = useActionState(confirmIntakeAction, INITIAL_ACTION);
  const { candidate, plan, bill } = draft;
  const amountInput = useRef<HTMLInputElement>(null);
  // A suggestion is only used when the person takes it. The note says so once,
  // and disappears as soon as the amount stops being the suggested one.
  const [announced, setAnnounced] = useState<string | null>(null);
  // A bank line is linked only when the person takes the offer. Until then it is
  // a sentence on the card, not an input.
  const [bankLink, setBankLink] = useState<string | null>(null);
  const [bankLinked, setBankLinked] = useState(false);

  const requiredKind = plan.partyKind ?? (plan.type === "money_out" || plan.type === "credit_purchase" ? "supplier" : "customer");
  const partyPool = requiredKind === "supplier" ? suppliers : customers;
  const partyOptions = plan.partyOptions;
  const categoryPool = categories.filter((category) =>
    plan.type === "income" || plan.type === "credit_sale" ? category.kind === "income" : category.kind === "expense",
  );
  const amountMinor = amountMinorOf(amountText);
  const pendingAsks = draftPending(plan, amountMinor);
  // A question stays on screen for as long as the records say it is open. A
  // field is never removed while it is being typed into.
  const showsAsks =
    plan.asks.type || plan.asks.amount || plan.asks.party || plan.asks.account || plan.asks.category;
  // An offer is shown only while the amount is still missing.
  const offers = plan.offers.filter((offer) => amountMinor === null);
  // The reading note says no amount was found. Once an amount is on screen it
  // is no longer true of this draft.
  const visibleNotes = amountMinor !== null ? plan.notes.filter((note) => note.key !== "noAmount") : plan.notes;
  // The bank line this draft could be linked to. Ambiguity is named, never
  // resolved by picking one of the candidates.
  const bankOption =
    plan.bankLine && plan.bankLine.status !== "none" && plan.bankLine.status !== "ambiguous"
      ? plan.bankLine
      : null;
  const referenceHit = plan.referenceCheck?.hits[0] ?? null;
  // One block for everything the records say may already exist. It is absent
  // when there is nothing to say, so the ordinary card looks unchanged.
  const showsFindings = Boolean(
    plan.duplicate || plan.referenceCheck || (plan.bankLine && plan.bankLine.status !== "none"),
  );
  // The duplicate line already names the entry this reference sits on. Repeating
  // it as a reference warning would be a second sentence about one fact.
  const showReference = Boolean(
    referenceHit &&
      plan.referenceCheck &&
      (plan.referenceCheck.status === "conflict" ||
        plan.duplicate?.transactionId !== referenceHit.transactionId),
  );

  const changeAmount = (value: string) => {
    setAnnounced(null);
    onAmountChange(value);
  };

  const acceptAmount = (minor: number) => {
    onAmountChange(minorToInput(minor));
    setAnnounced(formatMoney(minor, locale));
  };

  useEffect(() => {
    // The offer button goes away once it is used, so focus moves to the amount
    // it filled instead of falling back to the top of the page.
    if (announced) amountInput.current?.focus();
  }, [announced]);
  const invoice = candidate.invoice;
  const hasInvoice =
    invoice !== null &&
    (invoice.subtotalMinor !== null ||
      invoice.taxMinor !== null ||
      invoice.totalMinor !== null ||
      invoice.outstandingMinor !== null ||
      invoice.dueDate !== null ||
      invoice.paymentTerms !== null ||
      invoice.lineItems.length > 0);

  if (plan.status === "skipped") {
    return (
      <section className="panel px-5 py-4 sm:px-6">
        <div className="flex items-start gap-2.5">
          <Icon name="alert" className="mt-0.5 size-4 shrink-0 text-accent-ink" />
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-ink">{t("intake.skip.personal")}</p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">{t("intake.skip.personalBody")}</p>
            <p className="mt-2 truncate font-mono text-[11px] text-ink-faint" title={candidate.evidence}>
              {candidate.evidence}
            </p>
            <Link href="/transactions/new" className="mt-2 inline-block text-[12px] text-brand hover:underline">
              {t("intake.card.manual")}
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const manualHref = `/transactions/new?${new URLSearchParams({
    type: plan.type ?? "income",
    amount: amountText,
    ...(plan.partyId ? { partyId: plan.partyId } : {}),
    description: plan.description.slice(0, 80),
    date: plan.date,
  }).toString()}`;

  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
        <div className="min-w-0">
          <p className="flex flex-wrap items-baseline gap-2">
            <span className="money text-[25px] font-medium leading-none text-ink">
              {amountMinor !== null ? formatMoney(amountMinor, locale) : t("intake.card.noAmount")}
            </span>
            {plan.type && (
              <span className="rounded-full border border-line bg-paper px-2 py-[2px] text-[10.5px] text-ink-soft">
                {t(`type.${plan.type}` as DictKey)}
              </span>
            )}
            {candidate.paymentLink && (
              <span className="rounded-full border border-accent/30 bg-accent-soft px-2 py-[2px] text-[10.5px] text-accent-ink">
                {t("intake.card.paymentLink")}
              </span>
            )}
          </p>
          <p className="mt-1.5 text-[12px] leading-relaxed text-ink-soft">
            {plan.partyName ? plan.partyName : t("intake.card.unknownPerson")}
            {" · "}
            {plan.date}
            {bill && (
              <>
                {" · "}
                <span className="text-brand">{bill.ref}</span>
              </>
            )}
          </p>
          <p className="mt-1 text-[10.5px] text-ink-faint">
            {document
              ? t("intake.card.readFrom", { name: document.name })
              : t(`intake.source.${source}` as DictKey)}
            {candidate.pageCount > 1 && candidate.page
              ? ` · ${t("intake.card.pageOf", { page: String(candidate.page), pages: String(candidate.pageCount) })}`
              : ""}
          </p>
          {draft.item && (
            <p className="mt-1 text-[10.5px] text-ink-faint">
              {t("intake.card.fromItem", {
                source: t(`sources.type.${draft.item.sourceType}` as DictKey),
              })}
              {draft.item.confidence > 0 ? ` · ${Math.round(draft.item.confidence * 100)}%` : ""}
            </p>
          )}
        </div>
        <span
          className={cn(
            "rounded-full px-2.5 py-1 text-[10.5px] font-medium",
            !pendingAsks
              ? "border border-positive/25 bg-positive-soft text-positive"
              : "border border-accent/30 bg-accent-soft text-accent-ink",
          )}
        >
          {!pendingAsks ? t("intake.card.ready") : t("intake.card.needs")}
        </span>
      </div>

      <ConfidenceRow candidate={candidate} locale={locale} />

      {offers.map((offer) => (
        <div key={offer.kind} className="border-b border-line bg-paper/40 px-5 py-3 sm:px-6">
          <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-ink-faint">
            {t("intake.offer.title")}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="min-w-0 text-[12px] leading-relaxed text-ink-soft">
              {t("intake.offer.amount", {
                name: plan.partyName ?? "",
                amount: formatMoney(offer.amountMinor, locale),
                n: offer.count,
              })}
            </p>
            <button
              type="button"
              onClick={() => acceptAmount(offer.amountMinor)}
              className="btn-secondary h-8 shrink-0 text-[12px]"
            >
              {t("intake.offer.amountUse")}
            </button>
          </div>
        </div>
      ))}

      {showsFindings && (
        <div className="space-y-1.5 border-b border-line bg-paper/40 px-5 py-3 text-[12px] leading-relaxed sm:px-6">
          {plan.duplicate && (
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <Icon name="alert" className="size-3.5 self-center text-accent-ink" />
              <span className="min-w-0 flex-1 text-ink-soft">
                {plan.duplicate.level === "exact"
                  ? t("intake.duplicate.exact", {
                      amount: formatMoney(plan.duplicate.amountMinor, locale),
                      date: formatDate(plan.duplicate.date, locale, "short"),
                    })
                  : t("intake.duplicate.possible", {
                      amount: formatMoney(plan.duplicate.amountMinor, locale),
                      date: formatDate(plan.duplicate.date, locale, "short"),
                    })}
              </span>
              <Link
                href={`/transactions/${plan.duplicate.transactionId}`}
                className="shrink-0 text-[11.5px] underline underline-offset-2"
              >
                {t("intake.duplicate.open")}
              </Link>
            </div>
          )}

          {showReference && referenceHit && plan.referenceCheck && (
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="min-w-0 flex-1 text-ink-soft">
                {referenceHit.kind === "message" ? (
                  t("intake.reference.message")
                ) : referenceHit.amountMinor !== null && referenceHit.date ? (
                  plan.referenceCheck.status === "conflict" ? (
                    t("intake.reference.conflict", {
                      amount: formatMoney(referenceHit.amountMinor, locale),
                      date: formatDate(referenceHit.date, locale, "short"),
                    })
                  ) : referenceHit.kind === "bank_line" ? (
                    t("intake.reference.bankLine", {
                      amount: formatMoney(referenceHit.amountMinor, locale),
                      date: formatDate(referenceHit.date, locale, "short"),
                    })
                  ) : (
                    t("intake.reference.used", {
                      amount: formatMoney(referenceHit.amountMinor, locale),
                      date: formatDate(referenceHit.date, locale, "short"),
                    })
                  )
                ) : (
                  t("intake.reference.seen")
                )}
              </span>
              {referenceHit.transactionId && (
                <Link
                  href={`/transactions/${referenceHit.transactionId}`}
                  className="shrink-0 text-[11.5px] underline underline-offset-2"
                >
                  {t("intake.duplicate.open")}
                </Link>
              )}
            </div>
          )}

          {plan.bankLine?.status === "ambiguous" && (
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="min-w-0 flex-1 text-ink-soft">
                {t("intake.bank.ambiguous", { n: plan.bankLine.count })}
              </span>
              <Link
                href="/upi/import"
                className="shrink-0 text-[11.5px] underline underline-offset-2"
              >
                {t("intake.statement.link")}
              </Link>
            </div>
          )}

          {bankOption && (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
              <span className="min-w-0 flex-1 text-ink-soft">
                {bankOption.status === "exact"
                  ? t("intake.bank.exact", {
                      amount: formatMoney(bankOption.amountMinor, locale),
                      date: formatDate(bankOption.date, locale, "short"),
                    })
                  : t("intake.bank.probable", {
                      amount: formatMoney(bankOption.amountMinor, locale),
                      date: formatDate(bankOption.date, locale, "short"),
                    })}
              </span>
              {bankLink === bankOption.lineId ? (
                <button
                  type="button"
                  onClick={() => {
                    setBankLink(null);
                    setBankLinked(false);
                  }}
                  className="shrink-0 text-[11.5px] text-ink-soft underline underline-offset-2"
                >
                  {t("intake.bank.undo")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setBankLink(bankOption.lineId);
                    setBankLinked(true);
                  }}
                  className="btn-secondary h-8 shrink-0 text-[12px]"
                >
                  {t("intake.bank.use")}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Always present, so the change is announced when it happens. */}
      <p
        aria-live="polite"
        className={
          announced !== null || bankLinked
            ? "border-b border-line px-5 py-2 text-[11.5px] text-positive sm:px-6"
            : "sr-only"
        }
      >
        {announced !== null
          ? t("intake.offer.amountSet", { amount: announced })
          : bankLinked
            ? t("intake.bank.willLink")
            : ""}
      </p>

      {hasInvoice && invoice && (
        <details className="border-b border-line bg-paper/40 px-5 py-3 sm:px-6" open={invoice.lineItems.length > 0}>
          <summary className="cursor-pointer text-[11.5px] font-medium text-ink-soft">
            {t("intake.invoice.title")}
          </summary>
          <dl className="mt-2 grid gap-x-6 gap-y-1 text-[12px] sm:grid-cols-2">
            {invoice.subtotalMinor !== null && (
              <Fact label={t("intake.invoice.subtotal")} value={formatMoney(invoice.subtotalMinor, locale)} />
            )}
            {invoice.taxMinor !== null && (
              <Fact
                label={invoice.taxLabel ? `${t("intake.invoice.tax")} · ${invoice.taxLabel}` : t("intake.invoice.tax")}
                value={formatMoney(invoice.taxMinor, locale)}
              />
            )}
            {invoice.totalMinor !== null && (
              <Fact label={t("intake.invoice.total")} value={formatMoney(invoice.totalMinor, locale)} />
            )}
            {invoice.outstandingMinor !== null && (
              <Fact label={t("intake.invoice.outstanding")} value={formatMoney(invoice.outstandingMinor, locale)} />
            )}
            {invoice.pageCount > 1 && (
              <Fact label={t("intake.invoice.pages")} value={String(invoice.pageCount)} />
            )}
            {invoice.dueDate && (
              <Fact
                label={t("intake.invoice.due")}
                value={
                  invoice.dueDateFromTerms
                    ? `${formatDate(invoice.dueDate, locale, "medium")} · ${t("intake.invoice.fromTerms")}`
                    : formatDate(invoice.dueDate, locale, "medium")
                }
              />
            )}
            {invoice.paymentTerms && <Fact label={t("intake.invoice.terms")} value={invoice.paymentTerms} />}
          </dl>
          {invoice.lineItems.length > 0 && (
            <>
              <p className="mt-2 text-[10.5px] font-medium uppercase tracking-[0.06em] text-ink-faint">
                {t("intake.invoice.itemsTitle")}
              </p>
              <ul className="mt-1 space-y-1 text-[11.5px] text-ink-soft">
                {invoice.lineItems.map((item, index) => (
                  <li key={`${item.description}-${index}`} className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate">{item.description}</span>
                    <span className="nums shrink-0">{formatMoney(item.amountMinor, locale)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}

      <div className="grid gap-4 px-5 py-4 sm:grid-cols-2 sm:px-6">
        <dl className="space-y-1.5 text-[12px]">
          {plan.accountName && (
            <Fact
              label={t("intake.field.account")}
              value={plan.accountName}
              hint={recordHint(t, plan.origins.account)}
            />
          )}
          {plan.categoryName && (
            <Fact
              label={t("intake.field.category")}
              value={plan.categoryName}
              hint={recordHint(t, plan.origins.category, "category")}
            />
          )}
          {plan.reference && <Fact label={t("intake.field.reference")} value={plan.reference} mono />}
          {plan.dueDate && <Fact label={t("intake.field.due")} value={formatDate(plan.dueDate, locale, "medium")} />}
        </dl>
        <div className="min-w-0">
          <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-ink-faint">
            {t("intake.card.evidence")}
          </p>
          <p className="mt-1 line-clamp-3 font-mono text-[11px] leading-relaxed text-ink-soft" title={candidate.evidence}>
            {candidate.evidence}
          </p>
        </div>
      </div>

      {visibleNotes.length > 0 && (
        <ul className="space-y-1 border-t border-line bg-paper/50 px-5 py-3 text-[11.5px] leading-relaxed text-ink-soft sm:px-6">
          {visibleNotes.map((note, position) => (
            <li key={`${note.key}-${position}`} className="flex gap-2">
              <span aria-hidden="true" className="text-ink-faint">·</span>
              <span>{noteText(t, note)}</span>
            </li>
          ))}
        </ul>
      )}

      <form action={formAction} className="border-t border-line px-5 py-4 sm:px-6">
        <input type="hidden" name="text" value={text} />
        <input type="hidden" name="index" value={candidate.index} />
        <input type="hidden" name="source" value={document?.source ?? source} />
        {itemId && <input type="hidden" name="itemId" value={itemId} />}
        {bankLink && <input type="hidden" name="bankLineId" value={bankLink} />}
        {document && <input type="hidden" name="documentId" value={document.id} />}
        {document && <input type="hidden" name="documentName" value={document.name} />}

        {showsAsks && (
          <div className="grid gap-3 sm:grid-cols-2">
            {plan.asks.type && (
              <Field label={t("intake.field.type")} htmlFor={`${uid}-type`}>
                <select id={`${uid}-type`} name="type" defaultValue={plan.type ?? ""} className="field" required>
                  <option value="">{t("intake.field.chooseType")}</option>
                  {CASH_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(`type.${type}` as DictKey)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {plan.asks.amount && (
              <Field label={t("intake.field.amount")} htmlFor={`${uid}-amount`}>
                <input
                  ref={amountInput}
                  id={`${uid}-amount`}
                  name="amount"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={amountText}
                  onChange={(event) => changeAmount(event.target.value)}
                  className="field nums"
                  required
                />
              </Field>
            )}
            {plan.asks.party && (
              <Field label={t("intake.field.party")} htmlFor={`${uid}-party`}>
                <select id={`${uid}-party`} name="partyId" defaultValue={plan.partyId ?? ""} className="field">
                  <option value="">{t("intake.field.chooseParty")}</option>
                  {partyOptions.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                      {entry.kind === "supplier" ? ` · ${t("party.suppliers")}` : ` · ${t("party.customers")}`}
                    </option>
                  ))}
                  {partyPool
                    .filter((entry) => !partyOptions.some((option) => option.id === entry.id))
                    .map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name}
                      </option>
                    ))}
                </select>
                {candidate.partyName && (
                  <label className="mt-1.5 flex items-start gap-2 text-[11.5px] text-ink-soft">
                    <input
                      type="checkbox"
                      name="createParty"
                      value="1"
                      defaultChecked={plan.partyOptions.length === 0}
                      className="mt-0.5 size-3.5 accent-[var(--color-brand)]"
                    />
                    <span>
                      {t("intake.field.createParty", {
                        name: candidate.partyName,
                        kind: requiredKind === "supplier" ? t("party.supplier") : t("party.customer"),
                      })}
                    </span>
                  </label>
                )}
                <input type="hidden" name="newPartyName" value={candidate.partyName ?? ""} />
              </Field>
            )}
            {plan.asks.account && (
              <Field label={t("intake.field.account")} htmlFor={`${uid}-account`}>
                <select id={`${uid}-account`} name="accountId" defaultValue={plan.accountId ?? ""} className="field" required>
                  <option value="">{t("intake.field.chooseAccount")}</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {plan.asks.category && (
              <Field label={t("intake.field.category")} htmlFor={`${uid}-category`}>
                <select id={`${uid}-category`} name="categoryId" defaultValue={plan.categoryId ?? ""} className="field" required>
                  <option value="">{t("intake.field.chooseCategory")}</option>
                  {categoryPool.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
        )}

        <details className="mt-3 rounded-field border border-line bg-paper/40 px-3 py-2">
          <summary className="cursor-pointer text-[11.5px] font-medium text-ink-soft">
            {t("intake.card.change")}
          </summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {!plan.asks.type && (
              <Field label={t("intake.field.type")} htmlFor={`${uid}-type-edit`}>
                <select id={`${uid}-type-edit`} name="type" defaultValue={plan.type ?? ""} className="field">
                  <option value="">{t("intake.field.chooseType")}</option>
                  {CASH_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(`type.${type}` as DictKey)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {!plan.asks.amount && (
              <Field label={t("intake.field.amount")} htmlFor={`${uid}-amount-edit`}>
                <input
                  id={`${uid}-amount-edit`}
                  name="amount"
                  inputMode="decimal"
                  value={amountText}
                  onChange={(event) => changeAmount(event.target.value)}
                  className="field nums"
                />
              </Field>
            )}
            {!plan.asks.party && (
              <Field label={t("intake.field.party")} htmlFor={`${uid}-party-edit`}>
                <select id={`${uid}-party-edit`} name="partyId" defaultValue={plan.partyId ?? ""} className="field">
                  <option value="">{t("intake.field.chooseParty")}</option>
                  {[...partyOptions, ...partyPool]
                    .filter((entry, position, all) => all.findIndex((item) => item.id === entry.id) === position)
                    .map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name}
                      </option>
                    ))}
                </select>
              </Field>
            )}
            {!plan.asks.account && (
              <Field label={t("intake.field.account")} htmlFor={`${uid}-account-edit`}>
                <select id={`${uid}-account-edit`} name="accountId" defaultValue={plan.accountId ?? ""} className="field">
                  <option value="">{t("intake.field.chooseAccount")}</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {!plan.asks.category && (
              <Field label={t("intake.field.category")} htmlFor={`${uid}-category-edit`}>
                <select id={`${uid}-category-edit`} name="categoryId" defaultValue={plan.categoryId ?? ""} className="field">
                  <option value="">{t("intake.field.chooseCategory")}</option>
                  {categoryPool.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label={t("intake.field.date")} htmlFor={`${uid}-date`}>
              <input id={`${uid}-date`} type="date" name="date" defaultValue={plan.date} className="field" />
            </Field>
            <div className="sm:col-span-2">
              <Field label={t("intake.field.description")} htmlFor={`${uid}-description`}>
                <input id={`${uid}-description`} name="description" defaultValue={plan.description} maxLength={200} className="field" />
              </Field>
            </div>
          </div>
        </details>

        {state.status === "error" && (
          <p id={`${uid}-error`} role="alert" className="mt-3 text-[11.5px] text-negative">
            {confirmError(t, state.message)}
            {state.message === "alreadyAdded" && state.transactionId && (
              <>
                {" "}
                <Link href={`/transactions/${state.transactionId}`} className="underline underline-offset-2">
                  {t("intake.error.openEntry")}
                </Link>
              </>
            )}
          </p>
        )}

        {plan.duplicate?.level === "exact" && (
          <label className="mt-3 flex items-start gap-2 text-[11.5px] leading-relaxed text-ink-soft">
            <input
              type="checkbox"
              name="confirmDuplicate"
              value="1"
              required
              aria-invalid={state.message === "duplicateNeedsConfirm" || undefined}
              aria-describedby={state.message ? `${uid}-error` : undefined}
              className="mt-0.5 size-3.5 accent-[var(--color-brand)]"
            />
            <span>{t("intake.duplicate.confirm")}</span>
          </label>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Submit label={t("intake.card.confirm")} pending={t("intake.card.confirming")} />
          <Link href={manualHref} className="text-[12px] text-ink-soft underline-offset-4 hover:underline">
            {t("intake.card.manual")}
          </Link>
        </div>
      </form>
    </section>
  );
}

function Fact({
  label,
  value,
  hint,
  mono,
}: {
  label: string;
  value: string;
  /** Where a value from the records came from, in the person's words. */
  hint?: string | null;
  mono?: boolean;
}) {
  if (!value) return null;
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-ink-faint">{label}</dt>
      <dd className={cn("min-w-0 break-words text-end text-ink", mono && "font-mono text-[11.5px]")}>
        {value}
        {hint && <span className="text-ink-faint"> · {hint}</span>}
      </dd>
    </div>
  );
}

/** The amount a typed value stands for, or null while it is not a valid amount. */
function amountMinorOf(raw: string): number | null {
  const parsed = parseAmount(raw);
  return parsed.ok ? parsed.minor : null;
}

/** The plain label for a value the ledger supplied, or nothing. */
function recordHint(
  t: Translator,
  origin: FieldOrigin | undefined,
  side: "account" | "category" = "account",
): string | null {
  if (origin?.kind === "acquired_item") {
    return t("intake.origin.fromItem", {
      source: t(`sources.type.${origin.sourceType}` as DictKey),
    });
  }
  if (origin?.kind !== "record") return null;
  if (origin.basis === "last_used") return t("intake.origin.lastUsed");
  if (origin.basis === "only_one") {
    return side === "category" ? t("intake.origin.onlyCategory") : t("intake.origin.onlyAccount");
  }
  return null;
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={htmlFor} className="label">
        {label}
      </label>
      {children}
    </div>
  );
}

function Submit({ label, pending }: { label: string; pending: string }) {
  const { pending: isPending } = useFormStatus();
  return (
    <button type="submit" disabled={isPending} className="btn-primary h-10 min-w-[136px]">
      {isPending ? pending : label}
    </button>
  );
}

type Translator = ReturnType<typeof getTranslator>;

function noteText(t: Translator, note: PlanNote): string {
  switch (note.key) {
    case "preparedFromRecords":
      return t("intake.note.preparedFromRecords", { n: note.count });
    case "partyNew":
      return t("intake.note.partyNew", { name: note.name });
    case "partyAmbiguous":
      return t("intake.note.partyAmbiguous", { name: note.name, n: note.count });
    case "partyKindMismatch":
      return t("intake.note.partyKindMismatch", { name: note.name });
    case "defaultAccount":
      return t("intake.note.defaultAccount", { name: note.name });
    case "billMatched":
      return t("intake.note.billMatched", { ref: note.ref });
    case "trackingExcluded":
      return t("intake.note.trackingExcluded", { upiId: note.upiId });
    case "uncertainDirection":
      return t("intake.note.uncertainDirection");
    case "noAmount":
      return t("intake.note.noAmount");
    case "personal":
      return t("intake.note.personal");
    case "paymentLink":
      return t("intake.note.paymentLink");
    case "lowConfidence":
      return t("intake.note.lowConfidence");
    default:
      return "";
  }
}

function confirmError(t: Translator, message?: string): string {
  switch (message) {
    case "intakeStale":
      return t("intake.error.stale");
    case "intakeSkipped":
      return t("intake.error.skipped");
    case "typeRequired":
      return t("intake.error.typeRequired");
    case "amountRequired":
      return t("intake.error.amountRequired");
    case "partyRequired":
      return t("intake.error.partyRequired");
    case "accountRequired":
      return t("intake.error.accountRequired");
    case "categoryRequired":
      return t("intake.error.categoryRequired");
    case "alreadyAdded":
      return t("intake.error.alreadyAdded");
    case "inProgress":
      return t("intake.error.inProgress");
    case "staleDocument":
      return t("intake.error.staleDocument");
    case "duplicateNeedsConfirm":
      return t("intake.error.duplicateNeedsConfirm");
    case "itemAlreadyImported":
      return t("intake.error.itemAlreadyImported");
    default:
      return t("intake.error.generic");
  }
}

function readError(t: Translator, message?: string): string {
  switch (message) {
    case "empty_file":
      return t("intake.error.empty_file");
    case "too_large":
      return t("intake.error.too_large");
    case "unsupported":
      return t("intake.error.unsupported");
    case "encrypted_pdf":
      return t("intake.error.encrypted_pdf");
    case "corrupt_pdf":
      return t("intake.error.corrupt_pdf");
    case "no_text":
      return t("intake.error.no_text");
    case "no_conversation":
      return t("intake.error.no_conversation");
    case "image_needs_reading":
      return t("intake.error.image_needs_reading");
    case "scanned_pdf_unreadable":
      return t("intake.error.scanned_pdf_unreadable");
    case "use_statement_import":
      return t("intake.error.use_statement_import");
    default:
      return t("intake.error.generic");
  }
}
