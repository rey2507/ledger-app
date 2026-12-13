"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { saveTransactionAction, type TxActionState } from "@/lib/actions/transactions";
import {
  ACCOUNT_KIND_LABELS,
  EDITABLE_TX_TYPES,
  METHOD_FOR_ACCOUNT_KIND,
  METHOD_LABELS,
  PAYMENT_METHODS,
  SOURCE_LABELS,
  TX_META,
  isCreditType,
  VERIFICATION_SOURCES,
  VERIFICATION_STATUSES,
  type AccountKind,
  type EditableTxType,
  type PaymentMethod,
} from "@/lib/domain";
import { cn } from "@/lib/format";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import type { TxFormInput } from "@/lib/ledger";
import { formatMoney } from "@/lib/money";
import { Icon, type IconName } from "./icons";

interface AccountOption {
  id: string;
  name: string;
  kind: AccountKind;
}
interface PartyOption {
  id: string;
  name: string;
}
interface CategoryOption {
  id: string;
  name: string;
  kind: "income" | "expense";
}

const TYPE_ICON: Record<EditableTxType, IconName> = {
  money_in: "moneyIn",
  money_out: "moneyOut",
  income: "transactions",
  expense: "moneyOut",
  credit_sale: "edit",
  credit_purchase: "suppliers",
  transfer: "transfer",
};

const initialState: TxActionState = { status: "idle" };

export function TransactionForm({
  locale,
  mode,
  transactionId,
  initial,
  accounts,
  customers,
  suppliers,
  categories,
  recentDescriptions,
}: {
  locale: Locale;
  mode: "create" | "edit";
  transactionId?: string;
  initial: TxFormInput;
  accounts: AccountOption[];
  customers: PartyOption[];
  suppliers: PartyOption[];
  categories: CategoryOption[];
  recentDescriptions?: string[];
}) {
  const t = getTranslator(locale);
  const [state, formAction] = useActionState(saveTransactionAction, initialState);

  const [type, setType] = useState<EditableTxType>(
    (EDITABLE_TX_TYPES as readonly string[]).includes(initial.type)
      ? (initial.type as EditableTxType)
      : "income",
  );
  const [amount, setAmount] = useState(initial.amount);
  const [accountId, setAccountId] = useState(initial.accountId);
  const [counterAccountId, setCounterAccountId] = useState(initial.counterAccountId);
  const [partyId, setPartyId] = useState(initial.partyId);
  const [categoryId, setCategoryId] = useState(initial.categoryId);
  const [method, setMethod] = useState<PaymentMethod | "">(
    (initial.method as PaymentMethod) || "",
  );

  const meta = TX_META[type];
  const errorFor = (field: string) =>
    state.errors?.find((error) => error.field === field)?.code ?? null;
  const errorText = (code: string | null) =>
    code ? t(`error.${code}` as DictKey) : null;

  const partyOptions = meta.needsParty === "customer" ? customers : suppliers;
  const categoryOptions = categories.filter((category) =>
    type === "expense" || type === "credit_purchase"
      ? category.kind === "expense"
      : category.kind === "income",
  );
  const selectedAccount = accounts.find((account) => account.id === accountId);
  const selectedCounter = accounts.find((account) => account.id === counterAccountId);
  const selectedParty = partyOptions.find((party) => party.id === partyId);
  const selectedCategory = categoryOptions.find((category) => category.id === categoryId);

  const parsedAmount = Number((amount || "").replace(/,/g, ""));
  const displayAmount =
    Number.isFinite(parsedAmount) && parsedAmount > 0
      ? formatMoney(Math.round(parsedAmount * 100), locale)
      : null;

  function effectSentence(): string {
    if (!displayAmount || !selectedAccount) return t("form.effect.empty");
    const key = `form.effect.${type}` as DictKey;
    return t(key, {
      amount: displayAmount,
      account: selectedAccount.name,
      party: selectedParty?.name ?? t("form.chooseParty"),
      to: selectedCounter?.name ?? t("form.chooseAccount"),
    });
  }

  function chooseType(next: EditableTxType) {
    setType(next);
    const nextMeta = TX_META[next];
    if (nextMeta.needsParty !== meta.needsParty) setPartyId("");
    if (!nextMeta.needsCategory) setCategoryId("");
    if (!nextMeta.needsAccount) setAccountId("");
    if (next !== "transfer") setCounterAccountId("");
    if (next === "credit_sale" || next === "credit_purchase") setMethod("credit");
    else if (method === "credit") setMethod("");
  }

  function chooseAccount(nextId: string) {
    setAccountId(nextId);
    const account = accounts.find((item) => item.id === nextId);
    if (account && type !== "transfer") setMethod(METHOD_FOR_ACCOUNT_KIND[account.kind]);
  }

  const formError = errorFor("form");
  const formErrorAny = formError ?? (state.status === "error" && !state.errors?.length ? "generic" : null);

  return (
    <form
      action={formAction}
      noValidate
      className="panel overflow-hidden"
      aria-describedby={formErrorAny ? "form-error" : undefined}
    >
      {transactionId && <input type="hidden" name="id" value={transactionId} />}
      <input type="hidden" name="type" value={type} />
      <input type="hidden" name="method" value={method} />

      {formErrorAny && (
        <div
          id="form-error"
          role="alert"
          className="flex items-start gap-2 border-b border-negative/20 bg-negative-soft px-5 py-3 text-[13px] text-negative"
        >
          <Icon name="alert" className="mt-0.5 size-4 shrink-0" />
          {t("form.error.summary")}
        </div>
      )}

      <section className="border-b border-line px-5 py-5 sm:px-6">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13px] font-medium text-ink">{t("form.type")}</h2>
          <span className="text-[11px] text-ink-faint">{t("form.required")}</span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {EDITABLE_TX_TYPES.map((option) => {
            const active = option === type;
            return (
              <label
                key={option}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded-field border p-2.5 transition-colors",
                  active
                    ? "border-brand bg-brand-soft/70 text-brand"
                    : "border-line text-ink-soft hover:border-line-strong hover:bg-paper",
                )}
              >
                <input
                  type="radio"
                  name="typeChoice"
                  value={option}
                  checked={active}
                  onChange={() => chooseType(option)}
                  className="sr-only"
                />
                <Icon name={TYPE_ICON[option]} className="mt-0.5 size-4 shrink-0" />
                <span className="text-[12.5px] font-medium leading-snug">{t(`type.${option}`)}</span>
              </label>
            );
          })}
        </div>
      </section>

      <section className="border-b border-line px-5 py-5 sm:px-6">
        <label htmlFor="amount" className="label">
          {t("form.amount")}
        </label>
        <div className="relative">
          <span className="pointer-events-none absolute start-4 top-1/2 -translate-y-1/2 font-display text-[26px] leading-none text-ink-faint">
            ₹
          </span>
          <input
            id="amount"
            name="amount"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            aria-invalid={errorFor("amount") ? "true" : undefined}
            aria-describedby="amount-hint"
            className="nums h-[68px] w-full rounded-field border border-line-strong bg-surface ps-12 pe-4 font-display text-[32px] leading-none text-ink placeholder:text-line-strong focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/15"
          />
        </div>
        <p id="amount-hint" className="hint">
          {errorText(errorFor("amount")) ?? t("form.amountHint")}
        </p>

        <div className="mt-4 grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="date" className="label">
              {t("form.date")}
            </label>
            <input
              id="date"
              type="date"
              name="date"
              defaultValue={initial.date}
              aria-invalid={errorFor("date") ? "true" : undefined}
              className="field"
            />
            {errorText(errorFor("date")) && (
              <p className="hint text-negative">{errorText(errorFor("date"))}</p>
            )}
          </div>
          <div>
            <label htmlFor="time" className="label">
              {t("form.time")}
            </label>
            <input id="time" type="time" name="time" defaultValue={initial.time} className="field" />
          </div>
        </div>

        {isCreditType(type) && (
          <div className="mt-4">
            <label htmlFor="dueDate" className="label">
              {t("form.dueDate")}{" "}
              <span className="font-normal text-ink-faint">{t("form.optional")}</span>
            </label>
            <input
              id="dueDate"
              type="date"
              name="dueDate"
              defaultValue={initial.dueDate}
              aria-invalid={errorFor("dueDate") ? "true" : undefined}
              className="field"
            />
            <p className="hint">{t("form.dueDateHint")}</p>
          </div>
        )}
      </section>

      <section className="border-b border-line px-5 py-5 sm:px-6">
        <div className="grid gap-4 sm:grid-cols-2">
          {meta.needsParty && (
            <div>
              <label htmlFor="partyId" className="label">
                {meta.needsParty === "customer" ? t("form.party") : t("form.supplier")}
              </label>
              <select
                id="partyId"
                name="partyId"
                value={partyId}
                onChange={(event) => setPartyId(event.target.value)}
                aria-invalid={errorFor("party") ? "true" : undefined}
                className="field"
              >
                <option value="">{t("form.chooseParty")}</option>
                {partyOptions.map((party) => (
                  <option key={party.id} value={party.id}>
                    {party.name}
                  </option>
                ))}
              </select>
              {errorText(errorFor("party")) && (
                <p className="hint text-negative">{errorText(errorFor("party"))}</p>
              )}
            </div>
          )}

          {meta.needsCategory && (
            <div>
              <label htmlFor="categoryId" className="label">
                {t("form.category")}
              </label>
              <select
                id="categoryId"
                name="categoryId"
                value={categoryId}
                onChange={(event) => setCategoryId(event.target.value)}
                aria-invalid={errorFor("category") ? "true" : undefined}
                className="field"
              >
                <option value="">{t("form.chooseCategory")}</option>
                {categoryOptions.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
              {errorText(errorFor("category")) && (
                <p className="hint text-negative">{errorText(errorFor("category"))}</p>
              )}
            </div>
          )}

          {meta.needsAccount && (
            <div>
              <label htmlFor="accountId" className="label">
                {type === "transfer" ? t("form.fromAccount") : t("form.account")}
              </label>
              <select
                id="accountId"
                name="accountId"
                value={accountId}
                onChange={(event) => chooseAccount(event.target.value)}
                aria-invalid={errorFor("account") ? "true" : undefined}
                className="field"
              >
                <option value="">{t("form.chooseAccount")}</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} · {t(`accountKind.${account.kind}`)}
                  </option>
                ))}
              </select>
              {errorText(errorFor("account")) && (
                <p className="hint text-negative">{errorText(errorFor("account"))}</p>
              )}
            </div>
          )}

          {type === "transfer" && (
            <div>
              <label htmlFor="counterAccountId" className="label">
                {t("form.toAccount")}
              </label>
              <select
                id="counterAccountId"
                name="counterAccountId"
                value={counterAccountId}
                onChange={(event) => setCounterAccountId(event.target.value)}
                aria-invalid={errorFor("counterAccount") ? "true" : undefined}
                className="field"
              >
                <option value="">{t("form.chooseAccount")}</option>
                {accounts
                  .filter((account) => account.id !== accountId)
                  .map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name} · {t(`accountKind.${account.kind}`)}
                    </option>
                  ))}
              </select>
              {errorText(errorFor("counterAccount")) && (
                <p className="hint text-negative">{errorText(errorFor("counterAccount"))}</p>
              )}
            </div>
          )}

          {type !== "transfer" && type !== "credit_sale" && type !== "credit_purchase" && (
            <div>
              <label htmlFor="method" className="label">
                {t("form.method")}
              </label>
              <select
                id="method"
                value={method}
                onChange={(event) => setMethod(event.target.value as PaymentMethod)}
                className="field"
              >
                <option value="">{t("form.method")}</option>
                {PAYMENT_METHODS.filter((item) => item !== "credit").map((item) => (
                  <option key={item} value={item}>
                    {t(`method.${item}`)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="mt-4 rounded-field border border-line bg-paper px-3.5 py-3">
          <p className="text-[11px] text-ink-faint">{t("form.creates")}</p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-ink">{effectSentence()}</p>
        </div>
      </section>

      <section className="border-b border-line px-5 py-5 sm:px-6">
        <div className="space-y-4">
          <div>
            <label htmlFor="description" className="label">
              {t("form.description")}
            </label>
            <input
              id="description"
              name="description"
              defaultValue={initial.description}
              placeholder={t("form.descriptionPlaceholder")}
              autoComplete="off"
              list={recentDescriptions?.length ? "description-recent" : undefined}
              aria-invalid={errorFor("description") ? "true" : undefined}
              className="field"
            />
            {recentDescriptions && recentDescriptions.length > 0 && (
              <datalist id="description-recent">
                {recentDescriptions.map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
            )}
            {errorText(errorFor("description")) && (
              <p className="hint text-negative">{errorText(errorFor("description"))}</p>
            )}
          </div>

          {/* Reference and notes are useful occasionally and never required.
              They stay out of the way until asked for, without losing a value
              that an edit already has. */}
          <details className="rounded-field border border-line bg-paper/40 px-3 py-2">
            <summary className="cursor-pointer text-[12px] font-medium text-ink-soft">
              {t("form.moreDetails")}
            </summary>
            <p className="hint">{t("form.moreDetailsHint")}</p>
            <div className="mt-2 grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="referenceNo" className="label">
                  {t("form.reference")} <span className="font-normal text-ink-faint">{t("form.optional")}</span>
                </label>
                <input
                  id="referenceNo"
                  name="referenceNo"
                  defaultValue={initial.referenceNo}
                  placeholder="UPI/4531…"
                  aria-invalid={errorFor("reference") ? "true" : undefined}
                  className="field"
                />
                <p className="hint">{t("form.referenceHint")}</p>
              </div>
              <div>
                <label htmlFor="notes" className="label">
                  {t("form.notes")} <span className="font-normal text-ink-faint">{t("form.optional")}</span>
                </label>
                <textarea
                  id="notes"
                  name="notes"
                  rows={2}
                  defaultValue={initial.notes}
                  placeholder={t("form.notesPlaceholder")}
                  className="field resize-y"
                />
              </div>
            </div>
          </details>
        </div>
      </section>

      <section className="px-5 py-5 sm:px-6">
        <details>
          <summary className="cursor-pointer text-[13px] font-medium text-ink">
            {t("tx.evidence")}
          </summary>
          <p className="mt-0.5 max-w-[64ch] text-[11.5px] leading-relaxed text-ink-faint">
            {t("form.verificationHint")}
          </p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="verificationStatus" className="label">
              {t("tx.verifyTitle")}
            </label>
            <select
              id="verificationStatus"
              name="verificationStatus"
              defaultValue={initial.verificationStatus}
              className="field"
            >
              {VERIFICATION_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(`verify.${status}`)}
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
              defaultValue={initial.verificationSource}
              className="field"
            >
              {VERIFICATION_SOURCES.map((source) => (
                <option key={source} value={source}>
                  {t(`source.${source}`)}
                </option>
              ))}
            </select>
          </div>
            <div className="sm:col-span-2">
              <label htmlFor="evidenceRef" className="label">
                {t("tx.sourceRef")} <span className="font-normal text-ink-faint">{t("form.optional")}</span>
              </label>
              <input
                id="evidenceRef"
                name="evidenceRef"
                defaultValue={initial.evidenceRef}
                className="field"
                placeholder="UPI reference, statement line or note"
              />
            </div>
          </div>
        </details>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-paper/60 px-5 py-3.5 sm:px-6">
        <p className="hidden max-w-[46ch] text-[11px] leading-relaxed text-ink-faint sm:block">
          {meta.hint}
        </p>
        <div className="ms-auto flex items-center gap-2">
          <Link
            href={mode === "edit" && transactionId ? `/transactions/${transactionId}` : "/transactions"}
            className="btn-secondary h-9"
          >
            {t("action.cancel")}
          </Link>
          <SubmitButton
            label={mode === "edit" ? t("action.saveChanges") : t("form.save")}
            pendingLabel={t("action.saving")}
          />
        </div>
      </div>
    </form>
  );
}

function SubmitButton({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className="btn-primary h-9 min-w-[120px]">
      {pending ? pendingLabel : label}
    </button>
  );
}
