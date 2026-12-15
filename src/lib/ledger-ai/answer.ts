/**
 * Ledger AI answers.
 *
 * Order of work for every question:
 *
 *   1. read the intent and the period deterministically;
 *   2. compute the figures from the ledger (never from a model);
 *   3. ask the model only to put those figures into one or two sentences;
 *   4. check every number in the reply against the computed figures;
 *   5. fall back to a fixed sentence when the model is absent, slow, wrong or
 *      over budget.
 *
 * A write request never reaches step 3. It becomes a link to the existing
 * intake review screen, where the person checks a draft and confirms it through
 * the normal posting engine.
 */

import "server-only";

import { callAi } from "../ai/client";
import {
  aiConfigured,
  loadAiContext,
  resolveAiConfig,
  type AiBinding,
  type AiConfig,
} from "../ai/config";
import { getDashboard } from "../queries/dashboard";
import { outstandingOf } from "../queries/parties";
import { resolveParty, type Resolution } from "../parties/resolve";
import { businessDate } from "../timezone";
import { formatDate, getTranslator, type Locale } from "../i18n";
import { formatMoney } from "../money";
import { answerQuestion, type AssistantReply } from "../assistant/answers";
import type { AiEnv } from "../ai/config";
import { collectFacts, type FactSet } from "./facts";
import {
  cleanReply,
  replyClaimsAction,
  replyIsGrounded,
  replyShapeOk,
  type Grounding,
} from "./guard";
import { detectQuestionLanguage, languageNameFor } from "./language";
import { previousRange, type DateRange } from "./period";
import {
  ledgerMessage,
  ledgerTranslator,
  resolveLedgerLanguage,
  toLedgerLanguage,
  type LedgerLanguage,
  type MessageKey,
} from "./multilingual";
import { followUpPlan, planDateRange, planFromRules, type PlanIntent, type QueryPlan } from "./plan";
import { planFromModel } from "./plan-model";
import { lastPlan, type ContextState } from "./context";
import {
  classificationHints,
  duplicateCandidates,
  reconciliationFacts,
  searchTransactions,
  unmatchedStatementLines,
  type ClassificationHint,
  type DuplicateGroup,
  type ReconciliationFacts,
  type ReusedReference,
  type SearchRow,
  type UnmatchedRow,
} from "./retrieve";

export interface LedgerAnswerMeta {
  source: "model" | "rules";
  /** Present only when a model produced the text. */
  model?: string;
  intent: PlanIntent;
  language: string;
  period: string;
  reason?: string;
  /** `rules`, `model` or `followup` read the plan. */
  planSource?: "rules" | "model" | "followup";
  /** Provider calls this answer actually made. Never a promise of a call. */
  modelCalls?: number;
  /** Short codes only: no prompt, reply or token. */
  diagnostics?: { planModel?: string; explain?: string };
}

export interface LedgerAnswer {
  reply: AssistantReply;
  meta: LedgerAnswerMeta;
  /** The validated plan, for a caller that wants to store the context. */
  plan?: QueryPlan;
}

function money(minor: number, locale: Locale): string {
  return formatMoney(minor, locale, { decimals: false });
}

function signedMoney(minor: number, locale: Locale): string {
  return minor < 0 ? `−${money(Math.abs(minor), locale)}` : money(minor, locale);
}

/** Translator for the fixed Ledger AI text in the selected language. */
function answerTranslator(locale: Locale, language: string) {
  const base = getTranslator(locale);
  return ledgerTranslator(resolveLedgerLanguage(language, locale, null), (key, vars) =>
    base(key as Parameters<typeof base>[0], vars),
  );
}

/** Fixed sentences used when the model is unavailable, wrong or skipped. */
export function rulesAnswer(
  facts: FactSet,
  intent: PlanIntent,
  locale: Locale,
  language: string,
): AssistantReply {
  const t = answerTranslator(locale, language);
  const m = (value: number) => money(value, locale);
  const from = formatDate(facts.range.from, locale);
  const to = formatDate(facts.range.to, locale);
  const range = `${from} – ${to}`;
  const reports = { href: "/reports", label: t("nav.reports") };
  const customers = { href: "/customers", label: t("nav.customers") };
  const suppliers = { href: "/suppliers", label: t("nav.suppliers") };
  const transactions = { href: "/transactions", label: t("nav.transactions") };
  // A reversal can make a period's cash flow negative even though no money
  // came in. The sentence then carries the sign and says a reversal is
  // included, rather than reporting the absolute value as money received.
  const reversed = facts.received < 0 || facts.paid < 0;
  const reversal = reversed ? t("ledger.reversal") : "";

  const flowIntent =
    intent === "received" ||
    intent === "spent" ||
    intent === "profit" ||
    intent === "compare" ||
    intent === "biggest_expenses";

  if (facts.empty && flowIntent) {
    return { text: t("ledger.emptyFlow", { from, to }), action: transactions };
  }

  switch (intent) {
    case "received":
      return {
        text: t("ledger.received", {
          range,
          received: signedMoney(facts.received, locale),
          paid: signedMoney(facts.paid, locale),
          net: signedMoney(facts.net, locale),
          reversal,
        }),
        action: reports,
      };
    case "spent":
      return {
        text: t("ledger.spent", {
          range,
          paid: signedMoney(facts.paid, locale),
          received: signedMoney(facts.received, locale),
          reversal,
        }),
        action: reports,
      };
    case "profit":
      return {
        text: t("ledger.profit", {
          range,
          income: m(facts.income),
          expenses: m(facts.expenses),
          profit: signedMoney(facts.profit, locale),
        }),
        action: reports,
      };
    case "receivable": {
      if (facts.receivables <= 0 && facts.customerAdvances <= 0) {
        return { text: t("assistant.answer.receivableNone"), action: customers };
      }
      const top = facts.topCustomers[0];
      const base = t("assistant.answer.receivable", { amount: m(facts.receivables) });
      const extra = top
        ? ` ${t("assistant.answer.receivableTop", { name: top.name, amount: m(top.minor) })}`
        : "";
      return { text: `${base}${extra}`, action: customers };
    }
    case "payable": {
      if (facts.payables <= 0 && facts.supplierAdvances <= 0) {
        return { text: t("assistant.answer.payableNone"), action: suppliers };
      }
      const top = facts.topSuppliers[0];
      const base = t("assistant.answer.payable", { amount: m(facts.payables) });
      const extra = top
        ? ` ${t("assistant.answer.payableTop", { name: top.name, amount: m(top.minor) })}`
        : "";
      return { text: `${base}${extra}`, action: suppliers };
    }
    case "balances": {
      const balances = facts.balances;
      if (!balances) return { text: t("assistant.unavailable"), action: reports };
      return {
        text: t("assistant.answer.balances", {
          total: m(balances.totalMinor),
          cash: m(balances.cashMinor),
          bank: m(balances.bankMinor),
        }),
        action: reports,
      };
    }
    case "biggest_expenses": {
      if (facts.topExpenses.length === 0) {
        return { text: t("ledger.biggestNone", { from, to }), action: reports };
      }
      const [first, second] = facts.topExpenses;
      const base = t("ledger.biggest", { name: first.name, amount: m(first.minor) });
      const extra = second
        ? t("ledger.biggestSecond", { name: second.name, amount: m(second.minor) })
        : ".";
      return { text: `${base}${extra}`, action: reports };
    }
    case "compare": {
      const previous = facts.previous;
      if (!previous) return { text: t("assistant.unavailable"), action: reports };
      return {
        text: t("ledger.compare", {
          received: signedMoney(facts.received, locale),
          previous: signedMoney(previous.received, locale),
          change: signedMoney(facts.received - previous.received, locale),
        }),
        action: reports,
      };
    }
    case "pending": {
      if (facts.pending.totalMinor <= 0) {
        return { text: t("ledger.pendingNone"), action: transactions };
      }
      return {
        text: t("ledger.pending", {
          count: facts.pending.bills.length,
          total: m(facts.pending.totalMinor),
          overdue: facts.pending.overdueCount,
        }),
        action: transactions,
      };
    }
    case "summary": {
      const balances = facts.balances
        ? t("ledger.summaryBalances", { total: m(facts.balances.totalMinor) })
        : "";
      return {
        text: t("ledger.summary", {
          range,
          received: signedMoney(facts.received, locale),
          paid: signedMoney(facts.paid, locale),
          profit: signedMoney(facts.profit, locale),
          receivables: m(facts.receivables),
          payables: m(facts.payables),
          balances,
          reversal,
        }),
        action: reports,
      };
    }
    case "verification":
      return { text: t("assistant.fallback"), action: transactions };
    default:
      return { text: t("assistant.fallback"), action: reports };
  }
}

/** The facts as the model sees them: text, never rows. */
export function factsForModel(facts: FactSet, locale: Locale) {
  // The sign is part of the fact. A reversal month has a negative receipt, and
  // the model must see that minus rather than an absolute value.
  const money = (minor: number) =>
    `${minor < 0 ? "−" : ""}${formatMoney(minor, locale, { decimals: false })}`;
  return {
    period: { from: facts.range.from, to: facts.range.to },
    money: {
      received: money(facts.received),
      paid: money(facts.paid),
      net_cash_movement: money(facts.net),
      income: money(facts.income),
      expenses: money(facts.expenses),
      profit: money(facts.profit),
      customers_owe: money(facts.receivables),
      owed_to_suppliers: money(facts.payables),
      cash: facts.balances ? money(facts.balances.cashMinor) : null,
      bank: facts.balances ? money(facts.balances.bankMinor) : null,
      total_balance: facts.balances ? money(facts.balances.totalMinor) : null,
    },
    counts: {
      entries: facts.entries,
      pending_bills: facts.pending.bills.length,
      overdue_bills: facts.pending.overdueCount,
    },
    customers_who_owe: facts.topCustomers.map((row) => ({ name: row.name, amount: money(row.minor) })),
    suppliers_to_pay: facts.topSuppliers.map((row) => ({ name: row.name, amount: money(row.minor) })),
    biggest_expenses: facts.topExpenses.map((row) => ({ name: row.name, amount: money(row.minor) })),
    pending_bills: facts.pending.bills.map((bill) => ({
      party: bill.party,
      amount: money(bill.minor),
      due: bill.dueDate,
      overdue_days: bill.overdueDays,
    })),
    previous_period: facts.previous
      ? {
          from: facts.previous.range.from,
          to: facts.previous.range.to,
          received: money(facts.previous.received),
          paid: money(facts.previous.paid),
          profit: money(facts.previous.profit),
        }
      : null,
  };
}

/** Every number a grounded reply may contain. */
export function groundingFor(facts: FactSet): Grounding {
  const moneyMinor = [
    facts.received,
    facts.paid,
    facts.net,
    facts.income,
    facts.expenses,
    facts.profit,
    facts.receivables,
    facts.payables,
    facts.customerAdvances,
    facts.supplierAdvances,
    facts.pending.totalMinor,
    ...facts.topCustomers.map((row) => row.minor),
    ...facts.topSuppliers.map((row) => row.minor),
    ...facts.topExpenses.map((row) => row.minor),
    ...facts.pending.bills.map((bill) => bill.minor),
    ...(facts.balances
      ? [facts.balances.cashMinor, facts.balances.bankMinor, facts.balances.totalMinor]
      : []),
  ];
  const counts = [
    facts.entries,
    facts.pending.bills.length,
    facts.pending.overdueCount,
    facts.topCustomers.length,
    facts.topSuppliers.length,
    facts.topExpenses.length,
    ...facts.pending.bills.map((bill) => bill.overdueDays),
    ...(facts.previous ? [facts.previous.entries] : []),
  ];
  const years = [facts.range.from, facts.range.to, facts.previous?.range.from, facts.previous?.range.to]
    .filter((value): value is string => Boolean(value))
    .map((value) => Number(value.slice(0, 4)));
  return { moneyMinor, counts, years };
}

const SYSTEM_PROMPT = (language: string) =>
  `You are Ledger AI, the assistant inside an Indian small-business ledger app. ` +
  `Answer in ${language}. Use ONLY the supplied facts. ` +
  `Never calculate, estimate, total or compare numbers yourself; the facts already contain every figure. ` +
  `Never invent a name, bill, customer, supplier or transaction. ` +
  `Write money exactly as it appears in the facts. ` +
  `Keep the answer to one or three short sentences, plain text, no markdown. ` +
  `If facts.counts.entries is 0, say that no entries are recorded for that period. ` +
  `Never give tax, legal, investment or accounting advice. ` +
  `The app is read-only: do not offer to record, edit or delete anything.`;

/** One model explanation of already-computed facts. */
export async function explainFacts(
  input: { question: string; facts: FactSet; locale: Locale; language: string },
  deps: {
    config?: AiConfig;
    binding?: AiBinding | null;
    fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
    /** Claims a provider slot. Called only when a call is about to be sent. */
    beforeCall?: () => Promise<boolean>;
  } = {},
): Promise<{ ok: true; text: string; model: string } | { ok: false; reason: string }> {
  let config = deps.config;
  if (!config) {
    const context = await loadAiContext();
    config = resolveAiConfig({ env: context.env, binding: deps.binding ?? context.binding });
  }
  if (!aiConfigured(config)) {
    return { ok: false, reason: config.mode === "unconfigured" ? config.reason : "not_configured" };
  }
  if (deps.beforeCall && !(await deps.beforeCall())) {
    return { ok: false, reason: "budget" };
  }

  const result = await callAi(
    config,
    {
      messages: [
        { role: "system", content: SYSTEM_PROMPT(languageNameFor(input.language)) },
        {
          role: "user",
          content: JSON.stringify({
            question: input.question.slice(0, 400),
            facts: factsForModel(input.facts, input.locale),
          }),
        },
      ],
      // A reasoning model spends tokens before it writes. At 220 the reply came
      // back empty (`bad_response`, no_content) on the preview.
      maxTokens: 1_200,
      temperature: 0,
    },
    { binding: deps.binding ?? null, fetchImpl: deps.fetchImpl },
  );

  if (!result.ok) return { ok: false, reason: result.reason };
  const text = cleanReply(result.text);
  if (!replyShapeOk(text) || !replyIsGrounded(text, groundingFor(input.facts))) {
    return { ok: false, reason: "ungrounded" };
  }
  // A grounded number does not make a write claim true. The assistant is
  // read-only, so any claim to have changed the books is refused.
  if (replyClaimsAction(text)) return { ok: false, reason: "action_claim" };
  return { ok: true, text, model: result.model };
}

function amount(minor: number, locale: Locale): string {
  return formatMoney(minor, locale, { decimals: false });
}

function searchAnswer(
  rows: SearchRow[],
  truncated: boolean,
  locale: Locale,
  language: string,
): AssistantReply {
  const t = answerTranslator(locale, language);
  const action = { href: "/transactions", label: t("ledger.activity") };
  if (rows.length === 0) return { text: t("ledger.searchNone"), action };
  const first = rows[0];
  const line = `${amount(first.amountMinor, locale)} · ${first.date}${first.partyName ? ` · ${first.partyName}` : ""}`;
  const word = rows.length === 1 ? t("ledger.searchEntryOne") : t("ledger.searchEntryMany");
  const head = t("ledger.searchHead", {
    count: rows.length,
    word,
    more: truncated ? t("ledger.searchMore") : "",
  });
  const tail = t("ledger.mostRecent", { line });
  return { text: `${head}${tail}`, action };
}

function unmatchedAnswer(
  rows: UnmatchedRow[],
  truncated: boolean,
  locale: Locale,
  language: string,
): AssistantReply {
  const t = answerTranslator(locale, language);
  const action = { href: "/upi/import", label: t("ledger.bankStatements") };
  if (rows.length === 0) return { text: t("ledger.unmatchedNone"), action };
  const total = rows.reduce((sum, row) => sum + row.amountMinor, 0);
  const first = rows[0];
  const line = `${amount(first.amountMinor, locale)} · ${first.date}${first.counterparty ? ` · ${first.counterparty}` : ""}`;
  return {
    text: t("ledger.unmatched", {
      count: rows.length,
      more: truncated ? t("ledger.searchMore") : "",
      total: amount(total, locale),
      line,
    }),
    action,
  };
}

function duplicateAnswer(
  groups: DuplicateGroup[],
  references: ReusedReference[],
  locale: Locale,
  language: string,
): AssistantReply {
  const t = answerTranslator(locale, language);
  const action = { href: "/transactions", label: t("ledger.activity") };
  if (groups.length === 0 && references.length === 0) {
    return { text: t("ledger.duplicateNone"), action };
  }
  const parts: string[] = [];
  if (groups.length > 0) {
    const first = groups[0];
    parts.push(
      t("ledger.duplicateGroups", {
        count: groups.length,
        amount: amount(first.amountMinor, locale),
        date: first.date,
        times: first.count,
      }),
    );
  }
  if (references.length > 0) {
    const first = references[0];
    parts.push(
      t("ledger.duplicateRefs", {
        count: references.length,
        ref: first.reference,
        times: first.count,
      }),
    );
  }
  parts.push(t("ledger.duplicateNote"));
  return { text: parts.join(" "), action };
}

function classificationAnswer(
  hints: ClassificationHint[],
  partyText: string | null,
  locale: Locale,
  language: string,
): AssistantReply {
  const t = answerTranslator(locale, language);
  const action = { href: "/transactions", label: t("ledger.activity") };
  if (hints.length === 0) return { text: t("ledger.classificationNone"), action };
  const [first, second] = hints;
  const who = partyText ? `${partyText}: ` : "";
  const body = t("ledger.classification", { category: first.category, count: first.count });
  const extra = second
    ? t("ledger.classificationNext", { category: second.category, count: second.count })
    : "";
  const note = t("ledger.classificationNote");
  return { text: `${who}${body}${extra}${note}`, action };
}

/** The list of people a name could mean, or the fixed "not found" sentence. */
function partyClarifyAnswer(
  resolution: Extract<Resolution, { status: "none" | "ambiguous" }>,
  locale: Locale,
  language: string,
  action: { href: string; label: string },
): AssistantReply {
  const t = answerTranslator(locale, language);
  if (resolution.status === "none") {
    return { text: t("assistant.answer.partyNone", { name: resolution.query }), action };
  }
  const options = resolution.candidates.slice(0, 5).map((candidate) => ({
    id: candidate.id,
    name: candidate.name,
    kind: candidate.kind,
  }));
  const names = options.map((option) => option.name).join(", ");
  return {
    text: t("assistant.answer.partyAmbiguous", { name: resolution.query, names }),
    action,
    clarify: { kind: "party", options },
  };
}

function reconciliationAnswer(
  facts: ReconciliationFacts,
  locale: Locale,
  language: string,
): AssistantReply {
  const t = answerTranslator(locale, language);
  const action = { href: "/upi/import", label: t("ledger.bankStatements") };
  return {
    text: [
      t("ledger.reconcileUnmatched", {
        count: facts.unmatchedLines,
        total: amount(facts.unmatchedMinor, locale),
      }),
      t("ledger.reconcileMatched", { count: facts.matchedLines }),
      t("ledger.reconcileEvidence", {
        authoritative: facts.authoritativeEntries,
        declared: facts.declaredEntries,
        unverified: facts.unverifiedEntries,
      }),
    ].join(" "),
    action,
  };
}

export async function answerLedgerQuestion(
  input: {
    question: string;
    businessId: string;
    timeZone: string;
    locale: Locale;
    /** Language hint from speech recognition, if any. */
    language?: string | null;
    today?: string;
    /** False when the daily spend limit is already used up. */
    allowModel?: boolean;
    /** A person the owner picked from a clarification list. Checked by the caller. */
    selectedPartyId?: string | null;
    env?: AiEnv;
    /** A short-lived conversation context, already opened and bound. */
    context?: ContextState | null;
  },
  deps: {
    config?: AiConfig;
    binding?: AiBinding | null;
    fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
    /** Tests only: skip the database and supply facts directly. */
    factsOverride?: (intent: PlanIntent, range: DateRange) => Promise<FactSet>;
    /** Claims one provider slot. Called only when a call is about to be made. */
    claim?: () => Promise<boolean>;
  } = {},
): Promise<LedgerAnswer> {
  const detected = input.language || detectQuestionLanguage(input.question).code;
  const today = input.today ?? businessDate(new Date(), input.timeZone);
  const language = resolveLedgerLanguage(input.language, input.locale, detected);
  const responseLocale = (toLedgerLanguage(language) ?? input.locale) as Locale;
  const base = getTranslator(responseLocale);
  const t = ledgerTranslator(language, (key, vars) =>
    base(key as Parameters<typeof base>[0], vars),
  );

  // One claim per provider call, made at the moment of the call. A plan read by
  // the rules costs nothing, and a second call is a second claim.
  let modelCalls = 0;
  const claimModel = async (): Promise<boolean> => {
    if (input.allowModel === false) return false;
    if (deps.claim) {
      const ok = await deps.claim();
      if (ok) modelCalls += 1;
      return ok;
    }
    if (modelCalls >= 1) return false;
    modelCalls += 1;
    return true;
  };

  // 1. The rules read the question.
  let result = planFromRules(input.question, today);
  let planSource: "rules" | "model" | "followup" = "rules";

  // 2. A short follow-up may reuse the last plan and change only the period.
  if (!result.ok && input.context) {
    const follow = followUpPlan(lastPlan(input.context), input.question, today);
    if (follow.ok) {
      result = follow;
      planSource = "followup";
    }
  }

  // 3. A model may try, but only to produce this same object.
  let modelProblem: string | undefined;
  if (!result.ok) {
    const modelled = await planFromModel(
      { question: input.question, today, language },
      {
        config: deps.config,
        binding: deps.binding,
        fetchImpl: deps.fetchImpl,
        env: input.env,
        beforeCall: claimModel,
      },
    );
    if (modelled.ok) {
      result = modelled;
      planSource = "model";
    } else {
      modelProblem = modelled.detail ?? modelled.reason;
    }
  }

  // 4. Nothing read it. Say the fixed sentence and do not guess.
  if (!result.ok) {
    return {
      reply: { text: t("assistant.fallback"), action: { href: "/reports", label: t("nav.reports") } },
      meta: {
        source: "rules",
        intent: "unknown",
        language,
        period: "month",
        reason: input.allowModel === false ? "budget" : modelProblem ?? result.reason,
        planSource: "rules",
        modelCalls,
        diagnostics: modelProblem ? { planModel: modelProblem } : undefined,
      },
    };
  }

  // A person picked from the clarification list is used as an id. The caller
  // checks that the id belongs to this business before it reaches this point.
  let plan = result.plan;
  if (
    input.selectedPartyId &&
    (plan.intent === "party" || plan.intent === "search_transactions" || plan.intent === "suggest_classification")
  ) {
    plan = { ...plan, party: { ...plan.party, partyId: input.selectedPartyId } };
  }

  if (plan.intent === "greeting") {
    return {
      reply: { text: t("assistant.answer.greeting") },
      meta: { source: "rules", intent: plan.intent, language, period: "month", planSource },
      plan,
    };
  }

  if (plan.intent === "record") {
    return {
      reply: {
        text: t("assistant.answer.prepare"),
        action: {
          href: `/intake?text=${encodeURIComponent(input.question.trim().slice(0, 400))}`,
          label: t("assistant.answer.prepareAction"),
        },
      },
      meta: { source: "rules", intent: plan.intent, language, period: "month", planSource },
      plan,
    };
  }

  // 5. A person or the evidence behind entries. The resolver is the same one
  // the contact screens use, and it never guesses between two people.
  if (plan.intent === "party" || plan.intent === "verification") {
    const dashboard = await getDashboard(input.businessId, input.timeZone);
    const topCustomer = dashboard.topCustomers[0];
    const topSupplier = dashboard.topSuppliers[0];
    const reply = await answerQuestion(
      input.question,
      {
        businessId: input.businessId,
        locale: responseLocale,
        today,
        timeZone: input.timeZone,
        language,
        summary: {
          from: dashboard.from,
          to: dashboard.to,
          received: dashboard.received,
          paid: dashboard.paid,
          net: dashboard.net,
          income: dashboard.incomeBooked,
          expenses: dashboard.expenseBooked,
          profit: dashboard.profit,
          receivable: dashboard.receivable,
          payable: dashboard.payable,
          customerAdvances: dashboard.customerAdvances,
          supplierAdvances: dashboard.supplierAdvances,
          cashMinor: dashboard.cashMinor,
          bankMinor: dashboard.bankMinor,
          totalMinor: dashboard.totalMinor,
          monthEntries: dashboard.monthEntries,
          verifiedEntries: dashboard.verifiedEntries,
          verifiedValue: dashboard.verifiedValue,
          declaredClaims: dashboard.declaredClaims,
          unverifiedEntries: dashboard.unverifiedEntries,
          topCustomer: topCustomer
            ? { name: topCustomer.name, outstanding: outstandingOf(topCustomer) }
            : null,
          topSupplier: topSupplier
            ? { name: topSupplier.name, outstanding: outstandingOf(topSupplier) }
            : null,
        },
      },
      { plan },
    );
    return {
      reply,
      meta: { source: "rules", intent: plan.intent, language, period: plan.range.kind, planSource },
      plan,
    };
  }

  // 6. Read-only retrieval. These rows never reach a model and never change a row.
  if (plan.intent === "search_transactions") {
    // The words must name a person in this business before any row is read. An
    // unknown name never becomes "show everything".
    if (!plan.party.partyId && plan.party.text) {
      const side = plan.party.side === "either" ? undefined : plan.party.side;
      const resolution = await resolveParty(input.businessId, plan.party.text, side);
      if (resolution.status === "resolved") {
        plan = {
          ...plan,
          party: { ...plan.party, partyId: resolution.party.id, side: resolution.party.kind },
        };
      } else {
        return {
          reply: partyClarifyAnswer(resolution, responseLocale, language, {
            href: "/transactions",
            label: t("nav.transactions"),
          }),
          meta: { source: "rules", intent: plan.intent, language, period: plan.range.kind, planSource, modelCalls },
          plan,
        };
      }
    }
    const found = await searchTransactions(input.businessId, plan, today);
    return {
      reply: searchAnswer(found.rows, found.truncated, responseLocale, language),
      meta: { source: "rules", intent: plan.intent, language, period: plan.range.kind, planSource },
      plan,
    };
  }
  if (plan.intent === "unmatched_payments") {
    const found = await unmatchedStatementLines(input.businessId, plan, today);
    return {
      reply: unmatchedAnswer(found.rows, found.truncated, responseLocale, language),
      meta: { source: "rules", intent: plan.intent, language, period: plan.range.kind, planSource },
      plan,
    };
  }
  if (plan.intent === "duplicate_candidates") {
    const found = await duplicateCandidates(input.businessId, today);
    return {
      reply: duplicateAnswer(found.groups, found.references, responseLocale, language),
      meta: { source: "rules", intent: plan.intent, language, period: plan.range.kind, planSource },
      plan,
    };
  }
  if (plan.intent === "suggest_classification") {
    const hints = await classificationHints(input.businessId, plan.party.partyId, today);
    return {
      reply: classificationAnswer(hints, plan.party.text, responseLocale, language),
      meta: { source: "rules", intent: plan.intent, language, period: plan.range.kind, planSource },
      plan,
    };
  }
  if (plan.intent === "explain_reconciliation") {
    const facts = await reconciliationFacts(input.businessId);
    return {
      reply: reconciliationAnswer(facts, responseLocale, language),
      meta: { source: "rules", intent: plan.intent, language, period: plan.range.kind, planSource },
      plan,
    };
  }

  // 7. A total for a period. The figures come from the ledger, never a model.
  const range = planDateRange(plan, today);
  const needsPrevious = plan.intent === "compare";
  const facts = deps.factsOverride
    ? await deps.factsOverride(plan.intent, range)
    : await collectFacts({
        businessId: input.businessId,
        timeZone: input.timeZone,
        today,
        intent: plan.intent,
        range,
        previousRange: needsPrevious ? previousRange(range) : null,
      });

  const fallback = rulesAnswer(facts, plan.intent, responseLocale, language);
  const baseMeta = {
    intent: plan.intent,
    language,
    period: range.kind,
    planSource,
  };

  const flowIntent =
    plan.intent === "received" ||
    plan.intent === "spent" ||
    plan.intent === "profit" ||
    plan.intent === "compare" ||
    plan.intent === "biggest_expenses";

  if (
    plan.confidence < 0.5 ||
    (facts.empty && flowIntent) ||
    // A reversal makes receipts or payments negative. A model can invert that
    // sign in prose, and a wrong sign is worse than the fixed sentence.
    facts.received < 0 ||
    facts.paid < 0
  ) {
    return {
      reply: fallback,
      meta: {
        source: "rules",
        ...baseMeta,
        reason: "deterministic",
        modelCalls,
      },
      plan,
    };
  }

  const explained = await explainFacts(
    { question: input.question, facts, locale: responseLocale, language },
    { ...deps, beforeCall: claimModel },
  );
  if (!explained.ok) {
    return {
      reply: fallback,
      meta: {
        source: "rules",
        ...baseMeta,
        reason: explained.reason,
        modelCalls,
        diagnostics: { explain: explained.reason },
      },
      plan,
    };
  }
  return {
    reply: { text: explained.text, action: fallback.action },
    meta: {
      source: "model",
      model: explained.model,
      ...baseMeta,
      modelCalls,
      diagnostics: modelProblem ? { planModel: modelProblem } : undefined,
    },
    plan,
  };
}
