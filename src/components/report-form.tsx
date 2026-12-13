"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Icon } from "@/components/icons";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import { prepareScreenshot } from "@/lib/support/prepare-screenshot";
import {
  REPORT_CATEGORIES,
  REPORT_SCREENS,
  type ReportCategory,
  type ReportScreen,
} from "@/lib/support/report-options";

const MESSAGE_MAX = 2_000;

const SCREEN_LABEL: Record<ReportScreen, DictKey> = {
  home: "problem.screen.home",
  transactions: "problem.screen.transactions",
  customers: "problem.screen.customers",
  suppliers: "problem.screen.suppliers",
  accounts: "problem.screen.accounts",
  reports: "problem.screen.reports",
  upi: "problem.screen.upi",
  intake: "problem.screen.intake",
  share: "problem.screen.share",
  sources: "problem.screen.sources",
  sms: "problem.screen.sms",
  settings: "problem.screen.settings",
  other: "problem.screen.other",
};

const CATEGORY_LABEL: Record<ReportCategory, DictKey> = {
  bug: "problem.category.bug",
  wrong_data: "problem.category.wrong_data",
  login: "problem.category.login",
  payment: "problem.category.payment",
  performance: "problem.category.performance",
  other: "problem.category.other",
};

type Status = "idle" | "sending" | "success" | "failed";
type Errors = { screen?: DictKey; category?: DictKey; message?: DictKey };
type SelectedScreenshot = {
  blob: Blob;
  previewUrl: string;
  width: number;
  height: number;
};

function screenshotErrorKey(
  reason: "empty" | "large" | "type" | "broken" | "encode",
): DictKey {
  switch (reason) {
    case "type":
      return "problem.screenshot.error.type";
    case "large":
      return "problem.screenshot.error.large";
    case "encode":
      return "problem.screenshot.error.encode";
    default:
      return "problem.screenshot.error.broken";
  }
}

function isScreen(value: string): value is ReportScreen {
  return (REPORT_SCREENS as readonly string[]).includes(value);
}

function isCategory(value: string): value is ReportCategory {
  return (REPORT_CATEGORIES as readonly string[]).includes(value);
}

/**
 * One short form for telling us that something went wrong.
 *
 * Validation runs twice: here, so a person sees a useful message before a round
 * trip, and on the server, which is the only check that protects the database.
 * The text is kept after any failure. The report number appears only after the
 * server has confirmed that the report was stored.
 */
export function ReportForm({ locale, defaultScreen }: { locale: Locale; defaultScreen?: string }) {
  const t = getTranslator(locale);
  const [screen, setScreen] = useState(defaultScreen && isScreen(defaultScreen) ? defaultScreen : "");
  const [category, setCategory] = useState("");
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [status, setStatus] = useState<Status>("idle");
  const [errorText, setErrorText] = useState<DictKey | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [screenshot, setScreenshot] = useState<SelectedScreenshot | null>(null);
  const [screenshotBusy, setScreenshotBusy] = useState(false);
  const [screenshotError, setScreenshotError] = useState<DictKey | null>(null);
  const [sentScreenshot, setSentScreenshot] = useState<"saved" | "missing" | null>(null);

  // A ref, not just the state: two taps in the same tick both see the old
  // state, but both see the ref once it is set.
  const sending = useRef(false);
  const screenRef = useRef<HTMLSelectElement>(null);
  const categoryRef = useRef<HTMLSelectElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const successRef = useRef<HTMLHeadingElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // One token per report, reused by every retry. A new report gets a new token.
  const submissionRef = useRef("");
  // Lets a slow decode finish harmlessly after the customer has removed or
  // replaced the picture.
  const selectionRef = useRef(0);

  useEffect(() => {
    submissionRef.current = crypto.randomUUID();
  }, []);

  // The object URL is local to this tab. It is revoked when the picture changes
  // or the form goes away; the blob itself is never stored anywhere yet.
  useEffect(() => {
    return () => {
      if (screenshot) URL.revokeObjectURL(screenshot.previewUrl);
    };
  }, [screenshot]);

  useEffect(() => {
    if (status === "success") successRef.current?.focus();
  }, [status]);

  const length = [...message].length;

  function clearScreenshot() {
    selectionRef.current += 1;
    if (screenshot) URL.revokeObjectURL(screenshot.previewUrl);
    setScreenshot(null);
    setScreenshotBusy(false);
    setScreenshotError(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function chooseScreenshot(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Clear the control value so choosing the same file again still fires.
    event.target.value = "";
    if (!file) return;

    const seq = selectionRef.current + 1;
    selectionRef.current = seq;
    setScreenshotError(null);
    setScreenshotBusy(true);

    const prepared = await prepareScreenshot(file);
    if (seq !== selectionRef.current) return;
    setScreenshotBusy(false);

    if (!prepared.ok) {
      setScreenshotError(screenshotErrorKey(prepared.reason));
      return;
    }

    if (screenshot) URL.revokeObjectURL(screenshot.previewUrl);
    setScreenshot({
      blob: prepared.blob,
      previewUrl: URL.createObjectURL(prepared.blob),
      width: prepared.width,
      height: prepared.height,
    });
  }

  function validate(): Errors {
    const next: Errors = {};
    if (!isScreen(screen)) next.screen = "problem.error.screen";
    if (!isCategory(category)) next.category = "problem.error.category";
    if (!message.trim()) next.message = "problem.error.message";
    else if (length > MESSAGE_MAX) next.message = "problem.error.tooLong";
    return next;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;

    const found = validate();
    setErrors(found);
    if (found.screen) {
      screenRef.current?.focus();
      return;
    }
    if (found.category) {
      categoryRef.current?.focus();
      return;
    }
    if (found.message) {
      messageRef.current?.focus();
      return;
    }

    sending.current = true;
    setStatus("sending");
    setErrorText(null);
    setScreenshotError(null);

    // The token is created once and reused after a failure. If the report was
    // actually saved but the reply was lost, the retry returns the same report
    // instead of creating a second one or attaching the picture elsewhere.
    const submissionId = submissionRef.current || crypto.randomUUID();
    submissionRef.current = submissionId;

    try {
      let response: Response;
      if (screenshot) {
        const form = new FormData();
        form.set("screen", screen);
        form.set("category", category);
        form.set("message", message.trim());
        form.set("locale", locale);
        form.set("submissionId", submissionId);
        // The filename is generic and is never used as a storage key.
        form.set("screenshot", screenshot.blob, "screenshot.jpg");
        response = await fetch("/api/support/reports", {
          method: "POST",
          credentials: "same-origin",
          body: form,
        });
      } else {
        response = await fetch("/api/support/reports", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            screen,
            category,
            message: message.trim(),
            locale,
            submissionId,
          }),
        });
      }

      if (!response.ok) {
        const failure = (await response.json().catch(() => null)) as { error?: unknown } | null;
        const code = typeof failure?.error === "string" ? failure.error : "";
        setStatus("failed");

        if (response.status === 401) {
          setErrorText("problem.error.session");
          return;
        }
        if (response.status === 429) {
          setErrorText("problem.error.limit");
          return;
        }
        if (code.startsWith("screenshot_") || response.status === 413) {
          if (screenshot) {
            setScreenshotError(
              code === "screenshot_large" || response.status === 413
                ? "problem.screenshot.error.large"
                : "problem.screenshot.error.broken",
            );
            setErrorText("problem.error.screenshotNotSaved");
          } else {
            setErrorText("problem.error.large");
          }
          return;
        }
        if (code === "storage" || response.status === 500) {
          setErrorText(screenshot ? "problem.error.screenshotNotSaved" : "problem.error.failed");
          return;
        }
        if (response.status === 400 || response.status === 422) {
          setErrorText("problem.error.check");
          return;
        }
        setErrorText("problem.error.failed");
        return;
      }

      // Success needs a real report number. A response without one is not a
      // success, whatever its status said.
      const body = (await response.json().catch(() => null)) as
        | { ok?: unknown; reportId?: unknown; screenshot?: unknown }
        | null;
      if (!body || body.ok !== true || typeof body.reportId !== "string" || !body.reportId) {
        setStatus("failed");
        setErrorText("problem.error.failed");
        return;
      }

      setReportId(body.reportId);
      setSentScreenshot(screenshot ? (body.screenshot === true ? "saved" : "missing") : null);
      setErrors({});
      setStatus("success");
    } catch {
      // Network failure, offline, or a blocked request. The written text is
      // still in state and stays on screen, so a retry costs no typing.
      setStatus("failed");
      setErrorText("problem.error.network");
    } finally {
      sending.current = false;
    }
  }

  function reset() {
    clearScreenshot();
    submissionRef.current = crypto.randomUUID();
    setScreen("");
    setCategory("");
    setMessage("");
    setErrors({});
    setErrorText(null);
    setReportId(null);
    setSentScreenshot(null);
    setStatus("idle");
  }

  if (status === "success" && reportId) {
    return (
      <section className="panel px-5 py-7 text-center" aria-labelledby="report-success">
        <span
          aria-hidden="true"
          className="mx-auto grid size-11 place-items-center rounded-full border border-positive/25 bg-positive-soft text-positive"
        >
          <Icon name="check" className="size-5" />
        </span>
        <h2
          id="report-success"
          ref={successRef}
          tabIndex={-1}
          className="mt-3 font-display text-[22px] leading-tight text-ink outline-none"
        >
          {t("problem.success.title")}
        </h2>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
          {t("problem.success.body")}
        </p>
        {sentScreenshot === "saved" && (
          <p className="mt-1.5 text-[12px] leading-relaxed text-positive">
            {t("problem.success.screenshot")}
          </p>
        )}
        {sentScreenshot === "missing" && (
          <p className="mt-1.5 text-[12px] leading-relaxed text-warning">
            {t("problem.success.screenshotMissing")}
          </p>
        )}
        <div className="mt-4 rounded-field border border-line bg-paper px-4 py-3">
          <p className="text-[10.5px] uppercase tracking-wide text-ink-faint">
            {t("problem.success.id")}
          </p>
          <p className="nums mt-1 break-all font-mono text-[17px] tracking-wide text-ink">
            {reportId}
          </p>
        </div>
        <button
          type="button"
          onClick={reset}
          className="btn-secondary mt-5 h-11 w-full sm:w-auto"
        >
          {t("problem.again")}
        </button>
      </section>
    );
  }

  return (
    <form
      noValidate
      onSubmit={submit}
      aria-busy={status === "sending" || screenshotBusy}
      className="panel space-y-5 px-5 py-5"
    >
      <div>
        <label htmlFor="report-screen" className="label">
          {t("problem.field.screen")}
        </label>
        <select
          id="report-screen"
          ref={screenRef}
          value={screen}
          onChange={(event) => {
            setScreen(event.target.value);
            setErrors((previous) => ({ ...previous, screen: undefined }));
          }}
          aria-invalid={!!errors.screen}
          aria-describedby={errors.screen ? "report-screen-error" : undefined}
          disabled={status === "sending"}
          className="field min-h-11"
        >
          <option value="">{t("problem.chooseScreen")}</option>
          {REPORT_SCREENS.map((value) => (
            <option key={value} value={value}>
              {t(SCREEN_LABEL[value])}
            </option>
          ))}
        </select>
        {errors.screen && (
          <p id="report-screen-error" className="mt-1.5 text-[12px] text-negative">
            {t(errors.screen)}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="report-category" className="label">
          {t("problem.field.category")}
        </label>
        <select
          id="report-category"
          ref={categoryRef}
          value={category}
          onChange={(event) => {
            setCategory(event.target.value);
            setErrors((previous) => ({ ...previous, category: undefined }));
          }}
          aria-invalid={!!errors.category}
          aria-describedby={errors.category ? "report-category-error" : undefined}
          disabled={status === "sending"}
          className="field min-h-11"
        >
          <option value="">{t("problem.chooseCategory")}</option>
          {REPORT_CATEGORIES.map((value) => (
            <option key={value} value={value}>
              {t(CATEGORY_LABEL[value])}
            </option>
          ))}
        </select>
        {errors.category && (
          <p id="report-category-error" className="mt-1.5 text-[12px] text-negative">
            {t(errors.category)}
          </p>
        )}
      </div>

      <div>
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor="report-message" className="label">
            {t("problem.field.message")}
          </label>
          <span
            aria-live="polite"
            className={`text-[11px] ${length > MESSAGE_MAX ? "text-negative" : "text-ink-faint"}`}
          >
            {t("problem.counter", { n: length })}
          </span>
        </div>
        <textarea
          id="report-message"
          ref={messageRef}
          value={message}
          onChange={(event) => {
            setMessage(event.target.value);
            setErrors((previous) => ({ ...previous, message: undefined }));
          }}
          rows={5}
          maxLength={MESSAGE_MAX}
          aria-invalid={!!errors.message}
          aria-describedby={errors.message ? "report-message-error" : "report-message-hint"}
          disabled={status === "sending"}
          placeholder={t("problem.messageHint")}
          className="field min-h-[132px] resize-y"
        />
        {errors.message ? (
          <p id="report-message-error" className="mt-1.5 text-[12px] text-negative">
            {t(errors.message)}
          </p>
        ) : (
          <p id="report-message-hint" className="mt-1.5 text-[11.5px] leading-relaxed text-ink-faint">
            {t("problem.messageHint")}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="report-screenshot-file" className="label">
          {t("problem.screenshot.label")}
        </label>
        <p id="report-screenshot-hint" className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">
          {t("problem.screenshot.hint")}
        </p>
        {/* No capture attribute: the picture is chosen from the device, never
            taken automatically, and is not uploaded until the form is sent. */}
        <input
          id="report-screenshot-file"
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          disabled={status === "sending" || screenshotBusy}
          onChange={(event) => void chooseScreenshot(event)}
        />

        {screenshot ? (
          <div className="mt-2 overflow-hidden rounded-field border border-line bg-paper">
            {/* A local object URL, not a server address. */}
            <img
              src={screenshot.previewUrl}
              alt={t("problem.screenshot.ready")}
              className="max-h-40 w-full object-contain"
            />
            <div className="flex items-center justify-between gap-2 border-t border-line px-2.5 py-2">
              <span className="nums text-[10.5px] text-ink-faint">
                {screenshot.width} × {screenshot.height}
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  disabled={status === "sending" || screenshotBusy}
                  className="rounded-field border border-line px-2.5 py-1.5 text-[11.5px] font-medium text-ink-soft disabled:opacity-50"
                >
                  {t("problem.screenshot.replace")}
                </button>
                <button
                  type="button"
                  onClick={clearScreenshot}
                  disabled={status === "sending"}
                  className="rounded-field border border-line px-2.5 py-1.5 text-[11.5px] font-medium text-negative disabled:opacity-50"
                >
                  {t("problem.screenshot.remove")}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={status === "sending" || screenshotBusy}
            aria-describedby="report-screenshot-hint report-screenshot-privacy"
            className="mt-2 h-10 w-full rounded-field border border-line bg-paper px-3 text-[12px] font-medium text-ink-soft disabled:opacity-50"
          >
            {screenshotBusy ? t("problem.screenshot.preparing") : t("problem.screenshot.choose")}
          </button>
        )}

        {screenshot && screenshotBusy && (
          <p aria-live="polite" className="mt-1.5 text-[11px] text-ink-faint">
            {t("problem.screenshot.preparing")}
          </p>
        )}
        {screenshot && !screenshotBusy && (
          <p className="mt-1.5 text-[11px] leading-relaxed text-ink-faint">
            {t("problem.screenshot.ready")}
          </p>
        )}
        {screenshotError && (
          <p role="alert" className="mt-1.5 text-[11.5px] leading-relaxed text-negative">
            {t(screenshotError)}
          </p>
        )}
        <p
          id="report-screenshot-privacy"
          className="mt-2 rounded-field border border-warning/20 bg-warning-soft px-2.5 py-2 text-[11px] leading-relaxed text-warning"
        >
          {t("problem.screenshot.privacy")}
        </p>
      </div>

      {errorText && (
        <div
          role="alert"
          className="rounded-field border border-negative/20 bg-negative-soft px-3.5 py-2.5 text-[12px] leading-relaxed text-negative"
        >
          <p>{t(errorText)}</p>
          {errorText === "problem.error.session" && (
            <Link href="/login" className="mt-1.5 inline-block font-medium underline">
              {t("problem.signIn")}
            </Link>
          )}
        </div>
      )}

      <button
        type="submit"
        disabled={status === "sending" || screenshotBusy}
        className="btn-primary h-11 w-full"
      >
        {status === "sending"
          ? t("problem.sending")
          : screenshotBusy
            ? t("problem.screenshot.preparing")
            : t("problem.submit")}
      </button>
    </form>
  );
}
