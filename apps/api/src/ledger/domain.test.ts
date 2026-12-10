import { describe, expect, it } from "vitest";
import { assertBalanced, collectionAllocation, reversePostings, salePostings } from "./domain.js";
import { parseRupeesToPaise } from "./money.js";

describe("Phase 1 ledger rules", () => {
  it("parses rupees to paise exactly", () => {
    expect(parseRupeesToPaise("1000.50")).toBe(100050n);
    expect(() => parseRupeesToPaise("10.999")).toThrow();
    expect(() => parseRupeesToPaise("0")).toThrow();
    expect(() => parseRupeesToPaise("-1")).toThrow();
  });

  it("requires balanced double-entry postings", () => {
    expect(() => assertBalanced(salePostings("credit", 100050n, 7))).not.toThrow();
    expect(() => assertBalanced([{ accountCode: "cash", side: "debit", amountPaise: 100n }])).toThrow("not balanced");
  });

  it("posts cash and credit sales with the required sides", () => {
    expect(salePostings("cash", 500n)).toMatchObject([{ accountCode: "cash", side: "debit" }, { accountCode: "sales", side: "credit" }]);
    expect(salePostings("credit", 500n, 4)[0]).toMatchObject({ accountCode: "customer_receivable", side: "debit", contactId: 4 });
    expect(() => salePostings("credit", 500n)).toThrow();
  });

  it("allocates collections without reducing receivables below zero", () => {
    expect(collectionAllocation(1000n, 400n)).toEqual({ allocatedPaise: 400n, unallocatedPaise: 0n });
    expect(collectionAllocation(1000n, 1400n)).toEqual({ allocatedPaise: 1000n, unallocatedPaise: 400n });
    expect(collectionAllocation(0n, 400n)).toEqual({ allocatedPaise: 0n, unallocatedPaise: 400n });
  });

  it("reversal postings restore the original sides and remain balanced", () => {
    const original = salePostings("credit", 500n, 4);
    const reversed = reversePostings(original);
    expect(reversed[0].side).toBe("credit");
    expect(reversed[1].side).toBe("debit");
    expect(() => assertBalanced(reversed)).not.toThrow();
  });
});
