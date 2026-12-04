"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { createAccountAction, type FormState } from "@/lib/actions/directory";
import { ACCOUNT_KINDS, ACCOUNT_KIND_LABELS } from "@/lib/domain";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import { Icon } from "./icons";
import { Modal } from "./modal";

const initial: FormState = { status: "idle" };

export function AccountDialog({ locale }: { locale: Locale }) {
  const t = getTranslator(locale);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-primary h-9">
        <Icon name="plus" className="size-4" />
        {t("account.new")}
      </button>

      {open && (
        <Modal
          title={t("account.new")}
          description={t("account.newHint")}
          onClose={() => setOpen(false)}
        >
          <AccountForm locale={locale} onDone={() => setOpen(false)} />
        </Modal>
      )}
    </>
  );
}

function AccountForm({ locale, onDone }: { locale: Locale; onDone: () => void }) {
  const t = getTranslator(locale);
  const router = useRouter();
  const [state, formAction] = useActionState(createAccountAction, initial);

  useEffect(() => {
    if (state.status === "ok") {
      router.refresh();
      onDone();
    }
  }, [state.status, router, onDone]);

  const errorText = state.status === "error" && state.message
    ? t(`error.${state.message}` as DictKey)
    : null;

  return (
    <form action={formAction} noValidate className="space-y-3">
      <div>
        <label htmlFor="account-name" className="label">
          {t("account.name")}
        </label>
        <input
          id="account-name"
          name="name"
          className="field"
          placeholder="Cash counter"
          aria-invalid={state.field === "name" ? "true" : undefined}
        />
        {state.field === "name" && errorText && <p className="hint text-negative">{errorText}</p>}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="account-kind" className="label">
            {t("account.kind")}
          </label>
          <select id="account-kind" name="kind" defaultValue="cash" className="field">
            {ACCOUNT_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {ACCOUNT_KIND_LABELS[kind]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="account-institution" className="label">
            {t("account.institution")}
          </label>
          <input id="account-institution" name="institution" className="field" />
        </div>
        <div>
          <label htmlFor="account-masked" className="label">
            {t("account.masked")}
          </label>
          <input
            id="account-masked"
            name="masked"
            maxLength={4}
            inputMode="numeric"
            className="field nums"
            placeholder="4821"
          />
        </div>
        <div>
          <label htmlFor="account-opening" className="label">
            {t("account.opening")}
          </label>
          <input
            id="account-opening"
            name="opening"
            inputMode="decimal"
            className="field nums"
            placeholder="0.00"
            aria-invalid={state.field === "opening" ? "true" : undefined}
          />
          {state.field === "opening" && errorText && (
            <p className="hint text-negative">{errorText}</p>
          )}
        </div>
        <div>
          <label htmlFor="account-opening-date" className="label">
            {t("account.openingDate")}
          </label>
          <input
            id="account-opening-date"
            name="openingDate"
            type="date"
            className="field"
          />
        </div>
      </div>

      <p className="rounded-field border border-line bg-paper px-3 py-2 text-[11px] leading-relaxed text-ink-faint">
        {t("account.notConnectedHint")}
      </p>

      {state.status === "error" && !state.field && (
        <p className="text-[12px] text-negative">{errorText ?? t("error.generic")}</p>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onDone} className="btn-secondary h-9">
          {t("action.cancel")}
        </button>
        <SubmitButton label={t("action.add")} pending={t("action.saving")} />
      </div>
    </form>
  );
}

function SubmitButton({ label, pending }: { label: string; pending: string }) {
  const { pending: isPending } = useFormStatus();
  return (
    <button type="submit" disabled={isPending} className="btn-primary h-9">
      {isPending ? pending : label}
    </button>
  );
}
