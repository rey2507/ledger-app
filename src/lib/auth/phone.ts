/**
 * Indian mobile numbers.
 *
 * A phone number is the account identifier, so it is normalized once, here, and
 * stored in E.164 (`+91XXXXXXXXXX`). Everything else — uniqueness, duplicate
 * prevention, recovery — depends on that single canonical form.
 *
 * Only Indian mobiles are accepted for now: ten digits starting 6–9. Landlines
 * cannot receive an OTP, and accepting `+1` numbers would silently create
 * accounts nobody can recover.
 */
export const PHONE_PREFIX = "+91";

/** Accepts `9876543210`, `09876543210`, `919876543210`, `+91 98765 43210`. */
export function normalizeIndianMobile(input: string): string | null {
  const digits = (input ?? "").replace(/\D/g, "");
  let national = digits;
  if (digits.length === 12 && digits.startsWith("91")) national = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) national = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(national)) return null;
  return `${PHONE_PREFIX}${national}`;
}

/** The ten national digits, for SMS gateways that want them without +91. */
export function nationalDigits(phoneE164: string): string {
  return phoneE164.replace(/\D/g, "").slice(-10);
}

/** Safe to render in a page or an audit line: `+91 ••••• 43210`. */
export function maskPhone(phoneE164: string | null | undefined): string {
  const digits = (phoneE164 ?? "").replace(/\D/g, "");
  if (digits.length < 4) return "—";
  return `${PHONE_PREFIX} ••••• ${digits.slice(-5)}`;
}

/** Grouping for the sign-up field, without changing the value the user typed. */
export function formatForDisplay(national: string): string {
  const digits = (national ?? "").replace(/\D/g, "").slice(0, 10);
  if (digits.length <= 5) return digits;
  return `${digits.slice(0, 5)} ${digits.slice(5)}`;
}
