/**
 * The source catalogue.
 *
 * One place that states, for every source, whether this build can read it, what
 * it asks permission for, how automatic it is, and — when it cannot — exactly
 * what is missing. The Connected Sources screen is generated from this list, so
 * it cannot drift into advertising a source that does not work or into showing
 * an empty settings page for a provider nobody has.
 *
 * `implemented` is the only field that decides whether a Connect button appears.
 */
import type { AcquisitionSourceType, SourceDescriptor } from "./types";

export const SOURCES: SourceDescriptor[] = [
  {
    type: "upi_qr",
    implemented: true,
    availability: "available",
    automation: "on_request",
    permissions: ["Camera, only while you are scanning"],
    href: "/sources#upi",
    reads: "UPI QR codes you point the camera at, or a QR image you share.",
    limit:
      "Live camera scanning needs Chrome or Edge on Android. A QR image is decoded in any browser. Nothing is read until you scan or share one.",
  },
  {
    type: "upi_link",
    implemented: true,
    availability: "available",
    automation: "on_request",
    permissions: [],
    href: "/sources#upi",
    reads: "A upi://pay link or UPI payment text you paste or share.",
    limit: "A link is a payment request. It never proves that money moved.",
  },
  {
    type: "document",
    implemented: true,
    availability: "available",
    automation: "on_request",
    permissions: ["Only the file you choose"],
    href: "/intake",
    reads: "PDF text layers, scanned PDFs, invoice photos, screenshots and plain text.",
    limit:
      "Photos are read on this device. Server-side OCR would need a hosted provider key, which this build does not have.",
  },
  {
    type: "folder",
    implemented: true,
    availability: "available",
    automation: "on_request",
    permissions: ["Read access to the one folder you open"],
    href: "/sources#folder",
    reads:
      "Invoice-like PDFs and images inside a folder you open, compared with an index so unchanged files are not read twice.",
    limit:
      "Folder access exists in desktop Chrome and Edge only. A folder is listed when you open it; it is never watched in the background, and revoking access deletes the index.",
  },
  {
    type: "contacts",
    implemented: true,
    availability: "android_only",
    automation: "on_request",
    permissions: ["The contacts you select, one selection at a time"],
    href: "/sources#contacts",
    reads: "Name and phone number of contacts you pick.",
    limit:
      "The contact picker is part of Chrome on Android. Nothing is uploaded unless you select contacts, and a contact is never treated as a customer until you add them.",
  },
  {
    type: "whatsapp",
    implemented: true,
    availability: "available",
    automation: "on_request",
    permissions: ["Only the export or text you share"],
    href: "/sources#whatsapp",
    reads:
      "Shared chat exports and pasted conversations: payment promises, due amounts, disputes and payment references.",
    limit:
      "WhatsApp has no supported API for reading a personal chat. Nothing is scraped and no application database is opened. A promise is not a payment.",
  },
  {
    type: "bank_statement",
    implemented: true,
    availability: "available",
    automation: "on_request",
    permissions: ["Only the statement file you choose"],
    href: "/upi/import",
    reads: "CSV, TSV and XLSX bank or UPI statements, with duplicate lines ignored.",
    limit:
      "PDF statements need a bank-specific parser and none is enabled. Direct bank feeds need an eligible Account Aggregator agreement.",
  },
  {
    type: "sms",
    implemented: true,
    availability: "android_only",
    automation: "automatic",
    permissions: ["SMS access, granted to the companion app"],
    href: "/sms",
    reads: "Bank and payment messages, once you pair the companion app.",
    limit:
      "The web app cannot read SMS. The paired Android app reads only messages that look like bank alerts and uploads the parsed fields.",
  },
  {
    type: "account_aggregator",
    implemented: false,
    availability: "needs_provider",
    automation: "automatic",
    permissions: [],
    href: null,
    reads: "Authorised bank statements and balances, through an RBI-regulated Account Aggregator.",
    limit:
      "Needs an FIU registration and an agreement with an Account Aggregator. This build stores no bank password, PIN or OTP, and cannot connect without that eligibility.",
  },
  {
    type: "payment_provider",
    implemented: false,
    availability: "needs_provider",
    automation: "automatic",
    permissions: [],
    href: null,
    reads: "Settlement and status confirmations from a bank, acquirer or PSP.",
    limit:
      "Needs a merchant account and API credentials from the provider. Only a provider that actually reports a status can make a payment authoritative; a QR scan cannot.",
  },
  {
    type: "email",
    implemented: false,
    availability: "needs_provider",
    automation: "automatic",
    permissions: [],
    href: null,
    reads: "Invoices and receipts arriving by email.",
    limit:
      "Needs an OAuth mailbox connection and a provider review. Nothing in this build reads a mailbox.",
  },
  {
    type: "whatsapp_business",
    implemented: false,
    availability: "needs_provider",
    automation: "automatic",
    permissions: [],
    href: null,
    reads: "Messages sent to a verified WhatsApp Business number.",
    limit:
      "Needs Meta Business verification and a WhatsApp Business Account. This is separate from reading an export the person shares.",
  },
];

export function sourceDescriptor(type: AcquisitionSourceType): SourceDescriptor | null {
  return SOURCES.find((source) => source.type === type) ?? null;
}

/** Sources the product can connect today, in the order the screen shows them. */
export function implementedSources(): SourceDescriptor[] {
  return SOURCES.filter((source) => source.implemented);
}

export function providerSources(): SourceDescriptor[] {
  return SOURCES.filter((source) => !source.implemented);
}

/** Sources that ask the platform for a permission before they can be used. */
export function sourcePermissions(type: AcquisitionSourceType): string[] {
  return sourceDescriptor(type)?.permissions ?? [];
}
