# D1 collection redesign plan

This is a plan only. The D1 collection implementation in Step 1 intentionally keeps the existing read-then-write behavior and is not safe for concurrent collections. No redesign is implemented until it is approved.

## Goal

Record a customer collection as one atomic D1 batch, while ensuring that the amount allocated to customer receivables can never exceed the outstanding receivable. Any excess remains an unallocated customer credit liability. The server remains the only source of a saved confirmation.

## Proposed write

1. Validate the amount, contact, business membership, and idempotency key.
2. Calculate the requested allocation in a single guarded SQL statement. The statement must use the current journal lines and insert a collection allocation only when the current receivable is at least the allocation. The guard must be part of the write, not a check performed by application code before the write.
3. Insert the journal entry and its cash debit plus either the guarded receivable credit or the unallocated-credit liability credit in one D1 batch. The batch must include a unique business-scoped idempotency key.
4. If the guarded allocation statement affects zero rows, retry the batch with the newly observed balance and put any excess into unallocated customer credit. The retry is also one atomic batch. If the D1 batch fails, return an error and show no success.

The exact SQL needs a local D1 concurrency test and review before implementation. Options include a conditional insert whose `WHERE` clause compares the journal-derived balance, or a small per-contact allocation table updated with a guarded `UPDATE ... WHERE balance >= amount` and rebuilt from journal lines. The journal remains authoritative; a cache would be rebuildable and would not replace the journal.

## Idempotency

The unique key remains `(business_id, idempotency_key)`. The batch first uses an insert-or-return pattern so a retry returns the original entry result without creating lines. A key is never reused for a different posting.

## Reversals

A reversal remains a new journal entry with `reversal_of` pointing to the original. The batch checks that the original belongs to the session business, is not itself a reversal, and has no existing reversal. It inserts the negated lines and reversal entry atomically. The original is never edited or deleted.

## Unallocated credit

The collection amount is always fully represented. The guarded receivable allocation is capped at the outstanding amount; the remainder is posted as a credit to `unallocated_customer_credit`. It is never automatically applied to another due.

## D1 limitations and test gate

D1 batches are atomic, but a read followed by a write is not an interactive transaction. The existing concurrency test is therefore expected to fail or remain pending until this design is approved and implemented. The redesign must add a local D1 test with two simultaneous collections and require exactly one allocation of the remaining receivable, with the remainder unallocated.

D1 Time Travel restore behavior, production Cron execution, backup terms, SMS delivery, and DLT terms remain separate verification items.
