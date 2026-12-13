"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import {
  createPartyAction,
  findDuplicateContact,
  updatePartyAction,
  type FormState,
} from "@/lib/actions/directory";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import { Icon } from "./icons";
import { Modal } from "./modal";

const initial: FormState = { status: "idle" };

type Role = "customer" | "supplier" | "distributor" | "stockist" | "other";

const ROLE_OPTIONS: { role: Role; label: DictKey }[] = [
  { role: "customer", label: "party.roleCustomer" },
  { role: "supplier", label: "party.roleSupplier" },
  { role: "distributor", label: "party.roleDistributor" },
  { role: "stockist", label: "party.roleStockist" },
];

export interface EditableParty {
  id: string;
  kind: "customer" | "supplier";
  name: string;
  contact_person: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  address: string | null;
  notes: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  city_status: "known" | "unknown" | "unreviewed";
  roles: Role[];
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
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);

  // One contact holds every relationship it has. Ticking both financial sides
  // creates two accounts on one person; it never asks for a second contact.
  const [roles, setRoles] = useState<Set<Role>>(
    () => new Set<Role>(party?.roles?.length ? party.roles : [kind]),
  );
  const primary: "customer" | "supplier" = roles.has("customer") ? "customer" : "supplier";

  const [duplicate, setDuplicate] = useState<{
    id: string;
    name: string;
    kind: "customer" | "supplier";
  } | null>(null);

  function toggleRole(role: Role) {
    setRoles((current) => {
      const next = new Set(current);
      if (next.has(role)) next.delete(role);
      else next.add(role);
      return next;
    });
  }

  // A warning only. It never blocks the save and it never merges anyone.
  async function checkDuplicate() {
    const name = nameRef.current?.value ?? "";
    const phone = phoneRef.current?.value ?? "";
    if (!name.trim() && !phone.trim()) {
      setDuplicate(null);
      return;
    }
    try {
      setDuplicate(await findDuplicateContact(name, phone, party?.id ?? ""));
    } catch {
      setDuplicate(null);
    }
  }

  // Contact Picker is a user gesture with its own permission prompt, and only
  // on browsers that support it. Nothing is read in the background, and a
  // refusal changes nothing.
  const canPickContact = typeof navigator !== "undefined" && "contacts" in navigator;
  async function pickContact() {
    const picker = (navigator as Navigator & {
      contacts?: {
        select: (
          properties: string[],
          options?: { multiple?: boolean },
        ) => Promise<{ name?: string[]; tel?: string[] }[]>;
      };
    }).contacts;
    if (!picker) return;
    try {
      const [contact] = await picker.select(["name", "tel"], { multiple: false });
      if (!contact) return;
      if (contact.name?.[0] && nameRef.current && !nameRef.current.value) {
        nameRef.current.value = contact.name[0];
      }
      if (contact.tel?.[0] && phoneRef.current && !phoneRef.current.value) {
        phoneRef.current.value = contact.tel[0].replace(/\s+/g, "");
      }
    } catch {
      // Permission denied or the picker closed: nothing to change.
    }
  }

  useEffect(() => {
    if (state.status === "ok") {
      router.refresh();
      onDone();
    }
  }, [state.status, router, onDone]);

  const errorText = state.status === "error" && state.message
    ? t(`error.${state.message}` as DictKey)
    : null;
  const fieldError = (field: string) =>
    state.status === "error" && state.field === field && errorText ? (
      <p className="hint text-negative">{errorText}</p>
    ) : null;

  return (
    <form action={formAction} noValidate className="space-y-3">
      {party && <input type="hidden" name="id" value={party.id} />}
      <input type="hidden" name="kind" value={primary} />

      <div>
        <label htmlFor="party-name" className="label">
          {t("party.name")}
        </label>
        <input
          ref={nameRef}
          id="party-name"
          name="name"
          defaultValue={party?.name ?? ""}
          autoFocus
          onBlur={checkDuplicate}
          className="field"
          aria-invalid={state.field === "name" ? "true" : undefined}
        />
        {fieldError("name")}
      </div>

      <div>
        <label htmlFor="party-phone" className="label">
          {t("party.phone")}
        </label>
        <div className="flex gap-2">
          <input
            ref={phoneRef}
            id="party-phone"
            name="phone"
            defaultValue={party?.phone ?? ""}
            onBlur={checkDuplicate}
            className="field"
            inputMode="tel"
            autoComplete="tel"
          />
          {canPickContact && (
            <button
              type="button"
              onClick={pickContact}
              className="btn-secondary h-10 shrink-0 px-3 text-[12px]"
              title={t("party.pickContactHint")}
            >
              {t("party.pickContact")}
            </button>
          )}
        </div>
      </div>

      {duplicate && (
        <div className="rounded-field border border-accent/30 bg-accent-soft/60 px-3 py-2.5">
          <p className="text-[12px] font-medium text-ink">
            {t("party.duplicateTitle", { name: duplicate.name })}
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
            {t("party.duplicateBody")}
          </p>
          <Link
            href={`/${duplicate.kind === "customer" ? "customers" : "suppliers"}/${duplicate.id}`}
            className="mt-1.5 inline-block text-[11.5px] font-medium text-brand underline-offset-2 hover:underline"
          >
            {t("party.duplicateOpen")}
          </Link>
        </div>
      )}

      <fieldset>
        <legend className="label">{t("party.roles")}</legend>
        <div className="grid grid-cols-2 gap-1.5">
          {ROLE_OPTIONS.map((option) => (
            <label
              key={option.role}
              className="flex cursor-pointer items-center gap-2 rounded-field border border-line bg-paper/40 px-2.5 py-2 text-[12.5px] text-ink"
            >
              <input
                type="checkbox"
                name="role"
                value={option.role}
                checked={roles.has(option.role)}
                onChange={() => toggleRole(option.role)}
                className="size-4 shrink-0 accent-[var(--color-brand)]"
              />
              <span className="truncate">{t(option.label)}</span>
            </label>
          ))}
        </div>
        <p className="hint">{t("party.rolesHint")}</p>
        {fieldError("roles")}
      </fieldset>

      <div>
        <label htmlFor="party-city" className="label">
          {t("party.city")}
        </label>
        <input
          id="party-city"
          name="city"
          defaultValue={party?.city ?? ""}
          className="field"
          aria-invalid={state.field === "city" ? "true" : undefined}
        />
        <label className="mt-1.5 flex cursor-pointer items-center gap-2 text-[12px] text-ink-soft">
          <input
            type="checkbox"
            name="cityUnknown"
            value="1"
            defaultChecked={party?.city_status === "unknown"}
            className="size-4 accent-[var(--color-brand)]"
          />
          {t("party.cityUnknown")}
        </label>
        <p className="hint">{t("party.cityHint")}</p>
        {fieldError("city")}
      </div>

      {/* Two fields is all the ledger needs to start tracking a balance. The
          rest is real but rarely known at first contact, so it waits in one
          disclosure instead of blocking the save. */}
      <details className="rounded-field border border-line bg-paper/40 px-3 py-2">
        <summary className="cursor-pointer text-[12px] font-medium text-ink-soft">
          {t("form.moreDetails")}
        </summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="party-state" className="label">
              {t("party.state")}
            </label>
            <input
              id="party-state"
              name="state"
              defaultValue={party?.state ?? ""}
              className="field"
            />
          </div>
          <div>
            <label htmlFor="party-pincode" className="label">
              {t("party.pincode")}
            </label>
            <input
              id="party-pincode"
              name="pincode"
              defaultValue={party?.pincode ?? ""}
              className="field"
              inputMode="numeric"
              maxLength={6}
              aria-invalid={state.field === "pincode" ? "true" : undefined}
            />
            {fieldError("pincode")}
          </div>
          <div>
            <label htmlFor="party-alias" className="label">
              {t("party.alsoCalled")}
            </label>
            <input
              id="party-alias"
              name="alias"
              className="field"
              placeholder={t("party.alsoCalledHint")}
              aria-invalid={state.field === "alias" ? "true" : undefined}
            />
            {fieldError("alias")}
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

        <div className="mt-3">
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

        <div className="mt-3">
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
      </details>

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
