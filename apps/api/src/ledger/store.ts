import type { Pool, PoolClient } from "pg";
import { formatPaise, parseRupeesToPaise } from "./money.js";
import { assertBalanced, collectionAllocation, reversePostings, salePostings, type DomainPosting } from "./domain.js";

export const DEFAULT_BUSINESS_ID = 1;

function toContact(row: Record<string, unknown>) {
  return { id: Number(row.id), name: String(row.name), phone: row.phone, city: row.city, city_status: String(row.city_status) };
}

export class LedgerStore {
  constructor(private readonly pool: Pool, private readonly businessId = DEFAULT_BUSINESS_ID) {}

  forBusiness(businessId: number): LedgerStore {
    return new LedgerStore(this.pool, businessId);
  }

  private async accountIds(client: PoolClient): Promise<Map<string, number>> {
    const result = await client.query<{ code: string; id: number }>("SELECT code, id FROM accounts WHERE business_id = $1", [this.businessId]);
    return new Map(result.rows.map((row) => [row.code, Number(row.id)]));
  }

  private async existingEntry(client: PoolClient, idempotencyKey: string) {
    const result = await client.query("SELECT id, entry_type, reversal_of FROM journal_entries WHERE business_id = $1 AND idempotency_key = $2", [this.businessId, idempotencyKey]);
    return result.rows[0] as { id: number; entry_type: string; reversal_of: number | null } | undefined;
  }

  private async post(client: PoolClient, entryType: string, idempotencyKey: string, postings: DomainPosting[], reversalOf?: number) {
    assertBalanced(postings);
    const accounts = await this.accountIds(client);
    const entry = await client.query<{ id: number }>(
      "INSERT INTO journal_entries (business_id, idempotency_key, entry_type, reversal_of) VALUES ($1, $2, $3, $4) RETURNING id",
      [this.businessId, idempotencyKey, entryType, reversalOf ?? null]
    );
    const entryId = Number(entry.rows[0].id);
    for (const posting of postings) {
      const accountId = accounts.get(posting.accountCode);
      if (!accountId) throw new Error(`Account ${posting.accountCode} is not configured`);
      await client.query(
        "INSERT INTO journal_lines (business_id, journal_entry_id, account_id, contact_id, amount_paise, side) VALUES ($1, $2, $3, $4, $5, $6)",
        [this.businessId, entryId, accountId, posting.contactId ?? null, posting.amountPaise.toString(), posting.side]
      );
    }
    return entryId;
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async createContact(input: { name?: unknown; phone?: unknown; city?: unknown; city_status?: unknown }) {
    if (typeof input.name !== "string" || input.name.trim() === "") throw new Error("Name is required");
    const cityStatus = input.city_status === undefined ? "unknown" : input.city_status;
    if (cityStatus !== "known" && cityStatus !== "unknown") throw new Error("city_status must be known or unknown");
    if (cityStatus === "known" && (typeof input.city !== "string" || input.city.trim() === "")) throw new Error("City is required when city_status is known");
    if (input.phone !== undefined && input.phone !== null && typeof input.phone !== "string") throw new Error("Phone must be text");
    const result = await this.pool.query("INSERT INTO contacts (business_id, name, phone, city, city_status) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, phone, city, city_status", [this.businessId, input.name.trim(), input.phone ?? null, input.city ?? null, cityStatus]);
    return toContact(result.rows[0]);
  }

  async listContacts() {
    const result = await this.pool.query("SELECT id, name, phone, city, city_status FROM contacts WHERE business_id = $1 ORDER BY name, id", [this.businessId]);
    return result.rows.map(toContact);
  }

  async recordSale(input: { sale_type?: unknown; contact_id?: unknown; amount_rupees?: unknown; idempotency_key: string }) {
    const amountPaise = parseRupeesToPaise(input.amount_rupees);
    const saleType = input.sale_type;
    if (saleType !== "cash" && saleType !== "credit") throw new Error("sale_type must be cash or credit");
    const contactId = input.contact_id === undefined || input.contact_id === null ? undefined : Number(input.contact_id);
    if (saleType === "credit" && (!contactId || !Number.isInteger(contactId))) throw new Error("A credit sale needs a contact");
    return this.transaction(async (client) => {
      const existing = await this.existingEntry(client, input.idempotency_key);
      if (existing) return { entry_id: Number(existing.id), duplicate: true };
      if (contactId) {
        const contact = await client.query("SELECT id FROM contacts WHERE id = $1 AND business_id = $2", [contactId, this.businessId]);
        if (!contact.rowCount) throw new Error("Contact not found");
      }
      const postings = salePostings(saleType, amountPaise, contactId);
      const entryId = await this.post(client, "sale", input.idempotency_key, postings);
      return { entry_id: entryId, duplicate: false, amount_paise: amountPaise.toString() };
    });
  }

  async recordCollection(input: { contact_id?: unknown; amount_rupees?: unknown; idempotency_key: string }) {
    const amountPaise = parseRupeesToPaise(input.amount_rupees);
    const contactId = Number(input.contact_id);
    if (!Number.isInteger(contactId) || contactId <= 0) throw new Error("contact_id is required");
    return this.transaction(async (client) => {
      const existing = await this.existingEntry(client, input.idempotency_key);
      if (existing) return { entry_id: Number(existing.id), duplicate: true };
      const contact = await client.query("SELECT id FROM contacts WHERE id = $1 AND business_id = $2", [contactId, this.businessId]);
      if (!contact.rowCount) throw new Error("Contact not found");
      const account = await client.query<{ id: number }>("SELECT id FROM accounts WHERE business_id = $1 AND code = 'customer_receivable' FOR UPDATE", [this.businessId]);
      const accountId = Number(account.rows[0].id);
      const balance = await client.query<{ balance: string | null }>(
        "SELECT COALESCE(SUM(CASE WHEN side = 'debit' THEN amount_paise ELSE -amount_paise END), 0)::text AS balance FROM journal_lines WHERE business_id = $1 AND account_id = $2 AND contact_id = $3",
        [this.businessId, accountId, contactId]
      );
      const outstanding = BigInt(balance.rows[0].balance ?? "0");
      const { allocatedPaise: allocated, unallocatedPaise: excess } = collectionAllocation(outstanding, amountPaise);
      const postings: DomainPosting[] = [{ accountCode: "cash", side: "debit", amountPaise }];
      if (allocated > 0n) postings.push({ accountCode: "customer_receivable", side: "credit", amountPaise: allocated, contactId });
      if (excess > 0n) postings.push({ accountCode: "unallocated_customer_credit", side: "credit", amountPaise: excess, contactId });
      const entryId = await this.post(client, "collection", input.idempotency_key, postings);
      return { entry_id: entryId, duplicate: false, amount_paise: amountPaise.toString(), allocated_paise: allocated.toString(), unallocated_paise: excess.toString() };
    });
  }

  async contactBalance(contactId: number) {
    const contact = await this.pool.query("SELECT id FROM contacts WHERE id = $1 AND business_id = $2", [contactId, this.businessId]);
    if (!contact.rowCount) throw new Error("Contact not found");
    const result = await this.pool.query<{ receivable: string; credit: string }>(
      "SELECT COALESCE(SUM(CASE WHEN a.code = 'customer_receivable' AND jl.side = 'debit' THEN jl.amount_paise WHEN a.code = 'customer_receivable' AND jl.side = 'credit' THEN -jl.amount_paise ELSE 0 END), 0)::text AS receivable, COALESCE(SUM(CASE WHEN a.code = 'unallocated_customer_credit' AND jl.side = 'credit' THEN jl.amount_paise ELSE 0 END), 0)::text AS credit FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id AND a.business_id = $1 WHERE jl.business_id = $1 AND jl.contact_id = $2",
      [this.businessId, contactId]
    );
    const outstanding = BigInt(result.rows[0].receivable);
    return { contact_id: contactId, outstanding_paise: outstanding.toString(), outstanding_rupees: formatPaise(outstanding), unallocated_credit_paise: result.rows[0].credit };
  }

  async summary() {
    const result = await this.pool.query<{ collected: string; to_collect: string }>(
      "SELECT (SELECT COALESCE(SUM(jl.amount_paise), 0)::text FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.business_id = $1 JOIN accounts a ON a.id = jl.account_id AND a.business_id = $1 WHERE jl.business_id = $1 AND je.entry_type = 'collection' AND a.code = 'cash' AND jl.side = 'debit' AND je.occurred_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')) AS collected, (SELECT GREATEST(COALESCE(SUM(CASE WHEN jl.side = 'debit' THEN jl.amount_paise ELSE -jl.amount_paise END), 0), 0)::text FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id AND a.business_id = $1 WHERE jl.business_id = $1 AND a.code = 'customer_receivable') AS to_collect",
      [this.businessId]
    );
    return { collected_today_paise: result.rows[0].collected, total_to_collect_paise: result.rows[0].to_collect };
  }

  async reverseEntry(entryId: number, idempotencyKey: string) {
    return this.transaction(async (client) => {
      const existing = await this.existingEntry(client, idempotencyKey);
      if (existing) return { entry_id: Number(existing.id), duplicate: true };
      const original = await client.query<{ id: number; reversal_of: number | null }>("SELECT id, reversal_of FROM journal_entries WHERE id = $1 AND business_id = $2 FOR UPDATE", [entryId, this.businessId]);
      if (!original.rowCount) throw new Error("Entry not found");
      if (original.rows[0].reversal_of) throw new Error("A reversal entry cannot be reversed");
      const already = await client.query("SELECT id FROM journal_entries WHERE business_id = $1 AND reversal_of = $2", [this.businessId, entryId]);
      if (already.rowCount) throw new Error("Entry has already been reversed");
      const lines = await client.query<{ code: string; side: "debit" | "credit"; amount_paise: string; contact_id: number | null }>("SELECT a.code, jl.side, jl.amount_paise::text, jl.contact_id FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id AND a.business_id = $1 WHERE jl.business_id = $1 AND jl.journal_entry_id = $2", [this.businessId, entryId]);
      const postings = reversePostings(lines.rows.map((line) => ({ accountCode: line.code, side: line.side, amountPaise: BigInt(line.amount_paise), contactId: line.contact_id ?? undefined })));
      const reversalId = await this.post(client, "reversal", idempotencyKey, postings, entryId);
      return { entry_id: reversalId, duplicate: false, reversed_entry_id: entryId };
    });
  }
}
