# Financial rules

1. Money is stored as integer paise in BIGINT. No floating-point money.
2. Double-entry journal. Every entry balances. Every posting has an idempotency key so retries cannot duplicate it.
3. Records are never deleted. Corrections are made by reversing entries.
4. Customer receivables and supplier payables are never netted automatically.
5. Standard postings:
   - Credit sale: Dr Customer receivable, Cr Sales.
   - Collection: Dr Cash or UPI clearing, Cr Customer receivable.
   - Credit purchase: Dr Purchases, Cr Supplier payable.
   - Supplier payment: Dr Supplier payable, Cr Cash or Bank.
6. A payment with no matching due is held as unallocated customer credit. Never applied automatically.
7. Imported records, voice drafts, and UPI-like data are drafts until the user confirms them. A reference number is not proof of payment.
8. AI never posts entries or calculates authoritative balances.
9. "Today" and all dates use IST.
10. GST amounts go to separate ledger accounts. Tax rules come from a CA review, not assumptions.
11. No profit figure in v1. Reports show collections, payments, and outstanding amounts only.
12. Every query is scoped to the business. No cross-tenant reads.
13. The app shows success only after server confirmation, never optimistically.
