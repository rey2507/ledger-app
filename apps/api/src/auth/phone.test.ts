import { describe, expect, it } from "vitest";
import { normalizeIndianPhone } from "./phone.js";

describe("Indian phone validation", () => {
  it("normalizes valid Indian mobile numbers", () => {
    expect(normalizeIndianPhone("9876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("+91 9876543210")).toBe("+919876543210");
  });

  it("rejects non-Indian, short, and non-numeric values", () => {
    expect(() => normalizeIndianPhone("+14155552671")).toThrow();
    expect(() => normalizeIndianPhone("987654321")).toThrow();
    expect(() => normalizeIndianPhone("abcdefghij")).toThrow();
  });
});
