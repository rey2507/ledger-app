import { describe, expect, it } from "vitest";
import { assertResetAllowed } from "./reset.js";

describe("staging reset guard", () => {
  it("refuses production and missing confirmation", () => {
    expect(() => assertResetAllowed("production", ["--confirm"])).toThrow("production");
    expect(() => assertResetAllowed("staging", [])).toThrow("--confirm");
    expect(() => assertResetAllowed("staging", ["--confirm"])).not.toThrow();
  });
});
