import { getWorkspace } from "@/lib/auth/context";
import { can } from "@/lib/auth/permissions";
import { all } from "@/lib/db";
import { businessDate } from "@/lib/timezone";

/**
 * Authenticated CSV export.
 *
 * The business is taken from the session, never from the query string, so one
 * workspace can never download another's books. The file carries a
 * `no-store` header and a download disposition so a shared browser or an
 * intermediary cannot serve it to someone else.
 *
 * Headers stay in English: a CSV is opened in a spreadsheet by a person who may
 * switch the app's language later, and stable column names keep re-imports and
 * formulas working.
 */
export const dynamic = "force-dynamic";

type Cell = string | number | null;
type Row = Record<string, string | number | null>;

const CSV_INJECTION = /^[=+\-@\t\r]/;

function cell(value: Cell, text: boolean): string {
  if (value === null || value === undefined) return "";
  let out = String(value);
  // A spreadsheet treats these as formulas. Prefixing with an apostrophe keeps
  // a supplier name such as "=SUM(...)" as text instead of executing it.
  if (text && CSV_INJECTION.test(out)) out = `'${out}`;
  return `"${out.replace(/"/g, '""')}"`;
}

function toCsv(headers: string[], rows: Cell[][]): string {
  const lines = [headers.map((header) => cell(header, true)).join(",")];
  for (const row of rows) {
    lines.push(row.map((value) => cell(value, typeof value !== "number")).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

function rupees(minor: number | null): string | null {
  if (minor === null || minor === undefined) return null;
  return (minor / 100).toFixed(2);
}

function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "workspace"
  );
}

function unauthorised(message: string): Response {
  return new Response(message, {
    status: 401,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function GET(request: Request): Promise<Response> {
  const context = await getWorkspace();
  if (!context) return unauthorised("Sign in to export records.");
  if (!can(context.role, "financial:read")) return unauthorised("This role cannot read the ledger.");

  const dataset =
    new URL(request.url).searchParams.get("dataset") === "lines" ? "lines" : "transactions";
  const businessId = context.business.id;
  const today = businessDate(new Date(), context.business.timezone);

  let csv: string;

  if (dataset === "lines") {
    const rows = await all<Row>(
      `SELECT t.ref AS entry_ref, t.business_date, t.type, t.description,
              la.name AS ledger_account, jl.debit_minor, jl.credit_minor, jl.memo
       FROM journal_lines jl
       JOIN transactions t ON t.id = jl.transaction_id
       JOIN ledger_accounts la ON la.id = jl.ledger_account_id
       WHERE jl.business_id = ?
       ORDER BY t.business_date DESC, t.created_at DESC, jl.id`,
      [businessId],
    );
    csv = toCsv(
      [
        "Entry reference",
        "Business date",
        "Type",
        "Description",
        "Ledger account",
        "Debit (INR)",
        "Credit (INR)",
        "Memo",
      ],
      rows.map((row) => [
        row.entry_ref,
        row.business_date,
        row.type,
        row.description,
        row.ledger_account,
        rupees(row.debit_minor as number),
        rupees(row.credit_minor as number),
        row.memo,
      ]),
    );
  } else {
    const rows = await all<Row>(
      `SELECT t.ref AS entry_ref, t.business_date, t.occurred_at, t.type, t.description,
              t.notes, p.name AS party, c.name AS category, fa.name AS account,
              t.method, t.reference_no, t.amount_minor, t.currency, t.status,
              t.verification_status, t.verification_source, t.verification_authority,
              t.due_date, t.reverses_id, t.created_at
       FROM transactions t
       LEFT JOIN parties p ON p.id = t.party_id AND p.business_id = t.business_id
       LEFT JOIN categories c ON c.id = t.category_id AND c.business_id = t.business_id
       LEFT JOIN financial_accounts fa ON fa.id = t.account_id AND fa.business_id = t.business_id
       WHERE t.business_id = ?
       ORDER BY t.business_date DESC, t.created_at DESC`,
      [businessId],
    );
    csv = toCsv(
      [
        "Entry reference",
        "Business date",
        "Recorded at",
        "Type",
        "Description",
        "Notes",
        "Customer or supplier",
        "Category",
        "Account",
        "Method",
        "Reference",
        "Amount (INR)",
        "Currency",
        "Status",
        "Verification",
        "Evidence type",
        "Evidence strength",
        "Due date",
        "Reversal of",
        "Created at",
      ],
      rows.map((row) => [
        row.entry_ref,
        row.business_date,
        row.occurred_at,
        row.type,
        row.description,
        row.notes,
        row.party,
        row.category,
        row.account,
        row.method,
        row.reference_no,
        rupees(row.amount_minor as number),
        row.currency,
        row.status,
        row.verification_status,
        row.verification_source,
        row.verification_authority,
        row.due_date,
        row.reverses_id,
        row.created_at,
      ]),
    );
  }

  const filename = `ledger-app-${dataset}-${slug(context.business.name)}-${today}.csv`;
  return new Response(csv, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store, max-age=0",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
