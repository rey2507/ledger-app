import type { Translator } from "../i18n";

const KEYS: Record<string, Parameters<Translator>[0]> = {
  forbidden: "sms.error.forbidden",
  notFound: "sms.error.notFound",
  deviceLimit: "sms.error.deviceLimit",
  partyRequired: "sms.error.partyRequired",
  partyKindMismatch: "sms.error.partyKindMismatch",
  accountRequired: "sms.error.accountRequired",
  invoiceRequired: "sms.error.invoiceRequired",
  invoicePartyMismatch: "sms.error.invoicePartyMismatch",
  invoiceSettled: "sms.error.invoiceSettled",
  alreadyHandled: "sms.error.alreadyHandled",
  incomplete: "sms.error.incomplete",
  noEvents: "sms.error.noEvents",
  batchTooLarge: "sms.error.batchTooLarge",
  tooManySyncs: "sms.error.tooManySyncs",
  invalid: "sms.error.generic",
};

/** Maps an internal reason code to a translated sentence; never shows raw text. */
export function smsErrorText(t: Translator, code: string): string {
  return t(KEYS[code] ?? "sms.error.generic");
}
