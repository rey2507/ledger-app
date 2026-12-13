/**
 * The document registry.
 *
 * Three jobs, all about not doing something twice:
 *
 *   - the same bytes uploaded again is recognised by its fingerprint;
 *   - the same invoice re-photographed under a different name is recognised by
 *     its text, and by its printed invoice number when OCR changed a letter;
 *   - one draft can be confirmed once. A claim row is written before the
 *     transaction exists, which is what makes a double-tap — or a retried
 *     request — unable to post the same amount twice.
 *
 * Every lookup is scoped by the session's business id. A document id from
 * another tenant is indistinguishable from a missing one.
 */
import "server-only";

import { all, newId, nowIso, one, run } from "../db";

/** A claim older than this is treated as abandoned and may be retried. */
const CLAIM_MINUTES = 5;

/**
 * Why a document is considered a repeat.
 *
 * `file` is the strongest (identical bytes), `content` means the text matched
 * after normalisation, and `invoice` means the printed invoice number matched
 * even though the file and the reading differ.
 */
export type DuplicateBasis = "file" | "content" | "invoice";

export interface DuplicateDocument {
  createdAt: string;
  filename: string;
  basis: DuplicateBasis;
  /** The invoice number, when the match was on one. */
  reference: string | null;
  transactionIds: string[];
}

export interface RecordedDocument {
  id: string;
  duplicate: DuplicateDocument | null;
}

export interface DocumentSignature {
  /** SHA-256 of the normalised text, so whitespace alone is not a difference. */
  textHash?: string | null;
  /** Normalised invoice number, when the document printed one. */
  invoiceNo?: string | null;
  pages?: number;
  ocr?: boolean;
  language?: string | null;
}

export interface IntakeDocumentRow {
  id: string;
  filename: string;
  kind: string;
  chars: number;
  pages: number;
  ocr: boolean;
  language: string | null;
  createdAt: string;
}

/** Case and punctuation are not part of an invoice number. */
export function normaliseInvoiceNo(value: string | null | undefined): string | null {
  if (!value) return null;
  const clean = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return clean.length >= 3 ? clean : null;
}

async function usedTransactions(businessId: string, documentId: string): Promise<string[]> {
  const rows = await all<{ transaction_id: string | null }>(
    `SELECT transaction_id FROM intake_document_uses
     WHERE business_id = ? AND document_id = ? AND transaction_id IS NOT NULL`,
    [businessId, documentId],
  );
  return rows.map((row) => row.transaction_id).filter((value): value is string => Boolean(value));
}

interface SignatureRow {
  document_id: string;
  filename: string;
  created_at: string;
  invoice_no: string | null;
}

async function duplicateFrom(
  businessId: string,
  row: SignatureRow,
  basis: DuplicateBasis,
  reference: string | null,
): Promise<DuplicateDocument> {
  return {
    createdAt: row.created_at,
    filename: row.filename,
    basis,
    reference,
    transactionIds: await usedTransactions(businessId, row.document_id),
  };
}

async function findByContent(businessId: string, textHash: string): Promise<DuplicateDocument | null> {
  const row = await one<SignatureRow>(
    `SELECT s.document_id, d.filename, d.created_at, s.invoice_no
     FROM intake_document_signatures s
     JOIN intake_documents d ON d.id = s.document_id AND d.business_id = s.business_id
     WHERE s.business_id = ? AND s.text_hash = ?
     ORDER BY d.created_at ASC
     LIMIT 1`,
    [businessId, textHash],
  );
  return row ? duplicateFrom(businessId, row, "content", row.invoice_no) : null;
}

async function findByInvoice(
  businessId: string,
  invoiceNo: string,
): Promise<DuplicateDocument | null> {
  const row = await one<SignatureRow>(
    `SELECT s.document_id, d.filename, d.created_at, s.invoice_no
     FROM intake_document_signatures s
     JOIN intake_documents d ON d.id = s.document_id AND d.business_id = s.business_id
     WHERE s.business_id = ? AND s.invoice_no = ?
     ORDER BY d.created_at ASC
     LIMIT 1`,
    [businessId, invoiceNo],
  );
  return row ? duplicateFrom(businessId, row, "invoice", row.invoice_no) : null;
}

export async function saveIntakeSignature(input: {
  businessId: string;
  documentId: string;
  textHash?: string | null;
  invoiceNo?: string | null;
  pages?: number;
  ocr?: boolean;
  language?: string | null;
}): Promise<void> {
  const invoice = normaliseInvoiceNo(input.invoiceNo);
  await run(
    `INSERT INTO intake_document_signatures
       (document_id, business_id, text_hash, invoice_no, pages, ocr, language, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (document_id) DO UPDATE SET
       text_hash = excluded.text_hash,
       invoice_no = excluded.invoice_no,
       pages = excluded.pages,
       ocr = excluded.ocr,
       language = excluded.language`,
    [
      input.documentId,
      input.businessId,
      input.textHash ?? null,
      invoice,
      Math.max(1, input.pages ?? 1),
      input.ocr ? 1 : 0,
      input.language ?? null,
      nowIso(),
    ],
  );
}

/**
 * Records a chosen file as evidence.
 *
 * The duplicate answer is advisory, never a block: the person may legitimately
 * photograph the same bill twice, and the registry only has to say so. What
 * actually stops a double posting is the claim on a specific draft.
 */
export async function recordIntakeDocument(
  input: {
    businessId: string;
    actor: string;
    contentHash: string;
    filename: string;
    kind: string;
    chars: number;
  } & DocumentSignature,
): Promise<RecordedDocument> {
  const existing = await one<{ id: string; created_at: string; filename: string }>(
    `SELECT id, created_at, filename FROM intake_documents
     WHERE business_id = ? AND content_hash = ?`,
    [input.businessId, input.contentHash],
  );

  if (existing) {
    return {
      id: existing.id,
      duplicate: await duplicateFrom(
        input.businessId,
        {
          document_id: existing.id,
          filename: existing.filename,
          created_at: existing.created_at,
          invoice_no: normaliseInvoiceNo(input.invoiceNo),
        },
        "file",
        normaliseInvoiceNo(input.invoiceNo),
      ),
    };
  }

  // A re-scan or a renamed copy will not share bytes, but it will share text.
  // The printed invoice number covers the case where OCR changed a character.
  const byContent = input.textHash ? await findByContent(input.businessId, input.textHash) : null;
  const byInvoice =
    !byContent && normaliseInvoiceNo(input.invoiceNo)
      ? await findByInvoice(input.businessId, normaliseInvoiceNo(input.invoiceNo) as string)
      : null;
  const duplicate = byContent ?? byInvoice;

  const id = newId();
  try {
    await run(
      `INSERT INTO intake_documents
         (id, business_id, content_hash, filename, kind, chars, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.businessId,
        input.contentHash,
        input.filename.slice(0, 160),
        input.kind,
        input.chars,
        nowIso(),
        input.actor,
      ],
    );
  } catch {
    // Two uploads of the same file can race. The unique key decides; the loser
    // reads the winner rather than creating a second row.
    const raced = await one<{ id: string; created_at: string; filename: string }>(
      `SELECT id, created_at, filename FROM intake_documents
       WHERE business_id = ? AND content_hash = ?`,
      [input.businessId, input.contentHash],
    );
    if (!raced) throw new Error("could not record the document");
    return {
      id: raced.id,
      duplicate: await duplicateFrom(
        input.businessId,
        {
          document_id: raced.id,
          filename: raced.filename,
          created_at: raced.created_at,
          invoice_no: normaliseInvoiceNo(input.invoiceNo),
        },
        "file",
        normaliseInvoiceNo(input.invoiceNo),
      ),
    };
  }

  await saveIntakeSignature({
    businessId: input.businessId,
    documentId: id,
    textHash: input.textHash,
    invoiceNo: input.invoiceNo,
    pages: input.pages,
    ocr: input.ocr,
    language: input.language,
  });

  return { id, duplicate };
}

/** Reads a registered document back, scoped to one business. */
export async function getIntakeDocument(
  businessId: string,
  documentId: string,
): Promise<IntakeDocumentRow | null> {
  const row = await one<{
    id: string;
    filename: string;
    kind: string;
    chars: number;
    created_at: string;
    pages: number | null;
    ocr: number | null;
    language: string | null;
  }>(
    `SELECT d.id, d.filename, d.kind, d.chars, d.created_at,
            s.pages, s.ocr, s.language
     FROM intake_documents d
     LEFT JOIN intake_document_signatures s ON s.document_id = d.id
     WHERE d.id = ? AND d.business_id = ?`,
    [documentId, businessId],
  );
  if (!row) return null;
  return {
    id: row.id,
    filename: row.filename,
    kind: row.kind,
    chars: Number(row.chars ?? 0),
    pages: Number(row.pages ?? 1),
    ocr: Number(row.ocr ?? 0) === 1,
    language: row.language ?? null,
    createdAt: row.created_at,
  };
}

/**
 * Checks a reading against earlier documents without recording anything.
 * Used after on-device OCR turns a scan into text.
 */
export async function findIntakeDuplicate(
  businessId: string,
  input: { documentId: string; textHash?: string | null; invoiceNo?: string | null },
): Promise<DuplicateDocument | null> {
  const byContent = input.textHash ? await findByContentExcluding(businessId, input.textHash, input.documentId) : null;
  if (byContent) return byContent;
  const invoice = normaliseInvoiceNo(input.invoiceNo);
  return invoice ? findByInvoiceExcluding(businessId, invoice, input.documentId) : null;
}

async function findByContentExcluding(
  businessId: string,
  textHash: string,
  documentId: string,
): Promise<DuplicateDocument | null> {
  const row = await one<SignatureRow>(
    `SELECT s.document_id, d.filename, d.created_at, s.invoice_no
     FROM intake_document_signatures s
     JOIN intake_documents d ON d.id = s.document_id AND d.business_id = s.business_id
     WHERE s.business_id = ? AND s.text_hash = ? AND s.document_id <> ?
     ORDER BY d.created_at ASC LIMIT 1`,
    [businessId, textHash, documentId],
  );
  return row ? duplicateFrom(businessId, row, "content", row.invoice_no) : null;
}

async function findByInvoiceExcluding(
  businessId: string,
  invoiceNo: string,
  documentId: string,
): Promise<DuplicateDocument | null> {
  const row = await one<SignatureRow>(
    `SELECT s.document_id, d.filename, d.created_at, s.invoice_no
     FROM intake_document_signatures s
     JOIN intake_documents d ON d.id = s.document_id AND d.business_id = s.business_id
     WHERE s.business_id = ? AND s.invoice_no = ? AND s.document_id <> ?
     ORDER BY d.created_at ASC LIMIT 1`,
    [businessId, invoiceNo, documentId],
  );
  return row ? duplicateFrom(businessId, row, "invoice", row.invoice_no) : null;
}

export type IntakeClaim =
  | { status: "claimed" }
  | { status: "already"; transactionId: string }
  | { status: "in_progress" }
  | { status: "not_found" };

/**
 * Reserves this draft for confirmation.
 *
 * Call before creating the transaction, settle it afterwards, and release it if
 * creation fails. An existing claim with a transaction is definitive evidence
 * the draft was already posted.
 */
export async function claimIntakeUse(input: {
  businessId: string;
  documentId: string;
  candidateKey: string;
  source: string;
}): Promise<IntakeClaim> {
  const document = await one<{ id: string }>(
    `SELECT id FROM intake_documents WHERE id = ? AND business_id = ?`,
    [input.documentId, input.businessId],
  );
  if (!document) return { status: "not_found" };

  const existing = await one<{ id: string; transaction_id: string | null; created_at: string }>(
    `SELECT id, transaction_id, created_at FROM intake_document_uses
     WHERE document_id = ? AND candidate_key = ? AND business_id = ?`,
    [input.documentId, input.candidateKey, input.businessId],
  );

  if (existing) {
    if (existing.transaction_id) {
      return { status: "already", transactionId: existing.transaction_id };
    }
    const age = Date.now() - Date.parse(existing.created_at);
    if (Number.isFinite(age) && age < CLAIM_MINUTES * 60_000) return { status: "in_progress" };
    await run(`UPDATE intake_document_uses SET created_at = ? WHERE id = ?`, [nowIso(), existing.id]);
    return { status: "claimed" };
  }

  try {
    await run(
      `INSERT INTO intake_document_uses
         (id, business_id, document_id, candidate_key, source, transaction_id, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      [newId(), input.businessId, input.documentId, input.candidateKey, input.source, nowIso()],
    );
    return { status: "claimed" };
  } catch {
    const raced = await one<{ transaction_id: string | null; created_at: string }>(
      `SELECT transaction_id, created_at FROM intake_document_uses
       WHERE document_id = ? AND candidate_key = ? AND business_id = ?`,
      [input.documentId, input.candidateKey, input.businessId],
    );
    if (!raced) return { status: "in_progress" };
    if (raced.transaction_id) return { status: "already", transactionId: raced.transaction_id };
    return { status: "in_progress" };
  }
}

export async function settleIntakeUse(input: {
  businessId: string;
  documentId: string;
  candidateKey: string;
  transactionId: string;
}): Promise<void> {
  await run(
    `UPDATE intake_document_uses SET transaction_id = ?
     WHERE document_id = ? AND candidate_key = ? AND business_id = ?`,
    [input.transactionId, input.documentId, input.candidateKey, input.businessId],
  );
}

/** Removes an unsettled claim so a failed attempt can be retried immediately. */
export async function releaseIntakeUse(input: {
  businessId: string;
  documentId: string;
  candidateKey: string;
}): Promise<void> {
  await run(
    `DELETE FROM intake_document_uses
     WHERE document_id = ? AND candidate_key = ? AND business_id = ? AND transaction_id IS NULL`,
    [input.documentId, input.candidateKey, input.businessId],
  );
}
