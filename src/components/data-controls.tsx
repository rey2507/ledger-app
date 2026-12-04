"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { requestDeletionAction } from "@/lib/actions/data";
import {
  DELETION_SCOPES,
  type DeletionScope,
  type DeletionState,
} from "@/lib/data-requests";
import { formatDate, getTranslator, type DictKey, type Locale } from "@/lib/i18n";

const INITIAL: DeletionState = { status: "idle" };

const SCOPE_LABEL: Record<DeletionScope, DictKey> = {
  account: "data.scope.account",
  records: "data.scope.records",
  both: "data.scope.both",
};

const SCOPE_BODY: Record<DeletionScope, DictKey> = {
  account: "data.accountBody",
  records: "data.recordsBody",
  both: "data.closureBody",
};

const ERRORS: Record<string, DictKey> = {
  unauthenticated: "data.errAuth",
  forbidden: "data.errForbidden",
  confirm: "data.errConfirm",
  acknowledge: "data.errAck",
  pending: "data.errPending",
  generic: "data.errGeneric",
};

export function DataControls({
  locale,
  canRequestClosure,
  pendingRequest,
}: {
  locale: Locale;
  canRequestClosure: boolean;
  pendingRequest: { at: string } | null;
}) {
  const t = getTranslator(locale);
  const [state, formAction] = useActionState(requestDeletionAction, INITIAL);
  // React resets the form after a server action returns. The action sends the
  // chosen scope back with an error, and the radio group is keyed by it, so a
  // mistyped confirmation cannot silently move the request to another scope.
  const chosenScope: DeletionScope =
    state.status === "error" && state.scope ? state.scope : "account";

  return (
    <div className="space-y-5">
      <div>
        <p className="text-[13px] font-medium text-ink">{t("data.exportTitle")}</p>
        <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">{t("data.exportHint")}</p>
        <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
          <a
            href="/api/export?dataset=transactions"
            download
            className="btn-secondary h-10 justify-center sm:h-9"
          >
            {t("data.exportEntries")}
          </a>
          <a
            href="/api/export?dataset=lines"
            download
            className="btn-secondary h-10 justify-center sm:h-9"
          >
            {t("data.exportLines")}
          </a>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">{t("data.exportNote")}</p>
      </div>

      <div className="border-t border-line pt-4">
        <p className="text-[13px] font-medium text-ink">{t("data.closureTitle")}</p>
        <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">{t("data.closureBody")}</p>

        <dl className="mt-3 space-y-2.5">
          {(["account", "records"] as const).map((scope) => (
            <div key={scope} className="rounded-field border border-line bg-paper px-3 py-2">
              <dt className="text-[12px] font-medium text-ink">{t(SCOPE_LABEL[scope])}</dt>
              <dd className="mt-0.5 text-[11px] leading-relaxed text-ink-faint">
                {t(SCOPE_BODY[scope])}
              </dd>
            </div>
          ))}
        </dl>

        {state.status === "ok" ? (
          <p
            role="status"
            className="mt-3 rounded-field border border-positive/25 bg-positive-soft px-3 py-2 text-[12px] leading-relaxed text-positive"
          >
            {t("data.ok", { date: formatDate(state.at, locale, "long") })}
          </p>
        ) : pendingRequest ? (
          <p
            role="status"
            className="mt-3 rounded-field border border-line bg-paper px-3 py-2 text-[12px] leading-relaxed text-ink-soft"
          >
            {t("data.pending", { date: formatDate(pendingRequest.at, locale, "long") })}
          </p>
        ) : canRequestClosure ? (
          <details className="mt-3 rounded-field border border-line bg-paper">
            <summary className="cursor-pointer select-none px-3.5 py-2.5 text-[12.5px] font-medium text-ink-soft">
              {t("data.requestTitle")}
            </summary>
            <form
              action={formAction}
              className="space-y-3 border-t border-line px-3.5 py-3"
            >
              <p className="text-[11px] leading-relaxed text-ink-faint">{t("data.requestHint")}</p>

              <fieldset key={state.status === "error" ? state.message : "scope"}>
                <legend className="label">{t("data.scope")}</legend>
                <div className="space-y-1.5">
                  {DELETION_SCOPES.map((option) => (
                    <label
                      key={option}
                      className="flex items-start gap-2 rounded-field px-1.5 py-1 text-[12px] text-ink-soft"
                    >
                      <input
                        type="radio"
                        name="scope"
                        value={option}
                        defaultChecked={chosenScope === option}
                        className="mt-[3px] size-3.5 accent-[var(--color-brand-solid)]"
                      />
                      <span>{t(SCOPE_LABEL[option])}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div>
                <label htmlFor="deletion-note" className="label">
                  {t("data.note")}
                </label>
                <textarea
                  id="deletion-note"
                  name="note"
                  rows={2}
                  maxLength={600}
                  className="field resize-y"
                />
              </div>

              <div>
                <label htmlFor="deletion-confirm" className="label">
                  {t("data.confirmLabel")}
                </label>
                <input
                  id="deletion-confirm"
                  name="confirm"
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  placeholder="DELETE"
                  required
                  className="field h-10 font-mono uppercase tracking-wide"
                />
              </div>

              <label className="flex items-start gap-2 text-[11px] leading-relaxed text-ink-soft">
                <input
                  type="checkbox"
                  name="acknowledge"
                  required
                  className="mt-[2px] size-3.5 shrink-0 accent-[var(--color-brand-solid)]"
                />
                <span>{t("data.ack")}</span>
              </label>

              {state.status === "error" && (
                <p role="alert" className="text-[12px] leading-relaxed text-negative">
                  {t(ERRORS[state.message] ?? "data.errGeneric")}
                </p>
              )}

              <SubmitButton label={t("data.submit")} pending={t("data.submitting")} />
            </form>
          </details>
        ) : (
          <p className="mt-3 text-[11.5px] leading-relaxed text-ink-faint">
            {t("data.ownerOnly")}
          </p>
        )}
      </div>
    </div>
  );
}

function SubmitButton({ label, pending }: { label: string; pending: string }) {
  const { pending: isPending } = useFormStatus();
  return (
    <button type="submit" disabled={isPending} className="btn-secondary h-10 sm:h-9">
      {isPending ? pending : label}
    </button>
  );
}
