import "server-only";

import { getTranslator, type Locale } from "../i18n";
import { formatMoney } from "../money";
import { one } from "../db";
import { resolveParty } from "../parties/resolve";
import { extractCandidates } from "../intake/extract";

/**
 * Assistant answers.
 *
 * The assistant may only restate what the ledger and the evidence model
 * contain. It does not pick a "most likely" person, does not treat a cash
 * movement as profit, and does not treat a dropdown as proof of payment.
 */

export interface AssistantReply {
  text: string;
  action?: { href: string; label: string };
}

export interface AssistantAnswerSummary {
  from: string;
  to: string;
  received: number;
  paid: number;
  net: number;
  income: number;
  expenses: number;
  profit: number;
  receivable: number;
  payable: number;
  customerAdvances: number;
  supplierAdvances: number;
  cashMinor: number;
  bankMinor: number;
  totalMinor: number;
  monthEntries: number;
  verifiedEntries: number;
  verifiedValue: number;
  declaredClaims: number;
  unverifiedEntries: number;
  topCustomer: { name: string; outstanding: number } | null;
  topSupplier: { name: string; outstanding: number } | null;
}

export interface AssistantContext {
  businessId: string;
  locale: Locale;
  summary: AssistantAnswerSummary;
  /** Business-local today, for reading a sentence as an entry. */
  today?: string;
  timeZone?: string;
}

const RECORD_INTENT = /^(?:record|add|log|enter|note|create)\b/i;

interface PartyEvidence {
  total: number;
  authoritative: number;
  declared: number;
  unverified: number;
  verifiedValue: number;
}

async function partyEvidence(businessId: string, partyId: string): Promise<PartyEvidence> {
  const row =
    (await one<{
      total: number;
      authoritative: number;
      declared: number;
      unverified: number;
      verified_value: number;
    }>(
      `SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN verification_authority = 'authoritative'
          AND verification_status IN ('matched','successful') THEN 1 ELSE 0 END), 0) AS authoritative,
        COALESCE(SUM(CASE WHEN verification_status IN ('pending','needs_review','unmatched')
          OR verification_authority IN ('declared','documentary') THEN 1 ELSE 0 END), 0) AS declared,
        COALESCE(SUM(CASE WHEN verification_status = 'unverified'
          AND verification_authority = 'none' THEN 1 ELSE 0 END), 0) AS unverified,
        COALESCE(SUM(CASE WHEN verification_authority = 'authoritative'
          THEN amount_minor ELSE 0 END), 0) AS verified_value
       FROM transactions
       WHERE business_id = ? AND party_id = ? AND status <> 'draft'`,
      [businessId, partyId],
    )) ?? { total: 0, authoritative: 0, declared: 0, unverified: 0, verified_value: 0 };
  return {
    total: Number(row.total),
    authoritative: Number(row.authoritative),
    declared: Number(row.declared),
    unverified: Number(row.unverified),
    verifiedValue: Number(row.verified_value),
  };
}

function cleanName(raw: string): string {
  return raw
    .replace(/[?!.,]+$/g, "")
    .replace(/\b(?:the|my|our|this|that)\s+/gi, "")
    .replace(/\b(?:customer|supplier|client|vendor|party)\s+/gi, "")
    .replace(/['’]s$/i, "")
    .replace(/\b(?:payment|invoice|bill|amount|account|balance|dues?)\b.*$/i, "")
    .replace(/\s+(?:owe|owes|paid|pay|due)\b.*$/i, "")
    .trim();
}

/** Extract the person a question is about, without guessing who they are. */
export function extractPartyName(question: string): string | null {
  const q = question.trim();
  const patterns: RegExp[] = [
    /how much (?:does|do)\s+(.+?)\s+owe/i,
    /(?:does|did)\s+(.+?)\s+(?:owe|pay)\b/i,
    /(.+?)\s+owes?\s+me\b/i,
    /(?:what does|what did|how much did)\s+(.+?)\s+(?:owe|pay)\b/i,
    /(?:is|was|has)\s+(.+?)(?:['’]s)?\s+(?:payment|invoice|amount)\s+verified/i,
    /(.+?)(?:['’]s)\s+(?:payment|invoice|amount)\b/i,
    /(?:outstanding|balance|dues?|account)\s+(?:for|of)\s+(.+)/i,
    /(?:what about|tell me about|who is)\s+(.+)/i,
  ];
  for (const pattern of patterns) {
    const match = q.match(pattern);
    if (!match) continue;
    const name = cleanName(match[1]);
    if (name && name.split(/\s+/).length <= 5) return name;
  }
  return null;
}

export async function answerQuestion(
  question: string,
  context: AssistantContext,
): Promise<AssistantReply> {
  const t = getTranslator(context.locale);
  const { summary } = context;
  const text = question.toLowerCase();
  const money = (minor: number) => formatMoney(minor, context.locale, { decimals: false });

  const customers = { href: "/customers", label: t("nav.customers") };
  const suppliers = { href: "/suppliers", label: t("nav.suppliers") };
  const transactions = { href: "/transactions", label: t("nav.transactions") };
  const reports = { href: "/reports", label: t("nav.reports") };

  if (/(hello|hi\b|namaste|नमस्ते)/.test(text)) {
    return { text: t("assistant.answer.greeting") };
  }

  // A sentence that asks to record something becomes a prepared draft, not an
  // answer. The assistant never posts it: the person confirms on the review
  // screen, where every extracted fact and its evidence is visible.
  if (RECORD_INTENT.test(question.trim()) && /\d/.test(text)) {
    const candidates = extractCandidates(question, {
      today: context.today ?? new Date().toISOString().slice(0, 10),
      timeZone: context.timeZone,
    });
    const usable = candidates.find(
      (candidate) => candidate.amountMinor !== null && !candidate.personal,
    );
    if (!usable) {
      return {
        text: t("assistant.answer.prepareNone"),
        action: { href: "/transactions/new", label: t("form.newTitle") },
      };
    }
    return {
      text: t("assistant.answer.prepare"),
      action: {
        href: `/intake?text=${encodeURIComponent(question.trim().slice(0, 400))}`,
        label: t("assistant.answer.prepareAction"),
      },
    };
  }

  // Profit is answered before any name is extracted, so "my profit" is never
  // mistaken for a person.
  if (/(profit|margin|मुनाफ़|लाभ|नफ़ा)/.test(text)) {
    if (summary.income === 0 && summary.expenses === 0) {
      return {
        text: t("assistant.answer.profitNoData", { from: summary.from, to: summary.to }),
        action: reports,
      };
    }
    return {
      text: t("assistant.answer.profit", {
        from: summary.from,
        to: summary.to,
        income: money(summary.income),
        expenses: money(summary.expenses),
        profit: summary.profit < 0 ? `−${money(Math.abs(summary.profit))}` : money(summary.profit),
        net:
          summary.net < 0 ? `−${money(Math.abs(summary.net))}` : money(summary.net),
      }),
      action: reports,
    };
  }

  const isVerificationQuestion = /(verif|evidence|proof|सत्याप|प्रमाण)/.test(text);
  const wantsPayable = /(\bsupplier\b|payable|\bi owe\b|owe (?:a |the |my )?supplier|देना|आपूर्तिकर्ता)/.test(text);
  const name = extractPartyName(question);

  if (name) {
    const resolution = await resolveParty(
      context.businessId,
      name,
      wantsPayable ? "supplier" : undefined,
    );

    if (resolution.status === "none") {
      // The exact failure the audit found: never borrow another person's
      // balance to answer a question about someone who is not on file.
      return {
        text: t("assistant.answer.partyNone", { name }),
        action: wantsPayable ? suppliers : customers,
      };
    }

    if (resolution.status === "ambiguous") {
      const names = resolution.candidates
        .map(
          (candidate) =>
            `${candidate.name} (${candidate.kind === "customer" ? t("party.customers") : t("party.suppliers")})`,
        )
        .join(", ");
      return {
        text: t("assistant.answer.partyAmbiguous", { name, names }),
        action: wantsPayable ? suppliers : customers,
      };
    }

    const party = resolution.party;
    const isCustomer = party.kind === "customer";
    const evidence = await partyEvidence(context.businessId, party.id);
    const action = {
      href: `/${isCustomer ? "customers" : "suppliers"}/${party.id}`,
      label: party.name,
    };

    if (isVerificationQuestion) {
      if (evidence.total === 0) {
        return { text: t("assistant.answer.partyNoEntries", { name: party.name }), action };
      }
      if (evidence.authoritative === 0) {
        return {
          text: t("assistant.answer.partyNoVerified", {
            name: party.name,
            total: evidence.total,
            declared: evidence.declared,
          }),
          action,
        };
      }
      return {
        text: t("assistant.answer.partyVerified", {
          name: party.name,
          authoritative: evidence.authoritative,
          declared: evidence.declared,
          unverified: evidence.unverified,
          amount: money(evidence.verifiedValue),
        }),
        action,
      };
    }

    if (party.advance > 0) {
      return {
        text: t(
          isCustomer ? "assistant.answer.partyAdvanceCustomer" : "assistant.answer.partyAdvanceSupplier",
          { name: party.name, amount: money(party.advance) },
        ),
        action,
      };
    }
    if (party.outstanding > 0) {
      return {
        text: t(isCustomer ? "assistant.answer.partyOwes" : "assistant.answer.partyOwed", {
          name: party.name,
          amount: money(party.outstanding),
        }),
        action,
      };
    }
    return { text: t("assistant.answer.partySettled", { name: party.name }), action };
  }

  if (isVerificationQuestion) {
    if (summary.monthEntries === 0) {
      return { text: t("assistant.answer.verifyNone"), action: transactions };
    }
    return {
      text: t("assistant.answer.verifyEvidence", {
        verified: summary.verifiedEntries,
        declared: summary.declaredClaims,
        unverified: summary.unverifiedEntries,
        total: summary.monthEntries,
        amount: money(summary.verifiedValue),
      }),
      action: transactions,
    };
  }

  if (wantsPayable) {
    if (summary.payable <= 0 && summary.supplierAdvances <= 0) {
      return { text: t("assistant.answer.payableNone"), action: suppliers };
    }
    const top =
      summary.topSupplier && summary.topSupplier.outstanding > 0
        ? ` ${t("assistant.answer.payableTop", {
            name: summary.topSupplier.name,
            amount: money(summary.topSupplier.outstanding),
          })}`
        : "";
    const advance =
      summary.supplierAdvances > 0
        ? ` ${t("assistant.answer.supplierAdvances", { amount: money(summary.supplierAdvances) })}`
        : "";
    return {
      text: `${t("assistant.answer.payable", { amount: money(summary.payable) })}${top}${advance}`,
      action: suppliers,
    };
  }

  if (/(\bowed\b|owe me|receivable|collect|outstanding|due from|मिलना|बकाया|वसूल)/.test(text)) {
    if (summary.receivable <= 0 && summary.customerAdvances <= 0) {
      return { text: t("assistant.answer.receivableNone"), action: customers };
    }
    const top =
      summary.topCustomer && summary.topCustomer.outstanding > 0
        ? ` ${t("assistant.answer.receivableTop", {
            name: summary.topCustomer.name,
            amount: money(summary.topCustomer.outstanding),
          })}`
        : "";
    const advance =
      summary.customerAdvances > 0
        ? ` ${t("assistant.answer.customerAdvances", { amount: money(summary.customerAdvances) })}`
        : "";
    return {
      text: `${t("assistant.answer.receivable", { amount: money(summary.receivable) })}${top}${advance}`,
      action: customers,
    };
  }

  if (/(balance|cash|bank|upi|where.*money|शेष|नकद|बैंक)/.test(text)) {
    return {
      text: t("assistant.answer.balances", {
        total: money(summary.totalMinor),
        cash: money(summary.cashMinor),
        bank: money(summary.bankMinor),
      }),
      action: reports,
    };
  }

  if (/(month|received|paid|income|expense|earn|spen|आय|खर्च|महीन)/.test(text)) {
    const net = summary.net < 0 ? `−${money(Math.abs(summary.net))}` : money(summary.net);
    return {
      text: t("assistant.answer.month", {
        received: money(summary.received),
        paid: money(summary.paid),
        net,
      }),
      action: reports,
    };
  }

  return { text: t("assistant.fallback"), action: reports };
}
