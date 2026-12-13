import "server-only";

import type { PartyHistory } from "../acquisition/suggest";
import { getReviewItem } from "../acquisition/store";
import { loadDiscoveryContext } from "../discovery/context";
import { loadEvidenceIndex } from "../discovery/duplicates";
import { applyStructure, structuredFromItem, type StructuredSource } from "../discovery/structured";
import { EMPTY_EVIDENCE, findingsFor } from "../discovery/types";
import type { MatchableParty } from "../parties/resolve";
import { openBills } from "../upi/service";
import type { OpenItem } from "../queries/outstanding";
import { extractCandidates, type ExtractedCandidate } from "./extract";
import { planDraft, type EntrySource, type PlanContext, type PlanParty, type PlannedDraft } from "./plan";

/**
 * Everything the review screen needs, gathered for one tenant.
 *
 * The records are read once per request by the discovery context: people,
 * aliases, accounts, categories, recent defaults, UPI profiles and the tracking
 * setting. Names are then resolved in memory, and the history of only the people
 * this text matched is read in one further query. Adding suggestions must not
 * make the screen slower, so the number of queries does not grow with the number
 * of candidates.
 *
 * Every lookup is scoped by the session's business id: a name in the pasted
 * text can only ever match a customer, supplier or UPI profile in this business.
 */
export interface PreparedIntake {
  candidate: ExtractedCandidate;
  plan: PlannedDraft;
  bill: { id: string; ref: string } | null;
  /**
   * The acquired item this draft was opened from, when there was one. It is set
   * on the first candidate only, because that is the candidate the item filled.
   */
  item: { id: string; sourceType: string; confidence: number } | null;
}

export interface PrepareInput {
  text: string;
  today: string;
  timeZone?: string;
  businessName?: string;
  /** Where the text came from. It labels the origin of each field. */
  source?: EntrySource;
  /**
   * A review item the draft was opened from. Its structured fields fill only
   * what the text did not read, and every one keeps the item as its origin.
   */
  itemId?: string;
}

/** The side of the book a candidate moves money on, when it is known. */
function directionOf(candidate: ExtractedCandidate): "in" | "out" | null {
  if (candidate.direction) return candidate.direction;
  if (candidate.type === "credit_sale" || candidate.type === "income" || candidate.type === "money_in") return "in";
  if (candidate.type === "credit_purchase" || candidate.type === "expense" || candidate.type === "money_out") return "out";
  return null;
}

export async function prepareIntake(
  businessId: string,
  input: PrepareInput,
): Promise<PreparedIntake[]> {
  const extracted = extractCandidates(input.text, {
    today: input.today,
    timeZone: input.timeZone,
    businessName: input.businessName,
  });
  if (extracted.length === 0) return [];

  // Records, evidence and the review item are read together, once. The evidence
  // index is bounded and tenant-scoped; a failed read of it (or of the item)
  // leaves the ordinary Add screen, with its questions, fully working.
  const [context, evidence, item] = await Promise.all([
    loadDiscoveryContext(businessId, { source: input.source }),
    Promise.resolve()
      .then(() => loadEvidenceIndex(businessId, input.today))
      .catch(() => EMPTY_EVIDENCE),
    input.itemId
      ? getReviewItem(businessId, input.itemId).catch(() => null)
      : Promise.resolve(null),
  ]);

  const structured: StructuredSource | null = item
    ? structuredFromItem({
        itemId: item.id,
        sourceType: item.source_type,
        sourceRef: item.source_ref,
        evidenceRef: item.evidence_ref,
        retrievedAt: item.retrieved_at,
        fields: item.fields,
      })
    : null;

  // The item describes one reading, so it fills the first candidate only. A
  // pasted chat that produced more candidates is left exactly as it was read.
  const applied = applyStructure(extracted[0], structured);
  const candidates = extracted.map((candidate, index) =>
    index === 0 ? applied.candidate : candidate,
  );

  // Bills are only needed to explain a matching amount; skip the work when no
  // candidate could possibly match one. Both sides are read together.
  const wantsBills = candidates.some((candidate) => candidate.amountMinor !== null && !candidate.personal);
  const billsPromise: Promise<[OpenItem[], OpenItem[]]> = wantsBills
    ? Promise.all([
        openBills(businessId, "customer", input.today),
        openBills(businessId, "supplier", input.today),
      ])
    : Promise.resolve([[], []]);

  const hints = candidates.map(
    (candidate): "customer" | "supplier" | undefined =>
      candidate.partyRole ??
      (candidate.type === "money_out" || candidate.type === "credit_purchase"
        ? "supplier"
        : candidate.type
          ? "customer"
          : undefined),
  );

  // Resolve every name first: the history query only needs the people this text
  // actually matched, and it is one statement for all of them.
  const matches = candidates.map((candidate, index) =>
    candidate.partyName ? context.resolve(candidate.partyName, hints[index]) : null,
  );
  const matchedIds = matches
    .filter((match) => match?.status === "resolved")
    .map((match) => (match as { status: "resolved"; party: MatchableParty }).party.id);
  await context.loadUsage(matchedIds);

  const [customerBills, supplierBills] = await billsPromise;
  const bills = { customer: customerBills, supplier: supplierBills };

  const results: PreparedIntake[] = [];

  for (const [index, candidate] of candidates.entries()) {
    const match = matches[index];
    const side = directionOf(candidate);

    let party: PlanContext["party"] = { status: "none" };
    if (match?.status === "resolved") {
      party = {
        status: "matched",
        party: { id: match.party.id, name: match.party.name, kind: match.party.kind },
        basis: match.basis,
      };
    } else if (match?.status === "ambiguous") {
      party = {
        status: "ambiguous",
        candidates: match.parties.map(
          (entry): PlanParty => ({ id: entry.id, name: entry.name, kind: entry.kind }),
        ),
      };
    }

    const history: PartyHistory | null =
      match?.status === "resolved" ? context.usage(match.party.id) : null;
    const usual = side ? history?.[side] ?? null : null;

    // Duplicate, reference and bank-line answers, computed in memory from the
    // one index this request already read.
    const findings = findingsFor(evidence, {
      amountMinor: candidate.amountMinor,
      date: candidate.date,
      side,
      partyId: match?.status === "resolved" ? match.party.id : null,
      reference: candidate.reference,
    });

    const base: PlanContext = {
      accounts: context.accounts,
      categories: context.categories,
      defaultAccountId: context.recent.accountId,
      lastCategory: context.recent.categoryByKind,
      party,
      profiles: context.profiles,
      defaultOnly: context.defaultOnly,
      matchedBill: null,
      source: input.source,
      usualAmount: usual && side ? { amountMinor: usual.amountMinor, count: usual.count, side } : null,
      usualAccountId: history?.accountId ?? null,
      duplicate: findings.duplicate,
      reference: findings.reference,
      bankLine: findings.bankLine,
      structured:
        structured && index === 0
          ? { itemId: structured.itemId, sourceType: structured.sourceType, fields: applied.fields }
          : null,
    };

    const plan = planDraft(candidate, base);

    // An exact amount against an open bill is the strongest link available, but
    // it is still only a link to review — it never settles the bill by itself.
    let bill: OpenItem | null = null;
    if (plan.partyId && candidate.amountMinor !== null) {
      const sideBills = plan.partyKind === "supplier" ? bills.supplier : bills.customer;
      bill =
        sideBills.find(
          (entry) =>
            entry.party_id === plan.partyId &&
            Number(entry.remaining_minor) === candidate.amountMinor &&
            !entry.settled,
        ) ?? null;
    }

    const finalPlan = bill
      ? planDraft(candidate, {
          ...base,
          matchedBill: {
            id: bill.id,
            ref: bill.ref,
            remainingMinor: Number(bill.remaining_minor),
          },
        })
      : plan;

    results.push({
      candidate,
      plan: finalPlan,
      bill: bill ? { id: bill.id, ref: bill.ref } : null,
      item:
        structured && index === 0
          ? {
              id: structured.itemId,
              sourceType: structured.sourceType,
              // The item's own confidence, kept so the card can say how sure the
              // reading was. It is never folded into the entry's evidence.
              confidence: item?.confidence ?? 0,
            }
          : null,
    });
  }

  return results;
}
