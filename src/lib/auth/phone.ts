/**
 * Phone numbers in canonical E.164 form.
 *
 * A phone number is the account identifier, so it is normalized once, here, and
 * stored in E.164 (`+919876543210`, `+14155552671`). Everything else —
 * uniqueness, duplicate prevention, recovery — depends on that single canonical
 * form. Country numbering rules come from libphonenumber-js metadata, which is
 * pure JavaScript and works in the Cloudflare Worker.
 *
 * India is the default region. A number typed without `+` is read with the
 * selected region's rules; a number typed with `+` is already international.
 */
import {
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
} from "libphonenumber-js/min";
import type { CountryCode } from "libphonenumber-js";

export const PHONE_PREFIX = "+91";
export const DEFAULT_PHONE_COUNTRY: CountryCode = "IN";

export interface ParsedPhone {
  /** Canonical international form, e.g. `+14155552671`. */
  e164: string;
  /** The region the number belongs to, when the numbering plan names one. */
  country: CountryCode;
  /** Calling code without `+`, e.g. `1` or `91`. */
  countryCallingCode: string;
  /** Digits without the calling code or national trunk prefix. */
  nationalNumber: string;
}

const MAX_INPUT_LENGTH = 40;

/** True when a value is one of the regions libphonenumber-js knows. */
export function isPhoneCountry(value: string | null | undefined): value is CountryCode {
  return Boolean(value) && (getCountries() as readonly string[]).includes(value as string);
}

/** All selectable regions, with their international calling code. */
export function phoneCountries(): { code: CountryCode; dial: string }[] {
  return getCountries().map((code) => ({
    code,
    dial: `+${getCountryCallingCode(code)}`,
  }));
}

/**
 * Parses a number against one region's numbering rules.
 *
 * This accepts the forms people already use in India (`9876543210`,
 * `09876543210`, `919876543210`, `+91 98765 43210`) and the same shapes for
 * every other region. A pasted `+…` number is authoritative; the selected
 * region is used only when the input has no international prefix.
 *
 * The result is null unless the numbering plan says the number is valid. That
 * is the server-side gate as well as the browser's check.
 */
export function parsePhone(
  input: string,
  country: string | null | undefined = DEFAULT_PHONE_COUNTRY,
): ParsedPhone | null {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  if (!raw || raw.length > MAX_INPUT_LENGTH) return null;

  const region = isPhoneCountry(country) ? country : DEFAULT_PHONE_COUNTRY;
  const internationalPrefix = raw.startsWith("+");
  let parsed = parsePhoneNumberFromString(raw, region);

  // A number copied from a contact card can arrive without `+` but with its
  // country code (`14155552671`, `919876543210`). Only strip that prefix when
  // the normal parse fails and the rest is a valid number, so an ordinary
  // national number is never shortened by accident.
  if (!parsed?.isValid() && !internationalPrefix) {
    const digits = raw.replace(/\D/g, "");
    const callingCode = getCountryCallingCode(region);
    if (digits.length > callingCode.length && digits.startsWith(callingCode)) {
      const withoutPrefix = parsePhoneNumberFromString(`+${digits}`);
      if (withoutPrefix?.isValid()) parsed = withoutPrefix;
    }
  }

  if (!parsed?.isValid() || !parsed.country) return null;
  // India keeps its previous mobile-only rule. The generic metadata does not
  // label Indian number types, so a ten-digit 6–9 test is the same rule the
  // login field used before international support.
  if (parsed.country === "IN" && !/^[6-9]\d{9}$/.test(parsed.nationalNumber)) return null;
  // A clearly fixed-line number cannot receive an SMS code.
  if (parsed.getType() === "FIXED_LINE") return null;
  return {
    e164: parsed.number,
    country: parsed.country,
    countryCallingCode: parsed.countryCallingCode,
    nationalNumber: parsed.nationalNumber,
  };
}

/** The canonical E.164 value, or null when the number is not valid. */
export function normalizePhone(
  input: string,
  country: string | null | undefined = DEFAULT_PHONE_COUNTRY,
): string | null {
  return parsePhone(input, country)?.e164 ?? null;
}

/**
 * Indian mobile numbers only, for flows that still require an Indian account
 * identity (Truecaller profile matching, recovery and phone change).
 *
 * Kept as a separate function so widening the login field cannot weaken the
 * Indian-only Truecaller matcher by accident.
 */
export function normalizeIndianMobile(input: string): string | null {
  const parsed = parsePhone(input, "IN");
  return parsed?.country === "IN" ? parsed.e164 : null;
}

/** Safe to render in a page or an audit line: `+1 ••••• 52671`. */
export function maskPhone(phoneE164: string | null | undefined): string {
  if (!phoneE164) return "—";
  const parsed = parsePhoneNumberFromString(phoneE164);
  const digits = phoneE164.replace(/\D/g, "");
  if (!parsed?.isValid() || digits.length < 4) return "—";
  return `+${parsed.countryCallingCode} ••••• ${parsed.nationalNumber.slice(-5)}`;
}

/** Grouping for the Indian sign-up field, without changing the typed value. */
export function formatForDisplay(national: string): string {
  const digits = (national ?? "").replace(/\D/g, "").slice(0, 10);
  if (digits.length <= 5) return digits;
  return `${digits.slice(0, 5)} ${digits.slice(5)}`;
}
