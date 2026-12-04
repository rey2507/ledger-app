/**
 * READ-ONLY audit harness. Writes nothing to the database.
 * 1. Extracts detectIntent() verbatim from src/components/assistant.tsx and runs
 *    the audit's ten business-owner messages through it.
 * 2. Cross-checks the ledger: journal balance, receivable/payable derivation,
 *    transfer isolation, date windows, and the figures the summary endpoint serves.
 */
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const root = path.resolve(__dirname, "..");
const src = fs.readFileSync(path.join(root, "src/components/assistant.tsx"), "utf8");

const start = src.indexOf("function detectIntent(");
const end = src.indexOf("\n}\n", start);
if (start < 0 || end < 0) throw new Error("detectIntent not found");
let fnSource = src.slice(start, end + 2);
const printed = fnSource.split("\n").length;

// Strip the two TypeScript annotations from the signature only.
fnSource = fnSource.replace("(raw: string): Intent", "(raw)");
const detectIntent = new Function(`${fnSource}; return detectIntent;`)();

const MESSAGES = [
  ["Rahul ne kitna dena hai?", "Rahul owes me (receivable), named party"],
  ["Maine Rahul ko kitna dena hai?", "I owe Rahul (payable), named party"],
  ["Aaj kitna paisa aaya?", "today's receipts"],
  ["Maine kal kitna kharcha kiya?", "yesterday's spend"],
  ["Amit ne payment kar diya kya?", "did Amit pay? (specific txn lookup)"],
  ["Maine 5000 apne dusre account mein transfer kiye.", "record internal transfer"],
  ["Ye personal kharcha tha.", "reclassify previous expense as personal"],
  ["Mujhe pichle mahine ke unpaid payments dikhao.", "last month's unpaid payments"],
  ["Rahul ko 2000 diye the, galat entry ho gayi.", "correct a wrong entry"],
  ["Mujhe samajh nahi aa raha mera business kitna kama raha hai.", "profit / profitability"],
];

const intentToAnswer = {
  receivable: "answer.receivable (business-wide total)",
  payable: "answer.payable (business-wide total)",
  month: "answer.month (last 30 days received/paid/net)",
  verify: "answer.verify (last-30-day verification ratio)",
  balances: "answer.balances (total/cash/bank balances)",
  greeting: "answer.greeting",
  none: "fallback: 'I can help with...' (no action taken)",
};

console.log("=== detectIntent extracted from source: " + printed + " lines ===");
console.log(fnSource.trim());
console.log("\n=== SCENARIO MATRIX ===");
const rows = [];
for (const [message, expectation] of MESSAGES) {
  const intent = detectIntent(message);
  rows.push({ message, expectation, intent: intent ?? "none", answer: intentToAnswer[intent ?? "none"] });
  console.log(
    `${(intent ?? "none").padEnd(11)} | ${message.padEnd(62)} | expected: ${expectation}`,
  );
}
fs.writeFileSync(
  path.join(__dirname, "audit-intent-results.json"),
  JSON.stringify(rows, null, 2),
);

const db = new DatabaseSync(path.join(root, "data/ledger.db"), { readOnly: true });
const q = (sql, params = []) => db.prepare(sql).all(...params).map((r) => ({ ...r }));
const one = (sql, params = []) => {
  const r = db.prepare(sql).get(...params);
  return r ? { ...r } : null;
};

console.log("\n=== LEDGER INTEGRITY ===");
const imbalance = q(`
  SELECT t.id, t.ref, SUM(jl.debit_minor) AS debit, SUM(jl.credit_minor) AS credit
  FROM transactions t JOIN journal_lines jl ON jl.transaction_id = t.id
  GROUP BY t.id HAVING SUM(jl.debit_minor) <> SUM(jl.credit_minor)`);
console.log("transactions with unbalanced journal lines:", imbalance.length);

const totals = one(`SELECT COUNT(*) n, MIN(business_date) first_date, MAX(business_date) last_date FROM transactions`);
console.log("transactions:", totals);
const lines = one(`SELECT COUNT(*) n, SUM(debit_minor) d, SUM(credit_minor) c FROM journal_lines`);
console.log("journal lines:", lines, "balanced:", lines.d === lines.c);

const orphan = q(`SELECT jl.id FROM journal_lines jl LEFT JOIN ledger_accounts la ON la.id = jl.ledger_account_id WHERE la.business_id IS NULL`);
console.log("journal lines with no ledger account:", orphan.length);

const statusMix = q(`SELECT status, verification_status, COUNT(*) n FROM transactions GROUP BY status, verification_status ORDER BY n DESC`);
console.log("status mix:", statusMix);

console.log("\n=== PARTIES (what a named question should resolve) ===");
const parties = q(`
  SELECT p.name, p.kind,
    SUM(jl.debit_minor - jl.credit_minor) AS ledger_net
  FROM parties p JOIN journal_lines jl ON jl.ledger_account_id = p.ledger_account_id
  GROUP BY p.id ORDER BY ABS(ledger_net) DESC`);
console.log(parties);
console.log("party named Rahul:", parties.filter((p) => /rahul/i.test(p.name)).length);
console.log("party named Amit:", parties.filter((p) => /amit/i.test(p.name)).length);

console.log("\n=== WHAT THE SUMMARY ENDPOINT SERVES (last 30 days) ===");
const today = new Date().toISOString().slice(0, 10);
const from30 = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
const window = one(
  `SELECT
     COALESCE(SUM(CASE WHEN type IN ('money_in','income') AND status='posted' THEN amount_minor END),0) received,
     COALESCE(SUM(CASE WHEN type IN ('money_out','expense') AND status='posted' THEN amount_minor END),0) paid,
     COUNT(CASE WHEN status='posted' THEN 1 END) entries,
     COUNT(CASE WHEN status='posted' AND verification_status IN ('matched','successful') THEN 1 END) verified
   FROM transactions WHERE business_date BETWEEN ? AND ?`,
  [from30, today]);

console.log("window:", from30, "to", today, window);
const todayOnly = one(
  `SELECT COALESCE(SUM(amount_minor),0) received_today, COUNT(*) n
   FROM transactions WHERE business_date = ? AND status='posted' AND type IN ('money_in','income')`,
  [today]);
console.log("TODAY's actual receipts:", todayOnly);
const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const ydaySpend = one(
  `SELECT COALESCE(SUM(amount_minor),0) spent, COUNT(*) n
   FROM transactions WHERE business_date = ? AND status='posted' AND type IN ('money_out','expense')`,
  [yesterday]);
console.log("YESTERDAY's actual spend:", ydaySpend);

const lastMonth = new Date(Date.now() - 86400000 * 30);
const lmFrom = `${lastMonth.getUTCFullYear()}-${String(lastMonth.getUTCMonth() + 1).padStart(2, "0")}-01`;
const lmTo = new Date(Date.UTC(lastMonth.getUTCFullYear(), lastMonth.getUTCMonth() + 2, 0)).toISOString().slice(0, 10);
const unpaid = one(
  `SELECT COUNT(*) n, COALESCE(SUM(amount_minor),0) total FROM transactions
   WHERE business_date BETWEEN ? AND ? AND status='posted'
     AND verification_status NOT IN ('matched','successful')`, [lmFrom, lmTo]);
console.log("last calendar month:", lmFrom, "to", lmTo, "unverified (proxy for unpaid):", unpaid);

console.log("\n=== TRANSFERS vs INCOME/EXPENSE ISOLATION ===");
const transfers = one(`SELECT COUNT(*) n, COALESCE(SUM(amount_minor),0) total FROM transactions WHERE type='transfer' AND status='posted'`);
const transferTouchingIncome = q(`
  SELECT t.ref, la.kind, SUM(jl.debit_minor) d, SUM(jl.credit_minor) c
  FROM transactions t JOIN journal_lines jl ON jl.transaction_id = t.id
  JOIN ledger_accounts la ON la.id = jl.ledger_account_id
  WHERE t.type='transfer' AND la.kind IN ('income','expense') GROUP BY t.id, la.kind`);
console.log("transfers:", transfers);
console.log("transfer lines touching income/expense accounts:", transferTouchingIncome.length);

const reversalEffect = q(`
  SELECT t.ref, t.type, t.status, t.verification_status FROM transactions t
  WHERE t.type='reversal' OR t.status='reversed'`);
console.log("reversal pair:", reversalEffect);

console.log("\n=== RECEIVABLE / PAYABLE DERIVATION ===");
const cust = q(`
  SELECT p.name, SUM(jl.debit_minor - jl.credit_minor) net FROM parties p
  JOIN journal_lines jl ON jl.ledger_account_id = p.ledger_account_id
  WHERE p.kind='customer' AND p.is_archived=0 GROUP BY p.id ORDER BY net DESC`);
const sup = q(`
  SELECT p.name, SUM(jl.debit_minor - jl.credit_minor) net FROM parties p
  JOIN journal_lines jl ON jl.ledger_account_id = p.ledger_account_id
  WHERE p.kind='supplier' AND p.is_archived=0 GROUP BY p.id ORDER BY net ASC`);
const receivable = cust.reduce((s, p) => s + Math.max(p.net, 0), 0);
const advances = cust.reduce((s, p) => s + Math.max(-p.net, 0), 0);
const payable = sup.reduce((s, p) => s + Math.max(-p.net, 0), 0);
console.log("customers (name, ledger_net):", cust);
console.log("receivable total:", receivable, "customer advances silently excluded:", advances);
console.log("suppliers (name, ledger_net):", sup);
console.log("payable total:", payable);

console.log("\n=== BALANCES ===");
const acct = q(`
  SELECT fa.name, fa.kind, fa.opening_balance_minor + COALESCE((
      SELECT SUM(jl.debit_minor - jl.credit_minor) FROM journal_lines jl
      WHERE jl.ledger_account_id = fa.ledger_account_id),0) AS balance
  FROM financial_accounts fa WHERE fa.is_archived=0 ORDER BY fa.sort_order`);
console.log(acct);
console.log("total:", acct.reduce((s, a) => s + a.balance, 0));

console.log("\n=== DATE WINDOW HONESTY CHECK ===");
const groupByMonth = q(`
  SELECT substr(business_date,1,7) month, COUNT(*) n,
    SUM(CASE WHEN type IN ('money_in','income') THEN amount_minor ELSE 0 END) inflow
  FROM transactions WHERE status='posted' GROUP BY month ORDER BY month DESC`);
console.log(groupByMonth);
db.close();
