import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../db/client.js";
import { LedgerStore } from "./store.js";

if (!process.env.DATABASE_URL) console.warn("DATABASE_URL missing: database integration tests skipped. Run npm run test:acceptance for the live gate.");

if (!process.env.DATABASE_URL) {
  describe.skip("Phase 1 PostgreSQL integration", () => {
    it("requires DATABASE_URL", () => undefined);
  });
} else {
  describe("Phase 1 PostgreSQL integration", () => {
    const database = createDatabase(process.env.DATABASE_URL);
    const store = new LedgerStore(database.pool);
    let contactId: number;

    beforeAll(async () => {
      const contact = await store.createContact({ name: `Automated ${Date.now()}`, city_status: "unknown" });
      contactId = contact.id;
    });

    afterAll(async () => {
      await database.close();
    });

    it("covers balance, idempotency, over-collection, reversal, walk-in rules, and journal balance", async () => {
      const saleKey = `integration-sale-${Date.now()}`;
      const sale = await store.recordSale({ sale_type: "credit", contact_id: contactId, amount_rupees: "100.00", idempotency_key: saleKey });
      expect((await store.contactBalance(contactId)).outstanding_paise).toBe("10000");
      const duplicate = await store.recordSale({ sale_type: "credit", contact_id: contactId, amount_rupees: "100.00", idempotency_key: saleKey });
      expect(duplicate.duplicate).toBe(true);
      const collectionKey = `integration-collection-${Date.now()}`;
      const results = await Promise.all([
        store.recordCollection({ contact_id: contactId, amount_rupees: "100.00", idempotency_key: `${collectionKey}-a` }),
        store.recordCollection({ contact_id: contactId, amount_rupees: "100.00", idempotency_key: `${collectionKey}-b` })
      ]);
      expect(results.reduce((sum, result) => sum + BigInt(result.allocated_paise ?? "0"), 0n)).toBe(10000n);
      expect(results.reduce((sum, result) => sum + BigInt(result.unallocated_paise ?? "0"), 0n)).toBe(10000n);
      expect((await store.contactBalance(contactId)).outstanding_paise).toBe("0");
      await expect(store.recordSale({ sale_type: "cash", amount_rupees: "10.999", idempotency_key: `invalid-money-${Date.now()}` })).rejects.toThrow();
      await expect(store.recordSale({ sale_type: "cash", amount_rupees: "0", idempotency_key: `zero-money-${Date.now()}` })).rejects.toThrow();
      await expect(store.recordSale({ sale_type: "credit", amount_rupees: "25.00", idempotency_key: `walkin-credit-${Date.now()}` })).rejects.toThrow("needs a contact");
      const cashSale = await store.recordSale({ sale_type: "cash", amount_rupees: "25.00", idempotency_key: `walkin-cash-${Date.now()}` });
      expect(cashSale.duplicate).toBe(false);
      await expect(store.reverseEntry(cashSale.entry_id, `reverse-${Date.now()}`)).resolves.toMatchObject({ duplicate: false });
      await expect(store.reverseEntry(cashSale.entry_id, `reverse-again-${Date.now()}`)).rejects.toThrow("already been reversed");
      const reversibleCredit = await store.recordSale({ sale_type: "credit", contact_id: contactId, amount_rupees: "25.00", idempotency_key: `reversible-credit-${Date.now()}` });
      expect((await store.contactBalance(contactId)).outstanding_paise).toBe("2500");
      await store.reverseEntry(reversibleCredit.entry_id, `reverse-credit-${Date.now()}`);
      expect((await store.contactBalance(contactId)).outstanding_paise).toBe("0");
      const unbalanced = await database.pool.query("SELECT je.id FROM journal_entries je JOIN journal_lines jl ON jl.journal_entry_id = je.id AND jl.business_id = je.business_id WHERE je.business_id = $1 GROUP BY je.id HAVING SUM(CASE WHEN jl.side = 'debit' THEN jl.amount_paise ELSE 0 END) <> SUM(CASE WHEN jl.side = 'credit' THEN jl.amount_paise ELSE 0 END)", [1]);
      expect(unbalanced.rowCount).toBe(0);
      expect(sale.duplicate).toBe(false);
    });
  });
}
