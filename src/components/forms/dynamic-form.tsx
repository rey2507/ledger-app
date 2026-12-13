"use client";

import { useMemo, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { cn } from "@/lib/format";
import { getTranslator, type Locale } from "@/lib/i18n";
import {
  applyAutoFill,
  confirmationFacts,
  initialValues,
  visibleFields,
  validateField,
  validateValues,
  type DynamicField,
  type DynamicFormSchema,
  type FieldError,
  type FormValues,
} from "@/lib/forms/schema";
import { Icon } from "../icons";

/**
 * One form renderer for every business action.
 *
 * It shows only the fields that apply to the current choice, keeps every value
 * in state so a conditional field losing focus does not lose data, validates
 * inline, and puts a confirmation step in front of anything that moves money.
 */
export function DynamicForm({
  schema,
  locale,
  action,
  hidden,
  initial,
  compact,
}: {
  schema: DynamicFormSchema;
  locale: Locale;
  action: (formData: FormData) => void | Promise<void>;
  hidden?: Record<string, string>;
  /** Values handed over from another screen, such as a customer and balance. */
  initial?: FormValues;
  compact?: boolean;
}) {
  const t = getTranslator(locale);
  const formRef = useRef<HTMLFormElement>(null);
  const confirmedRef = useRef(false);
  const [values, setValues] = useState<FormValues>(() => ({
    ...initialValues(schema.fields),
    ...initial,
  }));
  const [errors, setErrors] = useState<Record<string, FieldError>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [confirming, setConfirming] = useState(false);
  const [filters, setFilters] = useState<Record<string, string>>({});

  const shown = useMemo(() => visibleFields(schema.fields, values), [schema.fields, values]);
  const facts = useMemo(
    () => (schema.confirm ? confirmationFacts(schema, values) : []),
    [schema, values],
  );

  const update = (field: DynamicField, raw: string) => {
    setValues((current) => {
      const next = { ...current, [field.name]: raw };
      return applyAutoFill(schema.fields, field.name, next);
    });
    if (touched[field.name]) {
      setErrors((current) => {
        const next = { ...current };
        const error = validateField(field, raw);
        if (error) next[field.name] = error;
        else delete next[field.name];
        return next;
      });
    }
  };

  const blur = (field: DynamicField) => {
    setTouched((current) => ({ ...current, [field.name]: true }));
    const error = validateField(field, values[field.name] ?? "");
    setErrors((current) => {
      const next = { ...current };
      if (error) next[field.name] = error;
      else delete next[field.name];
      return next;
    });
  };

  const focusFirstError = (nextErrors: Record<string, FieldError>) => {
    const first = shown.find((field) => nextErrors[field.name]);
    if (!first) return;
    const element = formRef.current?.elements.namedItem(first.name);
    if (element instanceof HTMLElement) element.focus();
  };

  return (
    <form
      ref={formRef}
      action={action}
      noValidate
      onSubmit={(event) => {
        if (confirmedRef.current) {
          confirmedRef.current = false;
          return;
        }
        const nextErrors = validateValues(schema.fields, values);
        setErrors(nextErrors);
        setTouched(
          Object.fromEntries(shown.map((field) => [field.name, true])) as Record<string, boolean>,
        );
        if (Object.keys(nextErrors).length > 0) {
          event.preventDefault();
          focusFirstError(nextErrors);
          return;
        }
        if (schema.confirm) {
          event.preventDefault();
          setConfirming(true);
        }
      }}
      className="space-y-3"
    >
      {Object.entries(hidden ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}

      {shown.map((field) => (
        <Field
          key={field.name}
          field={field}
          value={values[field.name] ?? ""}
          error={touched[field.name] ? errors[field.name] : undefined}
          filter={filters[field.name] ?? ""}
          onFilter={(value) => setFilters((current) => ({ ...current, [field.name]: value }))}
          onChange={(value) => update(field, value)}
          onBlur={() => blur(field)}
          t={t}
        />
      ))}

      {confirming && schema.confirm && (
        <div className="rounded-field border border-brand/25 bg-brand-soft/50 p-3">
          <p className="text-[13px] font-medium text-ink">{schema.confirm.title}</p>
          <dl className="mt-2 space-y-1">
            {facts.map((fact) => (
              <div key={fact.label} className="flex items-baseline justify-between gap-3">
                <dt className="text-[11.5px] text-ink-faint">{fact.label}</dt>
                <dd className="min-w-0 truncate text-[12.5px] text-ink">{fact.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[11px] leading-relaxed text-ink-soft">{schema.confirm.body}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary h-9"
              onClick={() => {
                confirmedRef.current = true;
                formRef.current?.requestSubmit();
              }}
            >
              {t("form.confirmAction")}
            </button>
            <button type="button" className="btn-secondary h-9" onClick={() => setConfirming(false)}>
              {t("form.edit")}
            </button>
          </div>
        </div>
      )}

      {!confirming && (
        <div className={cn("flex flex-wrap items-center gap-2", compact ? "" : "pt-1")}>
          <SubmitButton label={schema.submitLabel} pending={t("action.saving")} />
          {schema.cancelHref && (
            <a href={schema.cancelHref} className="btn-secondary h-9">
              {t("action.cancel")}
            </a>
          )}
        </div>
      )}
    </form>
  );
}

type Translator = ReturnType<typeof getTranslator>;

function Field({
  field,
  value,
  error,
  filter,
  onFilter,
  onChange,
  onBlur,
  t,
}: {
  field: DynamicField;
  value: string;
  error?: FieldError;
  filter: string;
  onFilter: (value: string) => void;
  onChange: (value: string) => void;
  onBlur: () => void;
  t: Translator;
}) {
  const id = `field-${field.name}`;
  const describedBy = field.help || error ? `${id}-hint` : undefined;
  const common = {
    id,
    name: field.name,
    value,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      onChange(event.target.value),
    onBlur,
    "aria-invalid": error ? ("true" as const) : undefined,
    "aria-describedby": describedBy,
    className: cn("field", error && "border-negative"),
  };

  const options = useMemo(() => {
    if (!field.options) return [];
    const needle = filter.trim().toLowerCase();
    if (!needle) return field.options;
    return field.options.filter(
      (option) =>
        option.label.toLowerCase().includes(needle) ||
        option.value.toLowerCase().includes(needle) ||
        option.detail?.toLowerCase().includes(needle),
    );
  }, [field.options, filter]);

  const selectedVisible = options.some((option) => option.value === value);

  return (
    <div>
      <label htmlFor={id} className="label">
        {field.label}
        {field.required && (
          <span aria-hidden="true" className="ml-1 text-negative">
            *
          </span>
        )}
      </label>

      {field.kind === "select" ? (
        <>
          {(field.options?.length ?? 0) > 10 && (
            <div className="relative mb-1.5">
              <Icon
                name="search"
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-faint"
              />
              <input
                type="search"
                value={filter}
                onChange={(event) => onFilter(event.target.value)}
                placeholder={t("form.searchOptions")}
                aria-label={`${t("form.searchOptions")} — ${field.label}`}
                className="field h-9 pl-8 text-[13px]"
              />
            </div>
          )}
          <select {...common} className={cn("field", error && "border-negative")}>
            <option value="">{field.placeholder ?? t("form.choose")}</option>
            {!selectedVisible && value && (
              <option value={value}>{value}</option>
            )}
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </>
      ) : field.kind === "textarea" ? (
        <textarea {...common} rows={2} placeholder={field.placeholder} maxLength={field.maxLength} />
      ) : (
        <input
          {...common}
          type={field.kind === "date" ? "date" : "text"}
          inputMode={field.inputMode}
          placeholder={field.placeholder}
          maxLength={field.maxLength}
          autoComplete="off"
          list={field.suggestions?.length ? `${id}-list` : undefined}
        />
      )}

      {field.suggestions && field.suggestions.length > 0 && field.kind === "text" && (
        <>
          <datalist id={`${id}-list`}>
            {field.suggestions.map((suggestion) => (
              <option key={suggestion} value={suggestion} />
            ))}
          </datalist>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {field.suggestions.slice(0, 4).map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => onChange(suggestion)}
                className="rounded-full border border-line bg-paper px-2 py-[2px] text-[10.5px] text-ink-soft hover:border-brand/30 hover:text-brand"
              >
                {suggestion}
              </button>
            ))}
          </div>
        </>
      )}

      {(field.help || error) && (
        <p
          id={`${id}-hint`}
          className={cn("hint", error && "text-negative")}
          role={error ? "alert" : undefined}
        >
          {error ? t(`form.error.${error}`) : field.help}
        </p>
      )}
    </div>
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
