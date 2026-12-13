"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { updateBusinessAction, type FormState } from "@/lib/actions/directory";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";

const initial: FormState = { status: "idle" };

export function SettingsForm({
  locale,
  business,
}: {
  locale: Locale;
  business: {
    name: string;
    legal_name: string | null;
    address: string | null;
    phone: string | null;
    email: string | null;
    gstin: string | null;
  };
}) {
  const t = getTranslator(locale);
  const [state, formAction] = useActionState(updateBusinessAction, initial);

  return (
    <form action={formAction} noValidate className="space-y-3">
      <div>
        <label htmlFor="business-name" className="label">
          {t("settings.name")}
        </label>
        <input
          id="business-name"
          name="name"
          defaultValue={business.name}
          className="field"
          aria-invalid={state.field === "name" ? "true" : undefined}
        />
        {state.field === "name" && state.message && (
          <p className="hint text-negative">{t(`error.${state.message}` as DictKey)}</p>
        )}
      </div>

      <div>
        <label htmlFor="business-legal" className="label">
          {t("settings.legalName")}
        </label>
        <input
          id="business-legal"
          name="legalName"
          defaultValue={business.legal_name ?? ""}
          className="field"
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="business-phone" className="label">
            {t("settings.phone")}
          </label>
          <input
            id="business-phone"
            name="phone"
            defaultValue={business.phone ?? ""}
            className="field"
          />
        </div>
        <div>
          <label htmlFor="business-email" className="label">
            {t("settings.email")}
          </label>
          <input
            id="business-email"
            name="email"
            type="email"
            defaultValue={business.email ?? ""}
            aria-invalid={state.field === "email" ? "true" : undefined}
            className="field"
          />
          {state.field === "email" && state.message && (
            <p className="hint text-negative">{t(`error.${state.message}` as DictKey)}</p>
          )}
        </div>
        <div>
          <label htmlFor="business-gstin" className="label">
            {t("settings.gstin")}
          </label>
          <input
            id="business-gstin"
            name="gstin"
            defaultValue={business.gstin ?? ""}
            className="field uppercase"
          />
        </div>
        <div>
          <label htmlFor="business-currency" className="label">
            {t("settings.currency")}
          </label>
          <input
            id="business-currency"
            value="INR — Indian rupee"
            readOnly
            className="field cursor-not-allowed bg-paper text-ink-soft"
          />
        </div>
      </div>

      <div>
        <label htmlFor="business-address" className="label">
          {t("settings.address")}
        </label>
        <textarea
          id="business-address"
          name="address"
          rows={2}
          defaultValue={business.address ?? ""}
          className="field resize-y"
        />
      </div>

      <div className="flex items-center gap-3 pt-1">
        <SaveButton label={t("action.saveChanges")} pending={t("action.saving")} />
        {state.status === "ok" && (
          <span role="status" className="text-[12px] text-positive">
            {t("settings.saved")}
          </span>
        )}
        {state.status === "error" && !state.field && (
          <span className="text-[12px] text-negative">{t("error.generic")}</span>
        )}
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
