"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { authorize } from "@/lib/auth/context";
import {
  isEditableTxType,
  METHOD_FOR_ACCOUNT_KIND,
  TX_META,
  type VerificationSource,
} from "@/lib/domain";
import { soundFor } from "@/lib/sound";
import { getReviewItem, setItemReviewStatus } from "@/lib/acquisition/store";
import { duplicateNeedsConfirm } from "@/lib/discovery/types";
import { createTransaction, logAudit, type TxFormInput } from "@/lib/ledger";
import { reconcileStatementLine } from "@/lib/upi/service";
import { readDocumentFile, MAX_DOCUMENT_BYTES } from "@/lib/intake/document";
import {
  claimIntakeUse,
  findIntakeDuplicate,
  getIntakeDocument,
  recordIntakeDocument,
  releaseIntakeUse,
  saveIntakeSignature,
  settleIntakeUse,
  type DuplicateDocument,
} from "@/lib/intake/documents";
import { prepareIntake } from "@/lib/intake/prepare";
import { isIntakeSource, type IntakeSource } from "@/lib/intake/source";
import { createPartyRecord } from "@/lib/parties/service";
import { accountOptions } from "@/lib/queries/form-options";
import { businessDate, toBusinessTime } from "@/lib/timezone";
import { sha256Hex } from "@/lib/files/hash";

export interface IntakeActionState {
  status: "idle" | "error";
  message?: string;
  /** Set when a document draft was already posted: the entry to open. */
  transactionId?: string;
}

export interface IntakeDocumentMeta {
  id: string;
  name: string;
  kind: string;
  source: IntakeSource;
  pages: number;
  chars: number;
  truncated: boolean;
  warnings: string[];
  duplicate: DuplicateDocument | null;
  /** True when the text came from on-device OCR rather than a text layer. */
  ocr: boolean;
  /** Likely language of the reading, from its script. */
  language: string | null;
  /**
   * Page pictures from a scanned PDF, handed to the device to read. They are
   * returned in this one response and never written to storage.
   */
  ocrPages?: string[];
  /** Page pictures this build cannot decode (for example CCITT fax). */
  skippedPages?: number;
  /** Mean engine confidence for an OCR reading, 0–100. */
  ocrConfidence?: number | null;
}

export interface IntakeReadState {
  status: "idle" | "error";
  text: string;
  drafts: Awaited<ReturnType<typeof prepareIntake>>;
  document: IntakeDocumentMeta | null;
  source: IntakeSource;
  message?: string;
}

const DENIED: IntakeActionState = { status: "error", message: "generic" };

/** Typed text and extracted document text are both bounded before parsing. */
const MAX_INPUT_CHARS = 20_000;

/**
 * A stable fingerprint of a reading.
 *
 * Case, punctuation, line breaks and page markers are not part of what an
 * invoice says, so a re-scan that differs only in those is still recognised as
 * the same document. Characters themselves are kept: a changed digit must
 * change the hash.
 */
function fingerprintText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[page \d+\]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function failure(
  source: IntakeSource,
  message: string,
  text = "",
  document: IntakeDocumentMeta | null = null,
): IntakeReadState {
  return { status: "error", text, drafts: [], document, source, message };
}

/**
 * Reads one source into prepared drafts. Writes nothing financial: a draft is a
 * proposal shown on screen, and it is discarded by closing the page.
 *
 * A file the person chose is fingerprinted and registered. That registration is
 * evidence bookkeeping, not a posting, and it is what lets the same upload be
 * recognised later and a double confirmation be refused.
 */
export async function readIntakeAction(
  _previous: IntakeReadState,
  formData: FormData,
): Promise<IntakeReadState> {
  const context = await authorize("transaction:write");
  const sourceRaw = String(formData.get("source") ?? "text");
  const source: IntakeSource = isIntakeSource(sourceRaw) ? sourceRaw : "text";
  const typed = String(formData.get("text") ?? "").slice(0, MAX_INPUT_CHARS);
  if (!context) return failure(source, "generic", typed);

  const timeZone = context.business.timezone;
  const today = businessDate(new Date(), timeZone);
  const file = formData.get("file");
  const ocrText = String(formData.get("ocrText") ?? "").slice(0, MAX_INPUT_CHARS);
  const ocrConfidenceRaw = Number(formData.get("ocrConfidence") ?? "");
  const ocrConfidence = Number.isFinite(ocrConfidenceRaw) && ocrConfidenceRaw > 0 ? ocrConfidenceRaw : null;
  const existingDocumentId = String(formData.get("documentId") ?? "").trim();
  const ocrFollowUp = String(formData.get("ocrFromPdf") ?? "") === "1";
  // A draft opened from the review queue keeps the item it came from, so its
  // own fields are still available on every re-read of the text.
  const itemId = String(formData.get("itemId") ?? "").trim().slice(0, 64);

  let text = typed;
  let document: IntakeDocumentMeta | null = null;
  let contentHash: string | null = null;
  let filename = "";
  let kind = "text";
  let pages = 1;
  let warnings: string[] = [];
  let truncated = false;
  let chars = 0;
  let ocr = false;

  try {
    if (file instanceof File && file.size > 0) {
      if (file.size > MAX_DOCUMENT_BYTES) return failure(source, "too_large", typed);
      const bytes = new Uint8Array(await file.arrayBuffer());
      filename = (file.name || "document").slice(0, 160);

      if (source === "image") {
        // The picture was read on the device. Only the transcript reaches the
        // server; the bytes are used for the fingerprint and then dropped.
        if (ocrText.trim().length < 2) return failure(source, "image_needs_reading", typed);
        text = ocrText;
        kind = "image";
        chars = text.length;
        ocr = true;
      } else {
        const read = await readDocumentFile(bytes, filename);
        if (!read.ok) {
          if (read.reason === "scanned_pdf" && read.scan) {
            // A scan has no text layer. The page pictures are returned to this
            // one response so the device can read them; nothing is stored.
            contentHash = await sha256Hex(bytes);
            const recorded = await recordIntakeDocument({
              businessId: context.business.id,
              actor: context.user.id,
              contentHash,
              filename,
              kind: "pdf",
              chars: 0,
              pages: read.scan.pages,
              ocr: false,
            });
            return {
              status: "idle",
              text: "",
              drafts: [],
              source,
              message: "scannedPdf",
              document: {
                id: recorded.id,
                name: filename,
                kind: "pdf",
                source,
                pages: read.scan.pages,
                chars: 0,
                truncated: false,
                warnings: [],
                duplicate: recorded.duplicate,
                ocr: false,
                language: null,
                ocrPages: read.scan.images.map((image) => image.dataUrl),
                skippedPages: read.scan.skipped,
              },
            };
          }
          return failure(source, read.reason, typed);
        }
        text = read.text;
        kind = read.kind;
        pages = read.pages;
        warnings = read.warnings;
        truncated = read.truncated;
        chars = read.chars;
      }

      contentHash = await sha256Hex(bytes);
    } else if (ocrFollowUp && existingDocumentId) {
      // Second pass: the device read the pages of a PDF that had no text layer.
      // Only the reading comes back, keyed to the document already registered.
      const row = await getIntakeDocument(context.business.id, existingDocumentId);
      if (!row) return failure(source, "staleDocument", typed);
      if (ocrText.trim().length < 2) return failure(source, "image_needs_reading", typed);
      text = ocrText;
      kind = row.kind;
      pages = row.pages;
      chars = text.length;
      ocr = true;
      filename = row.filename;
      document = {
        id: row.id,
        name: row.filename,
        kind: row.kind,
        source,
        pages: row.pages,
        chars,
        truncated: false,
        warnings: [],
        duplicate: null,
        ocr: true,
        language: row.language,
        ocrConfidence,
      };
    }

    if (!text.trim()) return { status: "idle", text: "", drafts: [], document, source };

    const drafts = await prepareIntake(context.business.id, {
      text,
      today,
      timeZone,
      businessName: context.business.name,
      source,
      itemId: itemId || undefined,
    });
    const candidate = drafts[0]?.candidate;
    const textHash = await sha256Hex(fingerprintText(text));
    const invoiceNo = candidate?.invoice?.invoiceNo ?? null;
    const language = candidate?.language ?? null;

    if (contentHash && filename) {
      const recorded = await recordIntakeDocument({
        businessId: context.business.id,
        actor: context.user.id,
        contentHash,
        filename,
        kind,
        chars,
        textHash,
        invoiceNo,
        pages,
        ocr,
        language,
      });
      document = {
        id: recorded.id,
        name: filename,
        kind,
        source,
        pages,
        chars,
        truncated,
        warnings,
        duplicate: recorded.duplicate,
        ocr,
        language,
        ocrConfidence,
      };
    } else if (document) {
      // The registry row was created before OCR; complete its signature now.
      await saveIntakeSignature({
        businessId: context.business.id,
        documentId: document.id,
        textHash,
        invoiceNo,
        pages,
        ocr: true,
        language,
      });
      document = {
        ...document,
        chars,
        truncated: chars > 20_000,
        duplicate: await findIntakeDuplicate(context.business.id, {
          documentId: document.id,
          textHash,
          invoiceNo,
        }),
        ocr: true,
        language,
      };
    }

    return { status: "idle", text, drafts, document, source };
  } catch (error) {
    console.error("readIntakeAction failed", error);
    return failure(source, "generic", text, document);
  }
}

/**
 * Confirms one prepared draft.
 *
 * The source text — not the fields in the browser — is the source of truth: the
 * whole pipeline runs again here, and only explicit corrections (a chosen
 * person, an account, an amount typed in) are taken from the form. A draft that
 * is still missing something is refused rather than committed with a guess, and
 * every entry arrives unverified with the original wording kept as evidence.
 */
export async function confirmIntakeAction(
  _previous: IntakeActionState,
  formData: FormData,
): Promise<IntakeActionState> {
  const context = await authorize("transaction:write");
  if (!context) return DENIED;

  const businessId = context.business.id;
  const timeZone = context.business.timezone;
  const actor = context.user.id;
  const today = businessDate(new Date(), timeZone);

  const get = (key: string) => String(formData.get(key) ?? "").trim();
  const text = String(formData.get("text") ?? "").slice(0, MAX_INPUT_CHARS);
  const index = Number(formData.get("index") ?? "0");
  const sourceRaw = String(formData.get("source") ?? "text");
  const source: IntakeSource = isIntakeSource(sourceRaw) ? sourceRaw : "text";
  const documentId = get("documentId");
  const documentName = get("documentName").slice(0, 160);
  const itemId = get("itemId").slice(0, 64);

  const drafts = await prepareIntake(businessId, {
    text,
    today,
    timeZone,
    businessName: context.business.name,
    source,
    itemId: itemId || undefined,
  });
  const draft = Number.isInteger(index) ? drafts[index] : undefined;
  if (!draft) return { status: "error", message: "intakeStale" };
  if (draft.plan.status === "skipped") return { status: "error", message: "intakeSkipped" };

  const plan = draft.plan;

  // A possible duplicate is shown, never enforced. An exact reference match is
  // a decision the person must make in so many words, and this is where that
  // decision is checked — not in the browser that may have been bypassed.
  if (duplicateNeedsConfirm(plan.duplicate) && get("confirmDuplicate") !== "1") {
    return {
      status: "error",
      message: "duplicateNeedsConfirm",
      transactionId: plan.duplicate?.transactionId,
    };
  }

  // An item is added once. Re-opening the same link after it was posted must
  // not create a second entry from the same evidence.
  if (itemId) {
    const item = await getReviewItem(businessId, itemId);
    if (item?.review_status === "imported") {
      return { status: "error", message: "itemAlreadyImported" };
    }
  }

  // A bank line is linked only when the request names the exact line this run
  // found. A hidden field can never point the link at another line.
  const acceptedBankLine =
    plan.bankLine && plan.bankLine.status !== "none" && plan.bankLine.status !== "ambiguous" &&
    plan.bankLine.lineId === get("bankLineId")
      ? plan.bankLine
      : null;

  const typeRaw = get("type") || plan.type || "";
  if (!isEditableTxType(typeRaw) || typeRaw === "transfer") {
    return { status: "error", message: "typeRequired" };
  }
  const type = typeRaw;
  const meta = TX_META[type];

  const amount = get("amount") || (plan.amountMinor !== null ? (plan.amountMinor / 100).toFixed(2) : "");
  if (!amount) return { status: "error", message: "amountRequired" };

  const accounts = await accountOptions(businessId);
  const accountId = get("accountId") || plan.accountId || "";
  if (meta.needsAccount && !accountId) return { status: "error", message: "accountRequired" };
  const account = accounts.find((entry) => entry.id === accountId) ?? null;

  const categoryId = get("categoryId") || plan.categoryId || "";
  if (meta.needsCategory && !categoryId) return { status: "error", message: "categoryRequired" };

  let partyId = get("partyId") || plan.partyId || "";
  const wantsNewParty = meta.needsParty && !partyId && get("createParty") === "1";
  const newPartyName = (get("newPartyName") || plan.partyName || "").slice(0, 120);
  if (meta.needsParty && !partyId && (!wantsNewParty || !newPartyName)) {
    return { status: "error", message: "partyRequired" };
  }

  // One draft from one document may be posted once. The claim is taken before
  // any write, so a double-tap cannot reach createTransaction twice.
  let candidateKey = "";
  if (documentId) {
    candidateKey = await sha256Hex(`${index}|${draft.candidate.evidence}`);
    const claim = await claimIntakeUse({ businessId, documentId, candidateKey, source });
    if (claim.status === "already") {
      return { status: "error", message: "alreadyAdded", transactionId: claim.transactionId };
    }
    if (claim.status === "in_progress") return { status: "error", message: "inProgress" };
    if (claim.status === "not_found") return { status: "error", message: "staleDocument" };
  }

  const release = async () => {
    if (documentId) await releaseIntakeUse({ businessId, documentId, candidateKey });
  };

  // A photo or a PDF is a document, not a hand-written claim; a pasted chat is
  // the message itself. The label only describes where it came from — the entry
  // is unverified either way.
  const evidenceSource: VerificationSource =
    source === "document" || source === "image"
      ? "other"
      : source === "whatsapp"
        ? "whatsapp_message"
        : "manual_entry";

  let transactionId: string | null = null;

  try {
    if (meta.needsParty && !partyId) {
      const created = await createPartyRecord({
        businessId,
        actor,
        kind: meta.needsParty,
        name: newPartyName,
        notes: `From ${source}`,
      });
      partyId = created.id;
    }

    const date = get("date") || plan.date || today;
    // A due date is a different fact from the entry date. If reading ever made
    // them equal, the due date is dropped rather than duplicated into it.
    const dueDate = plan.dueDate && plan.dueDate !== date ? plan.dueDate : "";
    const time = get("time") || toBusinessTime(new Date().toISOString(), timeZone) || "12:00";
    const from = documentName ? `${source} file ${documentName}` : source;

    const input: TxFormInput = {
      type,
      amount,
      date,
      time,
      description: (get("description") || plan.description || "").slice(0, 200),
      notes: `From ${from}: ${draft.candidate.evidence}`.slice(0, 500),
      partyId,
      categoryId,
      accountId,
      counterAccountId: "",
      method:
        meta.defaultMethod === "credit"
          ? "credit"
          : account
            ? METHOD_FOR_ACCOUNT_KIND[account.kind]
            : "",
      referenceNo: plan.reference ?? "",
      dueDate,
      // A document or a message is evidence of a claim, not proof of settlement.
      verificationStatus: "unverified",
      verificationSource: evidenceSource,
      evidenceRef: draft.candidate.reference ?? "",
    };

    const result = await createTransaction(input, { businessId, actor, timeZone });
    if (!result.ok) {
      await release();
      return { status: "error", message: result.errors[0]?.code ?? "generic" };
    }

    transactionId = result.id;

    if (documentId) {
      await settleIntakeUse({ businessId, documentId, candidateKey, transactionId: result.id });
    }

    // The review item is done once its entry exists. The queue drops it here,
    // instead of keeping a line that has already become a transaction.
    if (itemId) {
      await setItemReviewStatus({ businessId, itemId, status: "imported" });
      revalidatePath("/sources");
    }

    if (acceptedBankLine) {
      // The line becomes evidence through the one function that owns that
      // transition. A failure does not undo the entry; it is recorded.
      try {
        const linked = await reconcileStatementLine({
          businessId,
          actor,
          lineId: acceptedBankLine.lineId,
          transactionId: result.id,
          timeZone,
        });
        if (!linked.ok) {
          await logAudit(
            businessId,
            "transaction",
            result.id,
            "bank_line_not_linked",
            actor,
            "The matched bank line could not be linked",
            { lineId: acceptedBankLine.lineId, reason: linked.reason },
          );
        }
      } catch (error) {
        console.error("bank line link failed", error);
      }
    }

    await logAudit(
      businessId,
      "transaction",
      result.id,
      "created_from_intake",
      actor,
      `Created from ${from}`,
      {
        confidence: draft.candidate.confidence,
        reasons: draft.candidate.reasons,
        // Every field keeps what it rested on, so a later dispute can see that
        // the amount came from a printed total and the person came from a guess.
        fields: Object.fromEntries(
          Object.entries(draft.candidate.fields)
            .filter(([, reading]) => reading !== null)
            .map(([field, reading]) => [
              field,
              { confidence: reading?.confidence ?? 0, evidence: reading?.evidence ?? null },
            ]),
        ),
        language: draft.candidate.language,
        page: draft.candidate.page,
        pageCount: draft.candidate.pageCount,
        bill: draft.bill?.ref ?? null,
        source,
        documentId: documentId || null,
        documentName: documentName || null,
        paymentLink: draft.candidate.paymentLink,
        // What the screen said, and what the person decided about it.
        itemId: itemId || null,
        itemSource: draft.item?.sourceType ?? null,
        duplicate: plan.duplicate
          ? {
              level: plan.duplicate.level,
              basis: plan.duplicate.basis,
              entry: plan.duplicate.transactionRef,
            }
          : null,
        duplicateConfirmed: get("confirmDuplicate") === "1",
        reference: plan.referenceCheck
          ? { value: plan.referenceCheck.reference, status: plan.referenceCheck.status }
          : null,
        bankLine: acceptedBankLine
          ? { id: acceptedBankLine.lineId, match: acceptedBankLine.status }
          : null,
        origins: plan.origins,
      },
    );

  } catch (error) {
    await release();
    console.error("confirmIntakeAction failed", error);
    return { status: "error", message: "generic" };
  }

  if (!transactionId) return { status: "error", message: "generic" };

  // Outside the try: redirect() works by throwing, and the catch above would
  // swallow it into "generic" after the entry had already been posted.
  revalidatePath("/", "layout");
  const sound = soundFor(type);
  redirect(sound ? `/transactions/${transactionId}?saved=${sound}` : `/transactions/${transactionId}`);
}
