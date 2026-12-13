/**
 * Declarative form schemas.
 *
 * A form is data, not JSX, for two reasons: a server page can decide which
 * fields matter for the action the person chose, and the rules can be tested
 * without a browser. The client component renders only the fields whose
 * `showWhen` condition holds, but keeps every value in state, so hiding a field
 * never loses what was typed.
 */
import { parseAmount } from "../money";

export type FieldKind = "text" | "money" | "integer" | "select" | "date" | "textarea";

export interface FieldCondition {
  field: string;
  equals?: string;
  notEmpty?: boolean;
}

export interface FieldOption {
  value: string;
  label: string;
  detail?: string;
  /** Values this option supplies to other fields (an invoice's amount, party…). */
  meta?: Record<string, string>;
}

export interface DynamicField {
  name: string;
  label: string;
  kind: FieldKind;
  placeholder?: string;
  help?: string;
  required?: boolean;
  options?: FieldOption[];
  /** Recent values, offered as chips or datalist entries. */
  suggestions?: string[];
  inputMode?: "text" | "decimal" | "numeric" | "tel" | "email" | "url";
  maxLength?: number;
  min?: number;
  max?: number;
  defaultValue?: string;
  showWhen?: FieldCondition;
  /** target field -> option.meta key, filled only when the target is empty. */
  autoFill?: Record<string, string>;
  validateAs?: "vpa" | "money" | "integer" | "text";
}

export interface DynamicFormSchema {
  fields: DynamicField[];
  submitLabel: string;
  cancelHref?: string;
  /** A financial action is confirmed, never submitted on one tap. */
  confirm?: { title: string; body: string };
}

export type FormValues = Record<string, string>;

export function initialValues(fields: DynamicField[]): FormValues {
  const values: FormValues = {};
  for (const field of fields) values[field.name] = field.defaultValue ?? "";
  return values;
}

export function isFieldVisible(field: DynamicField, values: FormValues): boolean {
  if (!field.showWhen) return true;
  const current = values[field.showWhen.field] ?? "";
  if (field.showWhen.notEmpty) return current.trim() !== "";
  if (field.showWhen.equals !== undefined) return current === field.showWhen.equals;
  return true;
}

export function visibleFields(fields: DynamicField[], values: FormValues): DynamicField[] {
  return fields.filter((field) => isFieldVisible(field, values));
}

export type FieldError =
  | "required"
  | "money"
  | "integer"
  | "vpa"
  | "range"
  | "length"
  | "select";

/** Validates one field; null means valid. */
export function validateField(field: DynamicField, raw: string): FieldError | null {
  const value = String(raw ?? "").trim();

  if (!value) return field.required ? "required" : null;
  if (field.kind === "select") {
    if (!field.options?.some((option) => option.value === value)) return "select";
    return null;
  }
  if (field.maxLength && value.length > field.maxLength) return "length";
  if (field.kind === "money" || field.validateAs === "money") {
    const parsed = parseAmount(value);
    if (!parsed.ok || parsed.minor <= 0) return "money";
    if (field.min !== undefined && parsed.minor < field.min) return "range";
    if (field.max !== undefined && parsed.minor > field.max) return "range";
    return null;
  }
  if (field.kind === "integer" || field.validateAs === "integer") {
    if (!/^-?\d+$/.test(value)) return "integer";
    const number = Number(value);
    if (field.min !== undefined && number < field.min) return "range";
    if (field.max !== undefined && number > field.max) return "range";
    return null;
  }
  if (field.validateAs === "vpa") {
    const at = value.split("@");
    if (at.length !== 2 || !at[0] || !at[1]) return "vpa";
    return null;
  }
  return null;
}

export function validateValues(
  fields: DynamicField[],
  values: FormValues,
): Record<string, FieldError> {
  const errors: Record<string, FieldError> = {};
  for (const field of visibleFields(fields, values)) {
    const error = validateField(field, values[field.name] ?? "");
    if (error) errors[field.name] = error;
  }
  return errors;
}

/**
 * Smart defaults from the field that was just chosen.
 *
 * Only empty targets are filled: a person who typed a description and then
 * picked the bill keeps their words. An explicit clear is still honoured.
 */
export function applyAutoFill(
  fields: DynamicField[],
  changed: string,
  values: FormValues,
): FormValues {
  const field = fields.find((entry) => entry.name === changed);
  if (!field?.autoFill) return values;
  const option = field.options?.find((entry) => entry.value === values[changed]);
  if (!option?.meta) return values;

  const next = { ...values };
  for (const [target, metaKey] of Object.entries(field.autoFill)) {
    const supplied = option.meta[metaKey];
    if (supplied === undefined) continue;
    if (!String(next[target] ?? "").trim()) next[target] = supplied;
  }
  return next;
}

/** The fields the confirmation sentence should name, e.g. amount and payee. */
export function confirmationFacts(
  schema: DynamicFormSchema,
  values: FormValues,
): { label: string; value: string }[] {
  return visibleFields(schema.fields, values)
    .filter((field) => values[field.name]?.trim())
    .map((field) => {
      const raw = values[field.name];
      const option = field.options?.find((entry) => entry.value === raw);
      return { label: field.label, value: option?.label ?? raw };
    });
}
