"use client";

import { useActionState, useState, useTransition } from "react";
import {
  createPartyFromContactAction,
  ingestContactsAction,
  type ContactsState,
} from "@/lib/actions/acquisition";
import { Icon } from "@/components/icons";
import { formatPhone } from "@/lib/acquisition/phone";
import { getTranslator, type Locale } from "@/lib/i18n";

const INITIAL: ContactsState = { status: "idle", rows: [], skipped: 0, duplicates: 0 };

interface ContactManager {
  select(
    properties: string[],
    options?: { multiple?: boolean },
  ): Promise<{ name?: string[]; tel?: string[] }[]>;
}

function contactManager(): ContactManager | null {
  if (typeof navigator === "undefined") return null;
  const manager = (navigator as unknown as { contacts?: ContactManager }).contacts;
  return manager && typeof manager.select === "function" ? manager : null;
}

/**
 * The platform contact picker.
 *
 * The address book is never read: the browser shows its own picker and returns
 * only what the person tapped. A contact that already matches a record is
 * reported rather than duplicated, and adding one is a separate button.
 */
export function ContactPicker({ locale }: { locale: Locale }) {
  const t = getTranslator(locale);
  const [state, action] = useActionState(ingestContactsAction, INITIAL);
  const [isPending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);

  const pick = async () => {
    setProblem(null);
    const manager = contactManager();
    if (!manager) {
      setProblem(t("sources.contacts.unsupported"));
      return;
    }
    try {
      const selected = await manager.select(["name", "tel"], { multiple: true });
      const contacts = selected
        .map((contact) => ({
          name: contact.name?.[0] ?? "",
          phone: contact.tel?.[0] ?? "",
        }))
        .filter((contact) => contact.phone.trim() !== "");
      if (contacts.length === 0) return;

      const form = new FormData();
      form.set("contacts", JSON.stringify(contacts));
      startTransition(() => action(form));
    } catch {
      setProblem(t("sources.contacts.denied"));
    }
  };

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={pick}
        disabled={isPending}
        className="btn-secondary h-9 text-[12px]"
      >
        <Icon name="phone" className="size-3.5" />
        {t("sources.contacts.pick")}
      </button>

      {problem && <p className="text-[11.5px] text-accent-ink">{problem}</p>}

      {state.status === "error" && state.message !== "notConnected" && (
        <p role="alert" className="text-[11.5px] text-negative">
          {state.message === "empty" ? t("sources.contacts.denied") : t("sources.contacts.unsupported")}
        </p>
      )}

      {state.status === "ok" && (
        <div className="space-y-2">
          <p className="text-[11.5px] text-ink-soft">
            {state.skipped > 0 && t("sources.contacts.skipped", { n: state.skipped })}{" "}
            {state.duplicates > 0 && t("sources.contacts.duplicates", { n: state.duplicates })}
          </p>

          <ul className="divide-y divide-line rounded-field border border-line">
            {state.rows.map((row) => (
              <li key={row.phone} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[12.5px] text-ink">{row.name}</p>
                  <p className="font-mono text-[11px] text-ink-faint">{formatPhone(row.phone)}</p>
                  <p className="mt-0.5 text-[11px] text-ink-soft">
                    {row.existing
                      ? `${t("sources.contacts.existing")}: ${row.existing.name}`
                      : row.ambiguous.length > 0
                        ? t("sources.contacts.ambiguous")
                        : t("sources.contacts.new")}
                  </p>
                </div>

                {!row.existing && row.ambiguous.length === 0 && row.itemId && (
                  <div className="flex gap-1.5">
                    <form action={createPartyFromContactAction}>
                      <input type="hidden" name="kind" value="customer" />
                      <input type="hidden" name="name" value={row.name} />
                      <input type="hidden" name="phone" value={row.phone} />
                      <input type="hidden" name="itemId" value={row.itemId} />
                      <button type="submit" className="btn-ghost h-8 px-2 text-[11.5px]">
                        {t("sources.contacts.addCustomer")}
                      </button>
                    </form>
                    <form action={createPartyFromContactAction}>
                      <input type="hidden" name="kind" value="supplier" />
                      <input type="hidden" name="name" value={row.name} />
                      <input type="hidden" name="phone" value={row.phone} />
                      <input type="hidden" name="itemId" value={row.itemId} />
                      <button type="submit" className="btn-ghost h-8 px-2 text-[11.5px]">
                        {t("sources.contacts.addSupplier")}
                      </button>
                    </form>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
