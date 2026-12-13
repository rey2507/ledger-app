import "server-only";

import { historiesForParties, type PartyHistory } from "../acquisition/suggest";
import { all } from "../db";
import {
  matchParty,
  type AliasEntry,
  type MatchableParty,
  type PartyMatch,
} from "../parties/resolve";
import { accountOptions, categoryOptions, type AccountOption, type CategoryOption } from "../queries/form-options";
import { recentFormDefaults, type RecentDefaults } from "../queries/recent";
import { getUpiTrackingSettings, listUpiProfiles } from "../upi/service";
import type { EntrySource } from "../intake/plan";

/**
 * What this business already knows, for one request.
 *
 * The Add screen used to ask the party table one question per candidate. A chat
 * export with thirty messages therefore read the same rows thirty times. This
 * context reads them once — people, aliases, accounts, categories, recent
 * defaults, UPI profiles and the tracking setting — resolves every name in
 * memory with the same rules `resolveParty` uses, and then reads the history of
 * only the people the draft actually matched, in one statement.
 *
 * Three rules hold here:
 *
 *   - the business id is the first condition of every query, so a name in a
 *     pasted message can only ever match a record in the session's own business;
 *   - nothing is cached between requests, so one tenant's rows cannot be served
 *     to another request;
 *   - a failed lookup is not fatal. The Add screen still works with a question.
 */
export interface DiscoveryContext {
  /** Where the reading came from. It labels the origin of each field. */
  source: EntrySource;
  accounts: AccountOption[];
  categories: CategoryOption[];
  recent: RecentDefaults;
  /** The business's own UPI IDs, for matching a handle found in the text. */
  profiles: { id: string; upiId: string; isDefault: boolean }[];
  defaultOnly: boolean;
  /** Active people in this business. Matched in memory, never re-read. */
  people: MatchableParty[];
  /** Resolve one name with the app's existing rules. Null when there is no name. */
  resolve(name: string | null, kind?: "customer" | "supplier"): PartyMatch<MatchableParty> | null;
  /** One batched history query for the people a draft matched. */
  loadUsage(partyIds: string[]): Promise<void>;
  usage(partyId: string): PartyHistory | null;
}

export async function loadDiscoveryContext(
  businessId: string,
  options: { source?: EntrySource } = {},
): Promise<DiscoveryContext> {
  const [people, aliases, accounts, categories, recent, profiles, tracking] = await Promise.all([
    // The light row set: matching needs no balances, and the outstanding
    // subquery that `resolveParty` runs is not needed to pick a person.
    all<MatchableParty>(
      `SELECT id, name, kind FROM parties
       WHERE business_id = ? AND is_archived = 0
       ORDER BY name`,
      [businessId],
    ),
    all<AliasEntry>(
      `SELECT a.party_id, a.normalized_alias
       FROM party_aliases a JOIN parties p ON p.id = a.party_id AND p.business_id = a.business_id
       WHERE a.business_id = ? AND p.is_archived = 0`,
      [businessId],
    ),
    accountOptions(businessId),
    categoryOptions(businessId),
    recentFormDefaults(businessId),
    listUpiProfiles(businessId),
    getUpiTrackingSettings(businessId),
  ]);

  const histories = new Map<string, PartyHistory>();
  const loaded = new Set<string>();

  return {
    source: options.source ?? "text",
    accounts,
    categories,
    recent,
    profiles: profiles.map((profile) => ({
      id: profile.id,
      upiId: profile.upi_id,
      isDefault: Number(profile.is_default) === 1,
    })),
    defaultOnly: Number(tracking.default_only) === 1,
    people,
    resolve(name, kind) {
      const query = (name ?? "").trim();
      if (!query) return null;
      const pool = kind ? people.filter((party) => party.kind === kind) : people;
      return matchParty(pool, aliases, query);
    },
    async loadUsage(partyIds) {
      const wanted = [...new Set(partyIds.filter((id) => id && !loaded.has(id)))];
      if (wanted.length === 0) return;
      try {
        const next = await historiesForParties(businessId, wanted);
        for (const [id, history] of next) {
          histories.set(id, history);
          loaded.add(id);
        }
      } catch (error) {
        // History is an offer, not a requirement. A slow or failed lookup must
        // not stop the person from entering the amount by hand.
        console.error("discovery history lookup failed", error);
      }
    },
    usage(partyId) {
      return histories.get(partyId) ?? null;
    },
  };
}
