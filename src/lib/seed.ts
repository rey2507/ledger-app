import "server-only";

import { addDays } from "./format";
import { driverKind, newId, nowIso, one, run } from "./db";
import { createTransaction, reverseTransaction, type TxFormInput } from "./ledger";
import { businessDate } from "./timezone";

/**
 * A demo workspace only. Everything below goes through the same posting engine
 * as real data, so the seeded books balance exactly like hand-entered ones.
 */

const BUSINESS_ID = "biz-kaveri";
const OWNER_ID = "usr-meera";
const TIMEZONE = "Asia/Kolkata";

declare global {
  // eslint-disable-next-line no-var
  var __khataSeedGuard: boolean | undefined;
}

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261202);

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)];
}

function money(min: number, max: number): number {
  const value = min + rand() * (max - min);
  return Math.round(value / 50) * 50 * 100; // rounded to ₹50, in paise
}

async function ledgerAccount(code: string, name: string, kind: string, system = 0): Promise<string> {
  const id = newId();
  await run(
    `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, BUSINESS_ID, code, name, kind, system, nowIso()],
  );
  return id;
}

const CUSTOMERS = [
  {
    id: "cus-suresh",
    name: "Suresh Kumar",
    phone: "+91 98450 21874",
    gstin: null,
    address: "12, Muniswara Layout, Kadugodi, Bengaluru",
    notes: "Building contractor. Settles by UPI at the end of each month.",
  },
  {
    id: "cus-lakshmi",
    name: "Lakshmi Traders",
    phone: "+91 99001 45632",
    gstin: "29AACFL2345K1Z8",
    address: "Shop 4, Commercial Street, Bengaluru",
    notes: "Wholesale buyer, 30-day credit.",
  },
  {
    id: "cus-aditya",
    name: "Aditya Interiors",
    phone: "+91 98861 77420",
    gstin: "29AAFCA9173P1ZQ",
    address: "3rd Floor, Brookefield, Bengaluru",
    notes: "Interior fit-out projects. Always asks for a GST bill.",
  },
  {
    id: "cus-ravi",
    name: "Ravi Electricals",
    phone: "+91 90080 33217",
    gstin: null,
    address: "Market Road, Whitefield",
    notes: "Buys switches in small quantities, pays by cash.",
  },
  {
    id: "cus-nandini",
    name: "Nandini Apartments",
    phone: "+91 80471 22990",
    gstin: null,
    address: "Nandini Residency, Varthur Road",
    notes: "Apartment association. Maintenance purchases, cheque payment.",
  },
  {
    id: "cus-prakash",
    name: "Prakash & Sons",
    phone: "+91 97400 56123",
    gstin: "29AAHFP4410M1Z2",
    address: "Old Madras Road, Bengaluru",
    notes: "Distributor for fittings. Long-standing account.",
  },
  {
    id: "cus-meghna",
    name: "Meghna Enterprises",
    phone: "+91 99860 71145",
    gstin: null,
    address: "Hoodi Industrial Area",
    notes: "Facility maintenance. Needs delivery challans with every order.",
  },
  {
    id: "cus-vinod",
    name: "Vinod Kumar",
    phone: "+91 91082 44901",
    gstin: null,
    address: "Kundalahalli Gate",
    notes: "Walk-in customer, mostly cash.",
  },
];

const SUPPLIERS = [
  {
    id: "sup-havells",
    name: "Havells Distributors",
    phone: "+91 80 4082 5500",
    gstin: "29AABCH7781D1ZX",
    address: "Peenya Industrial Estate, Bengaluru",
    notes: "Switches, MCBs and fans. 45-day credit.",
  },
  {
    id: "sup-omsai",
    name: "Om Sai Electricals",
    phone: "+91 98450 90211",
    gstin: null,
    address: "SP Road, Bengaluru",
    notes: "Wires and cables, mostly cash purchases.",
  },
  {
    id: "sup-anand",
    name: "Anand Hardware Wholesale",
    phone: "+91 99024 18873",
    gstin: "29AAKFA2231R1Z6",
    address: "Yeshwanthpur, Bengaluru",
    notes: "Fittings and sanitaryware.",
  },
  {
    id: "sup-sriram",
    name: "Sri Ram Cables",
    phone: "+91 96112 40308",
    gstin: null,
    address: "Bommanahalli, Bengaluru",
    notes: "Cable drums, delivered by tempo.",
  },
  {
    id: "sup-kiran",
    name: "Kiran Packaging",
    phone: "+91 88670 52116",
    gstin: null,
    address: "Hoskote",
    notes: "Cartons, tape and packing material.",
  },
];

const INCOME_CATEGORIES = [
  { id: "cat-retail", name: "Retail sales" },
  { id: "cat-wholesale", name: "Wholesale sales" },
  { id: "cat-installation", name: "Installation service" },
  { id: "cat-repair", name: "Repair service" },
  { id: "cat-other-income", name: "Other income" },
];

const EXPENSE_CATEGORIES = [
  { id: "cat-stock", name: "Stock purchase" },
  { id: "cat-rent", name: "Shop rent" },
  { id: "cat-power", name: "Electricity" },
  { id: "cat-salary", name: "Staff salary" },
  { id: "cat-transport", name: "Transport" },
  { id: "cat-packaging", name: "Packaging" },
  { id: "cat-tea", name: "Tea and refreshments" },
  { id: "cat-repairs", name: "Repairs and maintenance" },
  { id: "cat-bank", name: "Bank charges" },
  { id: "cat-commission", name: "Commission" },
];

type SeedTx = Partial<TxFormInput> & {
  type: string;
  amountMinor: number;
  date: string;
  accountKind?: string;
};

function buildTransaction(partial: SeedTx): TxFormInput {
  const methodFor: Record<string, string> = {
    cash: "cash",
    upi: "upi",
    bank: "bank_transfer",
  };
  return {
    type: partial.type,
    amount: (partial.amountMinor / 100).toFixed(2),
    date: partial.date,
    time: partial.time ?? `${9 + Math.floor(rand() * 10)}:${pick(["05", "12", "20", "35", "47", "58"])}`,
    description: partial.description ?? "",
    notes: partial.notes ?? "",
    partyId: partial.partyId ?? "",
    categoryId: partial.categoryId ?? "",
    accountId: partial.accountId ?? "",
    counterAccountId: partial.counterAccountId ?? "",
    method: partial.method ?? methodFor[partial.accountKind ?? ""] ?? "",
    referenceNo: partial.referenceNo ?? "",
    dueDate: partial.dueDate ?? "",
    verificationStatus: partial.verificationStatus ?? "unverified",
    verificationSource: partial.verificationSource ?? "manual_entry",
    evidenceRef: partial.evidenceRef ?? "",
  };
}

export async function ensureSeeded(): Promise<void> {
  if (globalThis.__khataSeedGuard) return;

  // On D1 the published ledger is provisioned once by the import step, never
  // seeded inside a request: 146 demo postings would need far more than the 50
  // queries a single Worker invocation is allowed on this plan.
  if ((await driverKind()) === "d1") {
    globalThis.__khataSeedGuard = true;
    return;
  }

  const existing = await one<{ n: number }>(`SELECT COUNT(*) AS n FROM business`);
  if ((existing?.n ?? 0) > 0) {
    globalThis.__khataSeedGuard = true;
    return;
  }
  if (globalThis.__khataSeedGuard) return;
  globalThis.__khataSeedGuard = true;
  try {
    await seed();
  } catch (error) {
    globalThis.__khataSeedGuard = false;
    throw error;
  }
}

async function seed(): Promise<void> {
  const at = nowIso();

  await run(
    `INSERT INTO business (id, name, legal_name, currency, locale, timezone, address, phone, email, gstin, created_at, updated_at)
     VALUES (?, ?, ?, 'INR', 'en', 'Asia/Kolkata', ?, ?, ?, ?, ?, ?)`,
    [
      BUSINESS_ID,
      "Kaveri Electricals",
      "Kaveri Electricals & Hardware",
      "No. 14, 2nd Cross, Whitefield Main Road, Bengaluru 560066",
      "+91 80 4112 7788",
      "accounts@kaverielectricals.in",
      "29ABCDE1234F1Z5",
      at,
      at,
    ],
  );

  // No password is written here: the bootstrap step gives this account a random
  // one and records it in data/initial-credentials.txt.
  await run(`INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, ?, 'owner', ?)`, [
    OWNER_ID,
    "Meera Raghavan",
    "meera@kaverielectricals.in",
    at,
  ]);

  await run(
    `INSERT INTO business_members (id, business_id, user_id, role, created_at)
     VALUES (?, ?, ?, 'owner', ?)`,
    [newId(), BUSINESS_ID, OWNER_ID, at],
  );

  // Money accounts
  const accountDefs = [
    {
      id: "acc-cash",
      name: "Cash counter",
      kind: "cash",
      institution: null,
      masked: null,
      opening: 142_50_000,
      opened: "2026-04-01",
      sort: 1,
    },
    {
      id: "acc-hdfc",
      name: "HDFC Current",
      kind: "bank",
      institution: "HDFC Bank",
      masked: "4821",
      opening: 8_65_40_000,
      opened: "2026-04-01",
      sort: 2,
    },
    {
      id: "acc-upi",
      name: "UPI — BharatPe",
      kind: "upi",
      institution: "BharatPe",
      masked: "7788",
      opening: 56_80_000,
      opened: "2026-04-01",
      sort: 3,
    },
  ];

  for (const account of accountDefs) {
    const ledgerId = await ledgerAccount(
      `AST-${account.id.toUpperCase()}`,
      account.name,
      "asset",
      1,
    );
    await run(
      `INSERT INTO financial_accounts (id, business_id, ledger_account_id, name, kind, institution,
        masked_number, opening_balance_minor, opening_date, notes, is_archived, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?)`,
      [
        account.id,
        BUSINESS_ID,
        ledgerId,
        account.name,
        account.kind,
        account.institution,
        account.masked,
        account.opening,
        account.opened,
        account.sort,
        at,
        at,
      ],
    );
  }

  for (const category of INCOME_CATEGORIES) {
    const ledgerId = await ledgerAccount(`INC-${category.id.toUpperCase()}`, category.name, "income");
    await run(
      `INSERT INTO categories (id, business_id, ledger_account_id, kind, name, is_archived, created_at)
       VALUES (?, ?, ?, 'income', ?, 0, ?)`,
      [category.id, BUSINESS_ID, ledgerId, category.name, at],
    );
  }

  for (const category of EXPENSE_CATEGORIES) {
    const ledgerId = await ledgerAccount(`EXP-${category.id.toUpperCase()}`, category.name, "expense");
    await run(
      `INSERT INTO categories (id, business_id, ledger_account_id, kind, name, is_archived, created_at)
       VALUES (?, ?, ?, 'expense', ?, 0, ?)`,
      [category.id, BUSINESS_ID, ledgerId, category.name, at],
    );
  }

  for (const customer of CUSTOMERS) {
    const ledgerId = await ledgerAccount(`AR-${customer.id.toUpperCase()}`, customer.name, "receivable");
    await run(
      `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, contact_person, phone, email, gstin, address, notes, is_archived, created_at, updated_at)
       VALUES (?, ?, ?, 'customer', ?, NULL, ?, NULL, ?, ?, ?, 0, ?, ?)`,
      [
        customer.id,
        BUSINESS_ID,
        ledgerId,
        customer.name,
        customer.phone,
        customer.gstin,
        customer.address,
        customer.notes,
        at,
        at,
      ],
    );
  }

  for (const supplier of SUPPLIERS) {
    const ledgerId = await ledgerAccount(`AP-${supplier.id.toUpperCase()}`, supplier.name, "payable");
    await run(
      `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, contact_person, phone, email, gstin, address, notes, is_archived, created_at, updated_at)
       VALUES (?, ?, ?, 'supplier', ?, NULL, ?, NULL, ?, ?, ?, 0, ?, ?)`,
      [
        supplier.id,
        BUSINESS_ID,
        ledgerId,
        supplier.name,
        supplier.phone,
        supplier.gstin,
        supplier.address,
        supplier.notes,
        at,
        at,
      ],
    );
  }

  const today = businessDate(new Date(), TIMEZONE);
  const queued: SeedTx[] = [];

  const saleNotes = [
    "Counter sale — switches and sockets",
    "Sale of 12 LED panels",
    "Wiring material for site",
    "MCB boxes and distribution board",
    "Fans and regulators",
    "Bathroom fittings",
    "Cable drum, 90 m",
    "Doorbell and accessories",
    "Water pump replacement",
    "Installation charges",
  ];
  const serviceNotes = [
    "Installation — 3BHK flat",
    "Repair visit and parts",
    "Wiring work, 2 rooms",
    "Water heater installation",
  ];
  const expenseNotes: Record<string, string[]> = {
    "cat-rent": ["Shop rent — monthly", "Shop rent — Godown portion"],
    "cat-power": ["BESCOM bill", "BESCOM bill — shop and godown"],
    "cat-salary": ["Salary — Ramesh", "Salary — Sunita", "Salary — delivery boy"],
    "cat-stock": ["Stock top-up", "Cash purchase of fittings"],
    "cat-transport": ["Tempo hire — delivery", "Auto charges — Whitefield"],
    "cat-packaging": ["Cartons and tape", "Bubble wrap and covers"],
    "cat-tea": ["Tea for staff", "Snacks for delivery team"],
    "cat-repairs": ["Shop shutter repair", "Signboard repair"],
    "cat-bank": ["Current account charges", "Cash deposit charges"],
    "cat-commission": ["Agent commission — Kadugodi site"],
  };

  const accountPick = (kinds: string[]) => {
    const kind = pick(kinds);
    return kind === "cash" ? "acc-cash" : kind === "upi" ? "acc-upi" : "acc-hdfc";
  };
  const kindOf = (accountId: string) =>
    accountId === "acc-cash" ? "cash" : accountId === "acc-upi" ? "upi" : "bank";

  // Relationship entries: every customer is billed, most pay something back.
  for (const customer of CUSTOMERS) {
    const bills = 1 + Math.floor(rand() * 3);
    for (let index = 0; index < bills; index += 1) {
      const date = addDays(today, -(5 + Math.floor(rand() * 110)));
      queued.push({
        type: "credit_sale",
        amountMinor: money(6_000, 92_000),
        date,
        description: `${pick(saleNotes)} — ${customer.name}`,
        partyId: customer.id,
        categoryId: rand() > 0.3 ? "cat-retail" : "cat-wholesale",
        referenceNo: `INV/${date.slice(0, 4)}/${Math.floor(100 + rand() * 899)}`,
        notes: rand() > 0.7 ? "30-day credit as agreed." : "",
        verificationStatus: "unverified",
      } as SeedTx);
    }
    const payments = Math.floor(rand() * 3);
    for (let index = 0; index < payments; index += 1) {
      const date = addDays(today, -(2 + Math.floor(rand() * 100)));
      const accountId = accountPick(["upi", "bank", "cash"]);
      queued.push({
        type: "money_in",
        amountMinor: money(4_000, 65_000),
        date,
        description: `Payment received — ${customer.name}`,
        partyId: customer.id,
        accountId,
        accountKind: kindOf(accountId),
        referenceNo: rand() > 0.5 ? `UPI/${Math.floor(400000000000 + rand() * 599999999999)}` : "",
        // A seeded entry is a record, never evidence. Statuses stay unverified
        // until a real statement is reconciled against them.
        verificationStatus: "unverified",
        verificationSource: "manual_entry",
      } as SeedTx);
    }
  }

  // Supplier bills and payments.
  for (const supplier of SUPPLIERS) {
    const bills = 1 + Math.floor(rand() * 2);
    for (let index = 0; index < bills; index += 1) {
      const date = addDays(today, -(8 + Math.floor(rand() * 105)));
      queued.push({
        type: "credit_purchase",
        amountMinor: money(12_000, 1_40_000),
        date,
        description: `Stock bill — ${supplier.name}`,
        partyId: supplier.id,
        categoryId: "cat-stock",
        referenceNo: `BILL/${Math.floor(1000 + rand() * 8999)}`,
        verificationStatus: "unverified",
      } as SeedTx);
    }
    if (rand() > 0.35) {
      const date = addDays(today, -(3 + Math.floor(rand() * 95)));
      const accountId = accountPick(["bank", "upi"]);
      queued.push({
        type: "money_out",
        amountMinor: money(10_000, 90_000),
        date,
        description: `Payment to ${supplier.name}`,
        partyId: supplier.id,
        accountId,
        accountKind: kindOf(accountId),
        referenceNo: `NEFT/${Math.floor(100000000 + rand() * 899999999)}`,
        verificationStatus: "unverified",
        verificationSource: "manual_entry",
      } as SeedTx);
    }
  }

  // Daily counter trade and running costs across four months.
  for (let day = 0; day < 120; day += 1) {
    const date = addDays(today, -day);
    const count = rand() < 0.22 ? 0 : rand() < 0.72 ? 1 : rand() < 0.94 ? 2 : 3;
    for (let index = 0; index < count; index += 1) {
      const roll = rand();
      if (roll < 0.5) {
        const accountId = accountPick(["cash", "upi", "cash", "bank"]);
        const categoryId = rand() > 0.25 ? "cat-retail" : rand() > 0.5 ? "cat-installation" : "cat-repair";
        queued.push({
          type: "income",
          amountMinor: money(600, 38_000),
          date,
          description: pick(categoryId === "cat-retail" ? saleNotes : serviceNotes),
          categoryId,
          accountId,
          accountKind: kindOf(accountId),
          verificationStatus: "unverified",
          verificationSource: "manual_entry",
        } as SeedTx);
      } else if (roll < 0.82) {
        const accountId = accountPick(["cash", "cash", "upi", "bank"]);
        const categoryId = pick(EXPENSE_CATEGORIES.map((category) => category.id));
        queued.push({
          type: "expense",
          amountMinor: money(200, 26_000),
          date,
          description: pick(expenseNotes[categoryId] ?? ["Shop expense"]),
          categoryId,
          accountId,
          accountKind: kindOf(accountId),
          verificationStatus: "unverified",
        } as SeedTx);
      } else if (roll < 0.9) {
        const customer = pick(CUSTOMERS);
        const accountId = accountPick(["upi", "cash"]);
        queued.push({
          type: "money_in",
          amountMinor: money(1_500, 30_000),
          date,
          description: `Part payment — ${customer.name}`,
          partyId: customer.id,
          accountId,
          accountKind: kindOf(accountId),
          verificationStatus: "unverified",
          verificationSource: "manual_entry",
        } as SeedTx);
      } else if (roll < 0.95) {
        const supplier = pick(SUPPLIERS);
        const accountId = "acc-hdfc";
        queued.push({
          type: "money_out",
          amountMinor: money(2_000, 24_000),
          date,
          description: `Part payment — ${supplier.name}`,
          partyId: supplier.id,
          accountId,
          accountKind: "bank",
          verificationStatus: "unverified",
        } as SeedTx);
      } else {
        const toBank = rand() > 0.4;
        queued.push({
          type: "transfer",
          amountMinor: money(5_000, 45_000),
          date,
          description: toBank ? "Cash deposited to HDFC current" : "UPI settlement to current account",
          accountId: toBank ? "acc-cash" : "acc-upi",
          counterAccountId: "acc-hdfc",
          verificationStatus: "unverified",
          verificationSource: "manual_entry",
        } as SeedTx);
      }
    }
  }

  queued.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const created: { id: string; type: string; description: string }[] = [];
  for (const item of queued) {
    const input = buildTransaction(item);
    const result = await createTransaction(input, {
      businessId: BUSINESS_ID,
      actor: OWNER_ID,
      timeZone: TIMEZONE,
    });
    if (result.ok) {
      created.push({ id: result.id, type: input.type, description: input.description });
    }
  }

  // One reversal, so the books show what a corrected entry looks like.
  const candidate = created.find(
    (entry) => entry.type === "money_in" && entry.description.includes("Payment received"),
  );
  if (candidate) {
    await reverseTransaction(candidate.id, "Customer name was wrong on the original entry.", {
      businessId: BUSINESS_ID,
      actor: OWNER_ID,
      timeZone: TIMEZONE,
    });
  }
}
