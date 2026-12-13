/**
 * Phone numbers, as an identity rather than a string.
 *
 * A contact and a customer are the same person only when their numbers are the
 * same number. Indian numbers arrive typed as `98765 43210`, `09876543210`,
 * `+91 98765 43210` and sometimes with a country code; all four are one number.
 * Nothing here looks at a phone's address book on its own: only the contacts a
 * person selected are ever passed in.
 */

export type PhoneResult =
  | { ok: true; e164: string; digits: string }
  | { ok: false; reason: "empty" | "invalid" };

const INDIA = "91";

export function normalisePhone(raw: string, defaultCountry = INDIA): PhoneResult {
  const value = String(raw ?? "").trim();
  if (!value) return { ok: false, reason: "empty" };

  const hadPlus = value.startsWith("+");
  let digits = value.replace(/\D/g, "");
  if (!digits) return { ok: false, reason: "empty" };
  if (digits.length > 15) return { ok: false, reason: "invalid" };

  if (hadPlus) {
    return digits.length >= 8 ? { ok: true, e164: `+${digits}`, digits } : { ok: false, reason: "invalid" };
  }

  if (defaultCountry === INDIA) {
    // A trunk prefix (0) is not part of the national number.
    let national = digits;
    if (national.length === 11 && national.startsWith("0")) national = national.slice(1);
    if (national.length === 12 && national.startsWith(INDIA)) {
      return { ok: true, e164: `+${national}`, digits: national };
    }
    if (national.length === 10) {
      return { ok: true, e164: `+${INDIA}${national}`, digits: `${INDIA}${national}` };
    }
    return { ok: false, reason: "invalid" };
  }

  if (digits.length >= 8 && digits.length <= 15) {
    return { ok: true, e164: `+${digits}`, digits };
  }
  return { ok: false, reason: "invalid" };
}

/** The comparison key: two numbers are the same when their digits are. */
export function phoneKey(raw: string, defaultCountry = INDIA): string | null {
  const result = normalisePhone(raw, defaultCountry);
  return result.ok ? result.digits : null;
}

/** `+91 98765 43210` for display; the stored value is always E.164. */
export function formatPhone(e164: string): string {
  const value = String(e164 ?? "");
  if (value.startsWith(`+${INDIA}`) && value.length === 13) {
    return `+${INDIA} ${value.slice(3, 8)} ${value.slice(8)}`;
  }
  return value;
}
