export type DomainPosting = { accountCode: string; side: "debit" | "credit"; amountPaise: bigint; contactId?: number };

export function assertBalanced(postings: DomainPosting[]): void {
  const debits = postings.filter((line) => line.side === "debit").reduce((sum, line) => sum + line.amountPaise, 0n);
  const credits = postings.filter((line) => line.side === "credit").reduce((sum, line) => sum + line.amountPaise, 0n);
  if (debits <= 0n || debits !== credits) throw new Error("Journal entry is not balanced");
}

export function salePostings(saleType: "cash" | "credit", amountPaise: bigint, contactId?: number): DomainPosting[] {
  if (saleType === "credit" && !contactId) throw new Error("A credit sale needs a contact");
  return saleType === "cash"
    ? [{ accountCode: "cash", side: "debit", amountPaise }, { accountCode: "sales", side: "credit", amountPaise }]
    : [{ accountCode: "customer_receivable", side: "debit", amountPaise, contactId }, { accountCode: "sales", side: "credit", amountPaise }];
}

export function collectionAllocation(outstandingPaise: bigint, amountPaise: bigint) {
  const allocatedPaise = outstandingPaise > 0n ? (amountPaise < outstandingPaise ? amountPaise : outstandingPaise) : 0n;
  return { allocatedPaise, unallocatedPaise: amountPaise - allocatedPaise };
}

export function reversePostings(postings: DomainPosting[]): DomainPosting[] {
  return postings.map((line) => ({ ...line, side: line.side === "debit" ? "credit" : "debit" }));
}
