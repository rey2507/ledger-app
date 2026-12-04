"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { reverseTransactionAction, type TxActionState } from "@/lib/actions/transactions";
import { getTranslator, type Locale } from "@/lib/i18n";
import { Icon } from "./icons";

const initial: TxActionState = { status: "idle" };

export function ReverseDialog({
  id,
  reference,
  locale,
}: {
  id: string;
  reference: string;
  locale: Locale;
}) {
  const t = getTranslator(locale);
  const [open, setOpen] = useState(false);
  const [state, formAction] = useActionState(reverseTransactionAction, initial);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    textareaRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="btn-secondary h-9 text-negative"
      >
        <Icon name="reverse" className="size-4" />
        {t("action.reverse")}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[var(--layer-dialog)] flex items-end justify-center bg-ink/30 p-4 backdrop-blur-[2px] sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reverse-title"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div className="w-full max-w-[460px] rounded-panel border border-line bg-surface p-5 shadow-xl">
            <h2 id="reverse-title" className="font-display text-[23px] leading-tight text-ink">
              {t("tx.reverseTitle")}
            </h2>
            <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">{t("tx.reverseBody")}</p>
            <p className="mt-2 font-mono text-[11px] text-ink-faint">{reference}</p>

            <form action={formAction} className="mt-4">
              <input type="hidden" name="id" value={id} />
              <label htmlFor="reverse-reason" className="label">
                {t("tx.reverseReason")}
              </label>
              <textarea
                ref={textareaRef}
                id="reverse-reason"
                name="reason"
                rows={3}
                className="field resize-y"
                placeholder={t("form.notesPlaceholder")}
              />
              {state.status === "error" && (
                <p className="hint text-negative">{t("error.generic")}</p>
              )}
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" onClick={() => setOpen(false)} className="btn-secondary h-9">
                  {t("action.cancel")}
                </button>
                <ConfirmButton label={t("tx.reverseConfirm")} pending={t("action.saving")} />
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

function ConfirmButton({ label, pending }: { label: string; pending: string }) {
  const status = useFormStatus();
  return (
    <button
      type="submit"
      disabled={status.pending}
      className="inline-flex h-9 items-center justify-center rounded-field bg-negative px-3.5 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60"
    >
      {status.pending ? pending : label}
    </button>
  );
}
