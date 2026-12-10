export function normalizeIndianPhone(value: unknown): string {
  if (typeof value !== "string") throw new Error("Phone must be an Indian mobile number");
  const compact = value.replace(/[\s-]/g, "");
  if (/^[6-9]\d{9}$/.test(compact)) return `+91${compact}`;
  if (/^\+91[6-9]\d{9}$/.test(compact)) return compact;
  throw new Error("Phone must be an Indian mobile number with 10 digits");
}
