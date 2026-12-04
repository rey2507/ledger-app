/**
 * The vocabulary the product uses for money. Every figure shown anywhere in
 * Khata maps to exactly one of these definitions, and every definition names
 * the ledger rows it is computed from. No figure is inferred from a hint, a
 * similar word or a cash movement.
 */
export interface FinancialDefinition {
  key: string;
  label: string;
  /** What it answers, in the words a shop owner would use. */
  meaning: string;
  /** Exact calculation over the ledger. */
  formula: string;
  /** Which side of double entry it reads. */
  source: string;
  /** `flow` is inside the selected period; `position` is as of the period end. */
  kind: "flow" | "position";
}

export const FINANCIAL_DEFINITIONS: FinancialDefinition[] = [
  {
    key: "cashReceived",
    label: "Cash received",
    meaning: "Money that actually came into your cash box, bank or UPI account from a sale or a customer payment.",
    formula:
      "Σ amount of posted money_in and income entries in the period, minus the amount of any reversal of such an entry. Transfers between your own accounts are excluded.",
    source: "transactions (type, amount_minor, status) + reversal link",
    kind: "flow",
  },
  {
    key: "cashPaid",
    label: "Cash paid",
    meaning: "Money that actually left your accounts for a cost or a supplier payment.",
    formula:
      "Σ amount of posted money_out and expense entries in the period, minus the amount of any reversal of such an entry.",
    source: "transactions (type, amount_minor, status) + reversal link",
    kind: "flow",
  },
  {
    key: "netCashMovement",
    label: "Net cash movement",
    meaning: "How much more (or less) money is in your accounts at the end of the period. This is not profit.",
    formula: "cashReceived − cashPaid",
    source: "derived",
    kind: "flow",
  },
  {
    key: "income",
    label: "Income (earned)",
    meaning: "Sales and services you earned in the period, whether or not the customer has paid yet.",
    formula:
      "Σ amount of posted income and credit_sale entries in the period, minus reversals of such entries. Credit sales count here on the day of the bill.",
    source: "transactions (types income, credit_sale) + reversal link",
    kind: "flow",
  },
  {
    key: "expenses",
    label: "Expenses (incurred)",
    meaning: "Costs you incurred in the period, whether or not you have paid the supplier yet.",
    formula:
      "Σ amount of posted expense and credit_purchase entries in the period, minus reversals of such entries.",
    source: "transactions (types expense, credit_purchase) + reversal link",
    kind: "flow",
  },
  {
    key: "profit",
    label: "Profit (accrual)",
    meaning: "What the business earned after its costs, counting bills when they were made rather than when cash moved.",
    formula: "income − expenses",
    source: "derived from income and expenses above",
    kind: "flow",
  },
  {
    key: "receivables",
    label: "Customer receivables",
    meaning: "What customers still owe you, person by person, as the ledger records it.",
    formula:
      "For each customer: max(debit − credit on their ledger account, 0), summed. A customer in credit is not netted against another customer.",
    source: "journal_lines on customer receivable accounts, as of the period end",
    kind: "position",
  },
  {
    key: "payables",
    label: "Supplier payables",
    meaning: "What you still owe suppliers, person by person.",
    formula:
      "For each supplier: max(credit − debit on their ledger account, 0), summed. A supplier you have overpaid is shown separately as an advance.",
    source: "journal_lines on supplier payable accounts, as of the period end",
    kind: "position",
  },
  {
    key: "customerAdvances",
    label: "Advances received from customers",
    meaning: "Money a customer has paid you before it was earned. It is a liability, not income.",
    formula:
      "For each customer: max(credit − debit on their ledger account, 0), summed. Never added to income.",
    source: "journal_lines on customer receivable accounts, as of the period end",
    kind: "position",
  },
  {
    key: "supplierAdvances",
    label: "Advances paid to suppliers",
    meaning: "Money you have paid a supplier before receiving the goods or bill. It is an asset, not an expense.",
    formula:
      "For each supplier: max(debit − credit on their ledger account, 0), summed. Never added to expenses.",
    source: "journal_lines on supplier payable accounts, as of the period end",
    kind: "position",
  },
  {
    key: "transfers",
    label: "Internal transfers",
    meaning: "Money moved between your own accounts. It is neither income nor an expense.",
    formula: "Σ amount of posted transfer entries in the period",
    source: "transactions (type transfer). Never touches income or expense accounts.",
    kind: "flow",
  },
  {
    key: "ownerContributions",
    label: "Owner contributions",
    meaning: "Money the owner put into the business. It is not sales income.",
    formula: "Σ credits to equity ledger accounts in the period",
    source: "journal_lines on ledger accounts of kind equity",
    kind: "flow",
  },
  {
    key: "ownerWithdrawals",
    label: "Owner withdrawals",
    meaning: "Money the owner took out for personal use. It is not a business expense.",
    formula: "Σ debits to equity ledger accounts in the period",
    source: "journal_lines on ledger accounts of kind equity",
    kind: "flow",
  },
];

export const FINANCIAL_DEFINITION_BY_KEY = Object.fromEntries(
  FINANCIAL_DEFINITIONS.map((definition) => [definition.key, definition]),
) as Record<string, FinancialDefinition>;
