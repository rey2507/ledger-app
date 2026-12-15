import "server-only";

import { getTranslator, type Locale } from "../i18n";
import { formatMoney } from "../money";
import { extractCandidates } from "../intake/extract";
import {
  extractPartyName,
  planFromRules,
  type QueryPlan,
} from "../ledger-ai/plan";
import { partyFacts } from "../ledger-ai/retrieve";
import { ledgerTranslator, resolveLedgerLanguage } from "../ledger-ai/multilingual";
import type { Resolution } from "../parties/resolve";

/**
 * The deterministic answer text for one question.
 *
 * This module no longer reads the question with its own regular expressions.
 * `ledger-ai/plan.ts` is the only parser, and this file renders an answer from
 * the plan and from facts it is given or reads. That is what makes a question
 * mean the same thing on every route.
 *
 * The rules stay the same as before:
 *
 *   - the assistant may only restate what the ledger contains;
 *   - it does not choose a "most likely" person;
 *   - it does not treat a cash movement as profit;
 *   - it does not treat a dropdown as proof of payment;
 *   - a write request becomes a link to the review screen.
 */

export interface AssistantReply {
  text: string;
  action?: { href: string; label: string };
  /**
   * Present when the question could mean more than one person. The screen may
   * offer these names. Nothing is chosen here.
   */
  clarify?: { kind: "party"; options: { id: string; name: string; kind: string }[] };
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
  /** The answer language selected in the assistant, when one was chosen. */
  language?: string;
  summary: AssistantAnswerSummary;
  /** Business-local today, for reading a sentence as an entry. */
  today?: string;
  timeZone?: string;
}

/** Kept for callers that imported it from here. The parser lives in plan.ts. */
export { extractPartyName };

function clarification(resolution: Extract<Resolution, { status: "ambiguous" }>) {
  return {
    kind: "party" as const,
    options: resolution.candidates.slice(0, 5).map((candidate) => ({
      id: candidate.id,
      name: candidate.name,
      kind: candidate.kind,
    })),
  };
}

export async function answerQuestion(
  question: string,
  context: AssistantContext,
  options: { plan?: QueryPlan } = {},
): Promise<AssistantReply> {
  const base = getTranslator(context.locale);
  const t = context.language
    ? ledgerTranslator(resolveLedgerLanguage(context.language, context.locale, null), (key, vars) =>
        base(key as Parameters<typeof base>[0], vars),
      )
    : base;
  const { summary } = context;
  const today = context.today ?? new Date().toISOString().slice(0, 10);
  const money = (minor: number) => formatMoney(minor, context.locale, { decimals: false });

  const customers = { href: "/customers", label: t("nav.customers") };
  const suppliers = { href: "/suppliers", label: t("nav.suppliers") };
  const transactions = { href: "/transactions", label: t("nav.transactions") };
  const reports = { href: "/reports", label: t("nav.reports") };

  const planned: { ok: true; plan: QueryPlan } | { ok: false; reason: string } = options.plan
    ? { ok: true, plan: options.plan }
    : planFromRules(question.trim(), today);
  if (!planned.ok) return { text: t("assistant.fallback"), action: reports };
  const plan: QueryPlan = planned.plan;
  const intent = plan.intent;

  if (intent === "greeting") {
    return { text: t("assistant.answer.greeting") };
  }

  // A sentence that asks to record something becomes a prepared draft, not an
  // answer. The assistant never posts it: the person confirms on the review
  // screen, where every extracted fact and its evidence is visible.
  if (intent === "record") {
    const candidates = extractCandidates(question, {
      today,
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

  // Profit is answered before any person is looked up, so "my profit" is never
  // mistaken for a contact.
  if (intent === "profit") {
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
        net: summary.net < 0 ? `−${money(Math.abs(summary.net))}` : money(summary.net),
      }),
      action: reports,
    };
  }

  if (intent === "party") {
    const name = plan.party.text ?? "";
    if (!name && !plan.party.partyId) {
      return { text: t("assistant.fallback"), action: reports };
    }

    const side = plan.party.side === "either" ? undefined : plan.party.side;
    const { resolution, evidence } = await partyFacts(
      context.businessId,
      name,
      side,
      plan.party.partyId,
    );

    if (resolution.status === "none") {
      // The exact failure the audit found: never borrow another person's
      // balance to answer a question about someone who is not on file.
      return {
        text: t("assistant.answer.partyNone", { name }),
        action: plan.party.side === "supplier" ? suppliers : customers,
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
        action: plan.party.side === "supplier" ? suppliers : customers,
        clarify: clarification(resolution),
      };
    }

    const party = resolution.party;
    const isCustomer = party.kind === "customer";
    const action = {
      href: `/${isCustomer ? "customers" : "suppliers"}/${party.id}`,
      label: party.name,
    };

    if (plan.focus === "verification") {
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

  if (intent === "verification") {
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

  if (intent === "payable") {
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

  if (intent === "receivable") {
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

  if (intent === "balances") {
    return {
      text: t("assistant.answer.balances", {
        total: money(summary.totalMinor),
        cash: money(summary.cashMinor),
        bank: money(summary.bankMinor),
      }),
      action: reports,
    };
  }

  if (
    intent === "received" ||
    intent === "spent" ||
    intent === "pending" ||
    intent === "summary" ||
    intent === "compare" ||
    intent === "biggest_expenses"
  ) {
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

  // The five retrieval intents are answered by `ledger-ai/answer.ts`, which has
  // the rows a summary cannot carry.
  return { text: t("assistant.fallback"), action: reports };
}
