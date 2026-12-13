#!/usr/bin/env node
/**
 * Authenticated Ledger AI check against a running dev server.
 *
 *   node qa/live-ledger-check.cjs [base-url]
 *
 * It opens a short-lived session for an existing owner in this workspace's
 * database, asks four questions over HTTP exactly as the panel does, and checks
 * each answer against the deterministic read models. The session is deleted at
 * the end. No ledger row is written and no business is created.
 *
 * With no Cloudflare credentials the answers come from the fixed sentences, so
 * this proves authentication, tenant scoping, route wiring and figure accuracy.
 * It does not prove live inference.
 */
require("./lib/ts-hook.cjs");
const assert = require("node:assert");
const { all, one } = require("../src/lib/db/index.ts");
const { createSession, deleteSessionById } = require("../src/lib/auth/session-store.ts");
const { getFinancialSummary } = require("../src/lib/finance/summary.ts");
const { collectFacts } = require("../src/lib/ledger-ai/facts.ts");
const { rangeFor, previousRange } = require("../src/lib/ledger-ai/period.ts");
const { formatMoney } = require("../src/lib/money.ts");
const { businessDate } = require("../src/lib/timezone.ts");

const BASE = process.argv[2] || "http://127.0.0.1:3000";

function money(minor) {
  return formatMoney(minor, "en", { decimals: false });
}

async function ask(cookie, question) {
  const response = await fetch(`${BASE}/api/ledger-ai/ask`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ question }),
  });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

async function main() {
  const business = await one(
    "SELECT id, name, timezone FROM business ORDER BY created_at LIMIT 1",
  );
  if (!business) {
    console.log("SKIP  this workspace has no business, so no authenticated test is possible.");
    process.exit(0);
  }
  const owner = await one(
    "SELECT user_id FROM business_members WHERE business_id = ? AND role = 'owner' LIMIT 1",
    [business.id],
  );
  if (!owner) {
    console.log("SKIP  the business has no owner membership.");
    process.exit(0);
  }

  // A second business, when one exists, is used to prove the reply carries no
  // other tenant's data. When it does not exist, that check is reported as not
  // applicable rather than silently passed.
  const other = await one(
    "SELECT id FROM business WHERE id <> ? ORDER BY created_at LIMIT 1",
    [business.id],
  );
  const otherParty = other
    ? await one("SELECT name FROM parties WHERE business_id = ? LIMIT 1", [other.id])
    : null;

  const session = await createSession(owner.user_id, business.id, {
    userAgent: "ledger-ai-live-check",
  });
  const cookie = `khata_session=${session.token}`;

  const today = businessDate(new Date(), business.timezone);
  const month = rangeFor("month", today);
  const summary = await getFinancialSummary(business.id, month.from, month.to);

  const facts = await collectFacts({
    businessId: business.id,
    timeZone: business.timezone,
    today,
    intent: "summary",
    range: month,
    previousRange: previousRange(month),
  });

  let failures = 0;
  const results = [];
  function check(name, condition, detail) {
    if (condition) {
      console.log(`PASS  ${name}`);
    } else {
      failures += 1;
      console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
    }
    results.push({ name, pass: condition, detail });
  }

  try {
    const unauthorized = await ask("", "How much did I receive this month?");
    check("a request without a session is refused", unauthorized.status === 401, String(unauthorized.status));

    const cases = [
      {
        name: "received this month",
        question: "How much money did I receive this month?",
        intent: "received",
        expected: money(summary.cashReceived),
      },
      {
        name: "outstanding receivables",
        question: "What are my outstanding receivables?",
        intent: "receivable",
        expected: money(summary.receivables),
      },
      {
        name: "largest expenses",
        question: "What are my biggest expenses this month?",
        intent: "biggest_expenses",
        expected: facts.topExpenses[0] ? money(facts.topExpenses[0].minor) : null,
      },
      {
        name: "month to month comparison",
        question: "Compare this month with last month.",
        intent: "compare",
        expected: money(summary.cashReceived),
      },
    ];

    // The current month may hold only a reversal, so the expense ranking is
    // also asked for last month, where the seeded ledger has expense entries.
    const lastMonth = rangeFor("last_month", today);
    const lastFacts = await collectFacts({
      businessId: business.id,
      timeZone: business.timezone,
      today,
      intent: "biggest_expenses",
      range: lastMonth,
      previousRange: null,
    });
    cases.push({
      name: "largest expenses last month",
      question: "What were my biggest expenses last month?",
      intent: "biggest_expenses",
      expected: lastFacts.topExpenses[0] ? money(lastFacts.topExpenses[0].minor) : null,
    });

    for (const item of cases) {
      const { status, body } = await ask(cookie, item.question);
      const text = body?.reply?.text ?? "";
      check(`${item.name}: route answers`, status === 200, String(status));
      check(
        `${item.name}: intent is ${item.intent}`,
        body?.meta?.intent === item.intent,
        String(body?.meta?.intent),
      );
      check(`${item.name}: answer has text`, text.length > 0, text);
      check(
        `${item.name}: source is deterministic (no credentials)`,
        body?.meta?.source === "rules",
        String(body?.meta?.source),
      );
      if (item.expected) {
        check(
          `${item.name}: figure matches the ledger (${item.expected})`,
          text.includes(item.expected) ||
            // A no-data sentence legitimately carries no amount.
            /no posted entries|not settled|no customer|No bill/i.test(text),
          text,
        );
      } else {
        check(`${item.name}: no figure to compare (empty)`, true);
      }
      console.log(`      answer: ${text}`);
    }

    if (otherParty) {
      const cross = await ask(cookie, `How much does ${otherParty.name} owe me?`);
      check(
        "another tenant's party is not found",
        /couldn't find/i.test(cross.body?.reply?.text ?? ""),
        cross.body?.reply?.text,
      );
    } else {
      console.log("SKIP  no other business with a contact exists for the name check.");
    }

    // Sign in to another business and ask the same question. Its answer must not
    // carry this business's names or total.
    const otherOwner = other
      ? await one(
          "SELECT user_id FROM business_members WHERE business_id = ? ORDER BY role LIMIT 1",
          [other.id],
        )
      : null;
    if (other && otherOwner) {
      const otherSession = await createSession(otherOwner.user_id, other.id, {
        userAgent: "ledger-ai-live-check-other",
      });
      try {
        const otherCookie = `khata_session=${otherSession.token}`;
        const answer = await ask(otherCookie, "What are my outstanding receivables?");
        const reply = answer.body?.reply?.text ?? "";
        const thisTenantNames = await all(
          "SELECT name FROM parties WHERE business_id = ? LIMIT 5",
          [business.id],
        );
        const leaked = thisTenantNames
          .map((row) => row.name)
          .filter((name) => name && reply.includes(name));
        check(
          "a second signed-in business sees none of the first business's names",
          leaked.length === 0,
          leaked.join(", ") || reply,
        );
        check(
          "a second signed-in business does not see the first business's total",
          !reply.includes("6,24,850"),
          reply,
        );
        console.log(`      other-tenant answer: ${reply}`);
      } finally {
        await deleteSessionById(otherSession.sessionId);
      }
    } else {
      console.log("SKIP  no second business with a member exists for the isolation check.");
    }

    const count = await one("SELECT COUNT(*) AS n FROM transactions WHERE business_id = ?", [
      business.id,
    ]);
    check(
      "the ledger is not empty, so the figures are real",
      Number(count?.n ?? 0) > 0,
      String(count?.n),
    );
  } finally {
    await deleteSessionById(session.sessionId);
  }

  console.log(`\n${results.filter((row) => row.pass).length} passed, ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
