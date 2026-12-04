"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { createPartyAction, updatePartyAction, type FormState } from "@/lib/actions/directory";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import { Icon } from "./icons";
import { Modal } from "./modal";

const initial: FormState = { status: "idle" };

export interface EditableParty {
  id: string;
  name: string;
  contact_person: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  address: string | null;
  notes: string | null;
}

export function PartyDialog({
  kind,
  locale,
  party,
  trigger,
}: {
  kind: "customer" | "supplier";
  locale: Locale;
  party?: EditableParty;
  trigger?: { label: string; variant: "primary" | "secondary" };
}) {
  const t = getTranslator(locale);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={trigger?.variant === "primary" ? "btn-primary h-9" : "btn-secondary h-9"}
      >
        {!party && <Icon name="plus" className="size-4" />}
        {trigger?.label ?? t(kind === "customer" ? "party.newCustomer" : "party.newSupplier")}
      </button>

      {open && (
        <Modal
          title={
            party
              ? t("action.edit")
              : t(kind === "customer" ? "party.newCustomer" : "party.newSupplier")
          }
          description={t("party.emptyHint")}
          onClose={() => setOpen(false)}
        >
          <PartyForm
            kind={kind}
            locale={locale}
            party={party}
            onDone={() => setOpen(false)}
          />
        </Modal>
      )}
    </>
  );
}

function PartyForm({
  kind,
  locale,
  party,
  onDone,
}: {
  kind: "customer" | "supplier";
  locale: Locale;
  party?: EditableParty;
  onDone: () => void;
}) {
  const t = getTranslator(locale);
  const router = useRouter();
  const [state, formAction] = useActionState(
    party ? updatePartyAction : createPartyAction,
    initial,
  );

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
      {party && <input type="hidden" name="id" value={party.id} />}
      <input type="hidden" name="kind" value={kind} />

      <div>
        <label htmlFor="party-name" className="label">
          {t("party.name")}
        </label>
        <input
          id="party-name"
          name="name"
          defaultValue={party?.name ?? ""}
          className="field"
          aria-invalid={state.field === "name" ? "true" : undefined}
        />
        {state.field === "name" && errorText && <p className="hint text-negative">{errorText}</p>}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="party-phone" className="label">
            {t("party.phone")}
          </label>
          <input
            id="party-phone"
            name="phone"
            defaultValue={party?.phone ?? ""}
            className="field"
            inputMode="tel"
          />
        </div>
        <div>
          <label htmlFor="party-contact" className="label">
            {t("party.contactPerson")}
          </label>
          <input
            id="party-contact"
            name="contactPerson"
            defaultValue={party?.contact_person ?? ""}
            className="field"
          />
        </div>
        <div>
          <label htmlFor="party-email" className="label">
            {t("party.email")}
          </label>
          <input
            id="party-email"
            name="email"
            type="email"
            defaultValue={party?.email ?? ""}
            className="field"
          />
        </div>
        <div>
          <label htmlFor="party-gstin" className="label">
            {t("party.gstin")}
          </label>
          <input
            id="party-gstin"
            name="gstin"
            defaultValue={party?.gstin ?? ""}
            className="field uppercase"
          />
        </div>
      </div>

      <div>
        <label htmlFor="party-address" className="label">
          {t("party.address")}
        </label>
        <textarea
          id="party-address"
          name="address"
          rows={2}
          defaultValue={party?.address ?? ""}
          className="field resize-y"
        />
      </div>

      <div>
        <label htmlFor="party-notes" className="label">
          {t("party.notes")}
        </label>
        <textarea
          id="party-notes"
          name="notes"
          rows={2}
          defaultValue={party?.notes ?? ""}
          className="field resize-y"
        />
      </div>

      {state.status === "error" && !state.field && (
        <p className="text-[12px] text-negative">{errorText ?? t("error.generic")}</p>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onDone} className="btn-secondary h-9">
          {t("action.cancel")}
        </button>
        <SaveButton label={party ? t("action.saveChanges") : t("action.add")} pending={t("action.saving")} />
      </div>
    </form>
  );
}

function SaveButton({ label, pending }: { label: string; pending: string }) {
  const { pending: isPending } = useFormStatus();
  return (
    <button type="submit" disabled={isPending} className="btn-primary h-9">
      {isPending ? pending : label}
    </button>
  );
}
