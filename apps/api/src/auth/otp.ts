import { randomInt } from "node:crypto";

export interface OtpSender {
  send(phone: string, code: string): Promise<void>;
}

export class ConsoleOtpSender implements OtpSender {
  constructor(private readonly environment = process.env.NODE_ENV ?? "development", private readonly log: (message: string) => void = console.log) {}

  async send(phone: string, code: string): Promise<void> {
    if (this.environment !== "development") throw new Error("ConsoleOtpSender is only available in development");
    this.log(`OTP for ${phone}: ${code}`);
  }
}

export class ProviderOtpSender implements OtpSender {
  constructor(private readonly environment: NodeJS.ProcessEnv = process.env) {}

  async send(_phone: string, _code: string): Promise<void> {
    if (!this.environment.SMS_PROVIDER_URL || !this.environment.SMS_PROVIDER_TOKEN) throw new Error("SMS provider not configured");
    throw new Error("SMS provider delivery is not implemented");
  }
}

export function generateOtp(): string {
  return randomInt(100000, 1000000).toString();
}
