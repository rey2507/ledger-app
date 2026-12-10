export function parseRupeesToPaise(value: unknown): bigint {
  if (typeof value !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(value)) {
    throw new Error("Amount must be rupees with at most two decimal places");
  }

  const [rupees, fraction = ""] = value.split(".");
  const paise = (BigInt(rupees) * 100n) + BigInt(fraction.padEnd(2, "0") || "0");
  if (paise <= 0n) throw new Error("Amount must be greater than zero");
  return paise;
}

export function formatPaise(paise: bigint): string {
  const rupees = paise / 100n;
  const fraction = (paise % 100n).toString().padStart(2, "0");
  return `${rupees}.${fraction}`;
}
