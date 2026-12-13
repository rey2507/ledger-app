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
import { businessDate } from "../timezone";
import { formatDate, getTranslator, type Locale } from "../i18n";
import { formatMoney } from "../money";
import { answerQuestion, type AssistantReply } from "../assistant/answers";
import type { AiEnv } from "../ai/config";
import { collectFacts, type FactSet } from "./facts";
import { cleanReply, replyIsGrounded, replyShapeOk, type Grounding } from "./guard";
import { parseLedgerQuestion, type LedgerIntent } from "./intent";
import { detectQuestionLanguage, languageNameFor } from "./language";
import { previousRange, rangeFor, type DateRange } from "./period";

export interface LedgerAnswerMeta {
  source: "model" | "rules";
  /** Present only when a model produced the text. */
  model?: string;
  intent: LedgerIntent;
  language: string;
  period: string;
  reason?: string;
}

export interface LedgerAnswer {
  reply: AssistantReply;
  meta: LedgerAnswerMeta;
}

function money(minor: number, locale: Locale): string {
  return formatMoney(minor, locale, { decimals: false });
}

function signedMoney(minor: number, locale: Locale): string {
  return minor < 0 ? `−${money(Math.abs(minor), locale)}` : money(minor, locale);
}

function isHindi(locale: Locale, language: string): boolean {
  return locale === "hi" || language === "hi" || language === "hi-Latn";
}

/** Fixed sentences used when the model is unavailable, wrong or skipped. */
export function rulesAnswer(
  facts: FactSet,
  intent: LedgerIntent,
  locale: Locale,
  language: string,
): AssistantReply {
  const t = getTranslator(locale);
  const hi = isHindi(locale, language);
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
  const reversalNote = reversed
    ? hi
      ? " इस अवधि में एक रिवर्सल शामिल है, इसलिए राशि ऋणात्मक है।"
      : " A reversal is included in this period, so the figure is negative."
    : "";

  const flowIntent =
    intent === "received" ||
    intent === "spent" ||
    intent === "profit" ||
    intent === "compare" ||
    intent === "biggest_expenses";

  if (facts.empty && flowIntent) {
    return {
      text: hi
        ? `${range} के बीच कोई प्रविष्टि दर्ज नहीं है, इसलिए इस अवधि का कोई आंकड़ा नहीं है।`
        : `There are no posted entries between ${from} and ${to}, so there is no figure to report for that period.`,
      action: transactions,
    };
  }

  switch (intent) {
    case "received":
      return {
        text: hi
          ? `${range} में नकद आय ${signedMoney(facts.received, locale)} और नकद भुगतान ${signedMoney(facts.paid, locale)} रहा। शुद्ध नकद ${signedMoney(facts.net, locale)}।${reversalNote}`
          : `Between ${range}, cash in was ${signedMoney(facts.received, locale)} and cash out was ${signedMoney(facts.paid, locale)}. Net cash movement was ${signedMoney(facts.net, locale)}.${reversalNote}`,
        action: reports,
      };
    case "spent":
      return {
        text: hi
          ? `${range} में नकद भुगतान ${signedMoney(facts.paid, locale)} और नकद आय ${signedMoney(facts.received, locale)} रहा।${reversalNote}`
          : `Cash paid was ${signedMoney(facts.paid, locale)} between ${range}, and cash in was ${signedMoney(facts.received, locale)}.${reversalNote}`,
        action: reports,
      };
    case "profit": {
      const lines = hi
        ? `${range} में बहीखाते के अनुसार आय ${m(facts.income)} और खर्च ${m(facts.expenses)} है, इसलिए मुनाफ़ा ${signedMoney(facts.profit, locale)} है।`
        : `For ${range} the ledger shows income of ${m(facts.income)} and expenses of ${m(facts.expenses)}, so profit is ${signedMoney(facts.profit, locale)} on an accrual basis.`;
      return { text: lines, action: reports };
    }
    case "receivable": {
      if (facts.receivables <= 0 && facts.customerAdvances <= 0) {
        return { text: t("assistant.answer.receivableNone"), action: customers };
      }
      const top = facts.topCustomers[0];
      const base = hi
        ? `ग्राहकों से कुल ${m(facts.receivables)} मिलना है।`
        : `Customers owe you ${m(facts.receivables)} in total.`;
      const extra = top
        ? hi
          ? ` सबसे अधिक ${m(top.minor)} ${top.name} से मिलना है।`
          : ` ${top.name} owes the most at ${m(top.minor)}.`
        : "";
      return { text: `${base}${extra}`, action: customers };
    }
    case "payable": {
      if (facts.payables <= 0 && facts.supplierAdvances <= 0) {
        return { text: t("assistant.answer.payableNone"), action: suppliers };
      }
      const top = facts.topSuppliers[0];
      const base = hi
        ? `आपूर्तिकर्ताओं को कुल ${m(facts.payables)} देना है।`
        : `You owe suppliers ${m(facts.payables)} in total.`;
      const extra = top
        ? hi
          ? ` सबसे अधिक ${m(top.minor)} ${top.name} को देना है।`
          : ` ${top.name} is the largest at ${m(top.minor)}.`
        : "";
      return { text: `${base}${extra}`, action: suppliers };
    }
    case "balances": {
      const balances = facts.balances;
      if (!balances) return { text: t("assistant.unavailable"), action: reports };
      return {
        text: hi
          ? `दर्ज शेष कुल ${m(balances.totalMinor)} है: ${m(balances.cashMinor)} नकद और ${m(balances.bankMinor)} बैंक या UPI में।`
          : `Recorded balances total ${m(balances.totalMinor)}: ${m(balances.cashMinor)} in cash and ${m(balances.bankMinor)} in bank or UPI accounts.`,
        action: reports,
      };
    }
    case "biggest_expenses": {
      if (facts.topExpenses.length === 0) {
        return {
          text: hi
            ? `${range} में कोई खर्च दर्ज नहीं है।`
            : `No expense is recorded between ${from} and ${to}.`,
          action: reports,
        };
      }
      const [first, second] = facts.topExpenses;
      const base = hi
        ? `सबसे बड़ा खर्च ${first.name} का ${m(first.minor)} है`
        : `Your biggest expense was ${first.name} at ${m(first.minor)}`;
      const extra = second
        ? hi
          ? `, उसके बाद ${second.name} का ${m(second.minor)}।`
          : `, followed by ${second.name} at ${m(second.minor)}.`
        : ".";
      return { text: `${base}${extra}`, action: reports };
    }
    case "compare": {
      const previous = facts.previous;
      if (!previous) return { text: t("assistant.unavailable"), action: reports };
      const change = facts.received - previous.received;
      return {
        text: hi
          ? `इस अवधि में नकद आय ${signedMoney(facts.received, locale)} रही, पिछली अवधि में ${signedMoney(previous.received, locale)}। अंतर ${signedMoney(change, locale)} है।`
          : `Cash in was ${signedMoney(facts.received, locale)} in this period and ${signedMoney(previous.received, locale)} in the previous one. That is a change of ${signedMoney(change, locale)}.`,
        action: reports,
      };
    }
    case "pending": {
      const count = facts.pending.bills.length;
      if (facts.pending.totalMinor <= 0) {
        return {
          text: hi
            ? "अभी कोई बिल बाकी नहीं है।"
            : "No bill is pending right now.",
          action: transactions,
        };
      }
      return {
        text: hi
          ? `${count} बिल बाकी हैं, कुल ${m(facts.pending.totalMinor)}। इनमें ${facts.pending.overdueCount} अतिदेय हैं।`
          : `${count} bills are pending, totalling ${m(facts.pending.totalMinor)}. ${facts.pending.overdueCount} of them are overdue.`,
        action: transactions,
      };
    }
    case "summary": {
      const balances = facts.balances;
      return {
        text: hi
          ? `${range} में नकद आय ${signedMoney(facts.received, locale)} और नकद भुगतान ${signedMoney(facts.paid, locale)}। मुनाफ़ा ${signedMoney(facts.profit, locale)}, ग्राहकों से ${m(facts.receivables)} मिलना और आपूर्तिकर्ताओं को ${m(facts.payables)} देना है।${balances ? ` उपलब्ध शेष ${m(balances.totalMinor)} है।` : ""}${reversalNote}`
          : `Between ${range}, cash in was ${signedMoney(facts.received, locale)} and cash out was ${signedMoney(facts.paid, locale)}. Profit was ${signedMoney(facts.profit, locale)}. Customers owe ${m(facts.receivables)} and you owe suppliers ${m(facts.payables)}.${balances ? ` Recorded balances total ${m(balances.totalMinor)}.` : ""}${reversalNote}`,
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
  return { ok: true, text, model: result.model };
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
    env?: AiEnv;
  },
  deps: {
    config?: AiConfig;
    binding?: AiBinding | null;
    fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
    /** Tests only: skip the database and supply facts directly. */
    factsOverride?: (intent: LedgerIntent, range: DateRange) => Promise<FactSet>;
  } = {},
): Promise<LedgerAnswer> {
  const parsed = parseLedgerQuestion(input.question);
  const detected = input.language || detectQuestionLanguage(input.question).code;
  const today = input.today ?? businessDate(new Date(), input.timeZone);
  const language = detected;

  if (parsed.intent === "greeting") {
    const t = getTranslator(input.locale);
    return {
      reply: { text: t("assistant.answer.greeting") },
      meta: { source: "rules", intent: parsed.intent, language, period: "month" },
    };
  }

  if (parsed.intent === "record") {
    const t = getTranslator(input.locale);
    return {
      reply: {
        text: t("assistant.answer.prepare"),
        action: {
          href: `/intake?text=${encodeURIComponent(input.question.trim().slice(0, 400))}`,
          label: t("assistant.answer.prepareAction"),
        },
      },
      meta: { source: "rules", intent: parsed.intent, language, period: parsed.period },
    };
  }

  if (parsed.intent === "party" || parsed.intent === "verification") {
    // The existing resolver reads one business, never guesses between two
    // people, and never borrows another tenant's balance.
    const dashboard = await getDashboard(input.businessId, input.timeZone);
    const topCustomer = dashboard.topCustomers[0];
    const topSupplier = dashboard.topSuppliers[0];
    const reply = await answerQuestion(input.question, {
      businessId: input.businessId,
      locale: input.locale,
      today,
      timeZone: input.timeZone,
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
    });
    return {
      reply,
      meta: { source: "rules", intent: parsed.intent, language, period: parsed.period },
    };
  }

  const range = rangeFor(parsed.period, today);
  const needsPrevious = parsed.intent === "compare";
  const facts = deps.factsOverride
    ? await deps.factsOverride(parsed.intent, range)
    : await collectFacts({
        businessId: input.businessId,
        timeZone: input.timeZone,
        today,
        intent: parsed.intent,
        range,
        previousRange: needsPrevious ? previousRange(range) : null,
      });

  const fallback = rulesAnswer(facts, parsed.intent, input.locale, language);
  const baseMeta = {
    intent: parsed.intent,
    language,
    period: range.kind,
  };

  const flowIntent =
    parsed.intent === "received" ||
    parsed.intent === "spent" ||
    parsed.intent === "profit" ||
    parsed.intent === "compare" ||
    parsed.intent === "biggest_expenses";

  if (
    input.allowModel === false ||
    parsed.intent === "unknown" ||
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
        reason: input.allowModel === false ? "budget" : "deterministic",
      },
    };
  }

  const explained = await explainFacts(
    { question: input.question, facts, locale: input.locale, language },
    deps,
  );
  if (!explained.ok) {
    return {
      reply: fallback,
      meta: { source: "rules", ...baseMeta, reason: explained.reason },
    };
  }
  return {
    reply: { text: explained.text, action: fallback.action },
    meta: { source: "model", model: explained.model, ...baseMeta },
  };
}
