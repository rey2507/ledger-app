import "server-only";

import { PRODUCT_NAME } from "../../brand";

/**
 * SMS delivery for OTPs.
 *
 * India requires every sender to complete DLT registration before an OTP is
 * delivered: a Principal Entity registration, an assigned header (the 6-letter
 * sender id), and a registered content template whose variable holds the code.
 * A provider will accept the API call without them and the operator will drop
 * the message. These identifiers are mapped to the MSG91 account in the MSG91
 * dashboard and attached to the OTP template there; the v5 SendOTP contract has
 * no parameter for them, so this module never sends them. Nothing here can
 * substitute for that registration.
 *
 * Prices seen on provider pages in 2026: MSG91 ₹0.18–0.25 per SMS depending on
 * pack, 2Factor ₹0.165–0.18, Gupshup/Kaleyra quote-based, Twilio ₹7.90+ because
 * India traffic is billed on the international route. MSG91 is the default
 * because its per-message price, DLT tooling and OTP-specific API are the
 * simplest fit for a small business.
 */
export interface OTPMessage {
  phoneE164: string;
  code: string;
  ttlMinutes: number;
  purpose: string;
}

export interface SmsSender {
  /** Stable id recorded on the challenge. */
  readonly id: string;
  /** True only when every credential this route needs is present. */
  readonly configured: boolean;
  /** Human-readable reason when not configured, safe to show to an operator. */
  readonly missing: string[];
  send(message: OTPMessage): Promise<{ ref: string | null }>;
}

export class SmsUnavailableError extends Error {
  constructor(public readonly missing: string[]) {
    super(`SMS delivery is not configured (${missing.join(", ")})`);
    this.name = "SmsUnavailableError";
  }
}

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

function requireEnv(names: string[]): string[] {
  return names.filter((name) => !env(name));
}

/**
 * Reads a parsed MSG91 body as a refusal.
 *
 * Any 2xx body that is not a JSON object is treated as a refusal because it
 * cannot carry a delivery reference. An explicit `type: "error"` is the
 * provider's own way of saying it did not send, and it arrives with HTTP 200.
 */
function isMsg91Failure(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return true;
  return (body as { type?: unknown }).type === "error";
}

/**
 * MSG91 SendOTP (v5).
 *
 * The template registered on DLT must be the one referenced by
 * MSG91_OTP_TEMPLATE_ID, and its body must take the OTP as a variable. That
 * template also holds the DLT content template id and picks the DLT sender id,
 * so the DLT values are configured on MSG91 and never sent from here. This
 * sends the code we generated rather than letting the gateway generate it, so
 * the hash stored in `otp_challenges` is the only copy that matters.
 *
 * Only the auth key and the template id are read. v5 takes a JSON body and
 * documents `realTimeResponse` for the per-request answer we parse below.
 * `mobile` carries the full E.164 number without `+`, so an international
 * number reaches the gateway with its own country code. Delivery outside India
 * also depends on MSG91's international route and sender approval for that
 * country; this code cannot enable those on the account.
 */
function msg91(): SmsSender {
  const names = ["MSG91_AUTH_KEY", "MSG91_OTP_TEMPLATE_ID"];
  const missing = requireEnv(names);
  return {
    id: "msg91",
    configured: missing.length === 0,
    missing,
    async send(message) {
      if (missing.length) throw new SmsUnavailableError(missing);
      const url = new URL("https://control.msg91.com/api/v5/otp");
      url.searchParams.set("template_id", env("MSG91_OTP_TEMPLATE_ID")!);
      url.searchParams.set("mobile", message.phoneE164.replace(/\D/g, ""));
      url.searchParams.set("otp", message.code);
      url.searchParams.set("otp_expiry", String(message.ttlMinutes));
      url.searchParams.set("realTimeResponse", "1");
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authkey: env("MSG91_AUTH_KEY")!,
          "content-type": "application/json",
        },
      });
      if (!response.ok) {
        throw new Error(`MSG91 rejected the OTP send (${response.status})`);
      }
      // A 200 alone proves nothing. MSG91 reports most refusals with HTTP 200
      // and a body of `{"type":"error","message":"..."}`, so the body is the
      // only evidence of a send. The provider's message is never read out: it
      // can repeat the number or the key back.
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        // An unreadable body cannot confirm delivery. Fail so the challenge is
        // burned, rather than telling the user a code is on its way.
        throw new Error("MSG91 sent a response that could not be read");
      }
      if (isMsg91Failure(body)) {
        throw new Error("MSG91 rejected the OTP send");
      }
      const requestId = (body as { request_id?: unknown }).request_id;
      return { ref: typeof requestId === "string" && requestId.trim() ? requestId : null };
    },
  };
}

/**
 * Twilio. Works for India, but international traffic is billed on the
 * international route and the DLT registration is still the customer's
 * responsibility; kept as the second option rather than the default.
 */
function twilio(): SmsSender {
  const names = ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM"];
  const missing = requireEnv(names);
  return {
    id: "twilio",
    configured: missing.length === 0,
    missing,
    async send(message) {
      if (missing.length) throw new SmsUnavailableError(missing);
      const sid = env("TWILIO_ACCOUNT_SID")!;
      const body = new URLSearchParams({
        To: message.phoneE164,
        From: env("TWILIO_FROM")!,
        Body: `${message.code} is your ${PRODUCT_NAME} verification code. It expires in ${message.ttlMinutes} minutes.`,
      });
      const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: "POST",
        headers: {
          authorization: `Basic ${Buffer.from(`${sid}:${env("TWILIO_AUTH_TOKEN")!}`).toString("base64")}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
      });
      if (!response.ok) throw new Error(`Twilio rejected the OTP send (${response.status})`);
      const json = (await response.json().catch(() => ({}))) as { sid?: string };
      return { ref: json.sid ?? null };
    },
  };
}

/**
 * Development only: writes the code to a 0600 file so the flow can be exercised
 * without buying SMS credits. It is never selected in production, and it never
 * reports a delivery it did not make.
 */
function consoleSender(): SmsSender {
  return {
    id: "console",
    configured: true,
    missing: [],
    async send(message) {
      const { appendFile, chmod } = await import("node:fs/promises");
      const line = `${new Date().toISOString()} ${message.phoneE164} ${message.purpose} ${message.code}\n`;
      const target = process.env.KHATA_OTP_DEV_FILE?.trim() || ".logs/otp-dev.txt";
      await appendFile(target, line, { mode: 0o600 });
      await chmod(target, 0o600).catch(() => undefined);
      return { ref: null };
    },
  };
}

/** The configured sender. In production an unconfigured route stays unavailable. */
export function getSmsSender(): SmsSender {
  const preference = (env("KHATA_SMS_PROVIDER") ?? "auto").toLowerCase();
  const production = (process.env.NODE_ENV ?? "development") === "production";

  if (preference === "console") {
    if (production && process.env.KHATA_ALLOW_CONSOLE_SMS !== "1") return msg91();
    return consoleSender();
  }
  if (preference === "twilio") return twilio();
  if (preference === "msg91") return msg91();

  const candidates = [msg91(), twilio()];
  const ready = candidates.find((candidate) => candidate.configured);
  if (ready) return ready;
  if (!production) return consoleSender();
  return candidates[0];
}

/** What the UI is allowed to know: which method works, never a credential. */
export function smsStatus(): { provider: string; ready: boolean; missing: string[] } {
  const sender = getSmsSender();
  return { provider: sender.id, ready: sender.configured, missing: sender.missing };
}
