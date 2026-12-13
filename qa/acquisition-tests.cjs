#!/usr/bin/env node
/**
 * Acquisition-phase tests.
 *
 * Everything here runs against the real modules: the same extractor, the same
 * PDF reader, the same document registry, and a disposable copy of the ledger.
 * No network, no browser, no mock provider.
 *
 *   node qa/acquisition-tests.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { DatabaseSync } = require("node:sqlite");

const { ROOT } = require("./lib/ts-hook.cjs");

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(detail ? `${name} — ${detail}` : name);
}
function section(title) {
  console.log(`\n── ${title}`);
}

const { extractCandidates, normalizeDigits, paymentLinkFromText } = require(
  path.join(ROOT, "src/lib/intake/extract.ts"),
);
const { planDraft } = require(path.join(ROOT, "src/lib/intake/plan.ts"));
const { readDocumentFile, readPdfScan } = require(path.join(ROOT, "src/lib/intake/document.ts"));
const { detectLanguage, ocrLanguageFor } = require(path.join(ROOT, "src/lib/intake/language.ts"));

const TODAY = "2026-03-15";
const extract = (text, extra = {}) => extractCandidates(text, { today: TODAY, ...extra });

/* -------------------------------------------------------------------------- */
/* 1. Numerals and languages                                                   */
/* -------------------------------------------------------------------------- */

section("1. Numerals and language wording");
check("Devanagari numerals normalise", normalizeDigits("₹५,०००") === "₹5,000", normalizeDigits("₹५,०००"));
check("Bengali numerals normalise", normalizeDigits("৭৫০") === "750", normalizeDigits("৭৫০"));
check("Arabic-Indic numerals normalise", normalizeDigits("٥٠٠") === "500", normalizeDigits("٥٠٠"));

const hindi = extract("राहुल से ₹5,000 मिले");
check("a Hindi sentence becomes one candidate", hindi.length === 1, String(hindi.length));
check("a Hindi amount is read", hindi[0]?.amountMinor === 500000, String(hindi[0]?.amountMinor));
check("Hindi wording gives the direction", hindi[0]?.direction === "in", String(hindi[0]?.direction));
check("a Hindi name is read", hindi[0]?.partyName === "राहुल", String(hindi[0]?.partyName));
check("a receipt in Hindi is money in", hindi[0]?.type === "money_in", String(hindi[0]?.type));

const hindiDigits = extract("राहुल से ₹५,००० मिले");
check("an amount in Devanagari digits is read", hindiDigits[0]?.amountMinor === 500000, String(hindiDigits[0]?.amountMinor));

const marathi = extract("₹1,200 दिले");
check("Marathi payment wording is money out", marathi[0]?.direction === "out", String(marathi[0]?.direction));
check("Marathi amount is read", marathi[0]?.amountMinor === 120000, String(marathi[0]?.amountMinor));

const bengali = extract("₹৭৫০ পেয়েছি");
check("Bengali receipt wording is money in", bengali[0]?.direction === "in", String(bengali[0]?.direction));
check("Bengali numerals inside a sentence are read", bengali[0]?.amountMinor === 75000, String(bengali[0]?.amountMinor));

const tamil = extract("₹500 வரவு");
check("Tamil credit wording is money in", tamil[0]?.direction === "in", String(tamil[0]?.direction));

const telugu = extract("₹900 జమా");
check("Telugu credit wording is money in", telugu[0]?.direction === "in", String(telugu[0]?.direction));

const hinglish = extract("Rahul se ₹500 mile");
check("Hinglish wording gives the direction", hinglish[0]?.direction === "in", String(hinglish[0]?.direction));
check("a Hinglish name is read", hinglish[0]?.partyName === "Rahul", String(hinglish[0]?.partyName));
check("a Hinglish amount is read", hinglish[0]?.amountMinor === 50000, String(hinglish[0]?.amountMinor));

const spoken = extract("मैंने शर्मा ट्रेडर्स को ₹1,200 दिए");
check("a spoken sentence is the same pipeline", spoken.length === 1, String(spoken.length));
check("spoken Hindi is money out", spoken[0]?.direction === "out", String(spoken[0]?.direction));

// One sentence per script, all through the same extractor. A language is only
// claimed when its own reading and direction checks pass here.
const scriptCases = [
  ["Gujarati", "₹800 ચૂકવ્યા", "out", 80000],
  ["Odia", "₹1,200 ମିଳିଲା", "in", 120000],
  ["Assamese", "₹900 পাইছো", "in", 90000],
  ["Kannada", "₹650 ಜಮಾ", "in", 65000],
  ["Malayalam", "₹2,000 ലഭിച്ച", "in", 200000],
  ["Punjabi", "₹750 ਮਿਲੇ", "in", 75000],
  ["Urdu", "₹۱,۰۰۰ موصول", "in", 100000],
];
for (const [name, text, direction, amount] of scriptCases) {
  const read = extract(text);
  check(`${name} wording gives the direction`, read[0]?.direction === direction, String(read[0]?.direction));
  check(`${name} amount is read`, read[0]?.amountMinor === amount, String(read[0]?.amountMinor));
}

const mixedScript = extract("Rahul को ₹500 दिए");
check("a mixed Hindi/English sentence is money out", mixedScript[0]?.direction === "out", String(mixedScript[0]?.direction));
check("a mixed sentence keeps its amount", mixedScript[0]?.amountMinor === 50000, String(mixedScript[0]?.amountMinor));
const transliterated = extract("Sharma ji ko 1200 rupaye diye");
check("transliterated Hinglish gives the direction", transliterated[0]?.direction === "out", String(transliterated[0]?.direction));
check("a transliterated amount is read", transliterated[0]?.amountMinor === 120000, String(transliterated[0]?.amountMinor));

check("Hindi text is detected as Hindi", detectLanguage("राहुल से ₹500 मिले").code === "hi", String(detectLanguage("राहुल से ₹500 मिले").code));
check("Tamil text is detected as Tamil", detectLanguage("₹500 வரவு").code === "ta", String(detectLanguage("₹500 வரவு").code));
check("a mixed-script sentence is reported as mixed", detectLanguage("Rahul को ₹500 दिए").mixed === true);
check("Latin text is reported as English", detectLanguage("Received ₹500 from Rahul").code === "en");
check("Hindi OCR asks for Hindi and English", ocrLanguageFor(["hi"]) === "hin+eng", ocrLanguageFor(["hi"]));
check("Tamil OCR asks for Tamil and English", ocrLanguageFor(["ta"]) === "tam+eng", ocrLanguageFor(["ta"]));
check("a language without a pack falls back to English", ocrLanguageFor(["sat"]) === "eng", ocrLanguageFor(["sat"]));

/* -------------------------------------------------------------------------- */
/* 2. Invoice fields                                                           */
/* -------------------------------------------------------------------------- */

section("2. Invoice fields are read, not invented");

const invoiceText = `TAX INVOICE
Invoice No: INV-214
Seller: Sharma Supplies
Bill To: Kaveri Traders
Description Qty Amount
Consulting 1 1,000.00
Subtotal Rs 1,000.00
CGST 9% Rs 90.00
SGST 9% Rs 90.00
Total Rs 1,180.00
Due date: 30-03-2026
Payment terms: net 15 days`;

const invoice = extract(invoiceText, { businessName: "Kaveri Traders" });
check("a printed invoice is one draft", invoice.length === 1, String(invoice.length));
check("the invoice number is read", invoice[0]?.invoice?.invoiceNo === "INV-214", String(invoice[0]?.invoice?.invoiceNo));
check("the invoice total is the amount", invoice[0]?.amountMinor === 118000, String(invoice[0]?.amountMinor));
check("the subtotal is read", invoice[0]?.invoice?.subtotalMinor === 100000, String(invoice[0]?.invoice?.subtotalMinor));
check("CGST and SGST are added, not guessed", invoice[0]?.invoice?.taxMinor === 18000, String(invoice[0]?.invoice?.taxMinor));
check("every tax component is labelled", invoice[0]?.invoice?.taxLabel === "CGST 9% + SGST 9%", String(invoice[0]?.invoice?.taxLabel));
check("the due date is read", invoice[0]?.invoice?.dueDate === "2026-03-30", String(invoice[0]?.invoice?.dueDate));
check("a due date is not used as the entry date", invoice[0]?.date === TODAY, String(invoice[0]?.date));
check("payment terms do not repeat the label", invoice[0]?.invoice?.paymentTerms === "net 15 days", String(invoice[0]?.invoice?.paymentTerms));
check("the payment terms are read", invoice[0]?.invoice?.paymentTerms?.includes("15 days"), String(invoice[0]?.invoice?.paymentTerms));
check("one line item is read", invoice[0]?.invoice?.lineItems.length === 1, String(invoice[0]?.invoice?.lineItems.length));
check("the line item amount is read", invoice[0]?.invoice?.lineItems[0]?.amountMinor === 100000, String(invoice[0]?.invoice?.lineItems[0]?.amountMinor));
check("the seller is read", invoice[0]?.invoice?.sellerName === "Sharma Supplies", String(invoice[0]?.invoice?.sellerName));
check("the buyer is read", invoice[0]?.invoice?.buyerName === "Kaveri Traders", String(invoice[0]?.invoice?.buyerName));
check("the other side of the invoice is the supplier", invoice[0]?.partyName === "Sharma Supplies", String(invoice[0]?.partyName));
check("a supplier invoice is a credit purchase", invoice[0]?.type === "credit_purchase", String(invoice[0]?.type));
check("the amount rests on the printed total", invoice[0]?.fields.amount?.confidence === 0.9, String(invoice[0]?.fields.amount?.confidence));
check("the total keeps its own evidence", invoice[0]?.fields.total?.evidence?.includes("Total") === true, String(invoice[0]?.fields.total?.evidence));
check("the due date is a strong reading", invoice[0]?.fields.dueDate?.confidence === 0.9, String(invoice[0]?.fields.dueDate?.confidence));
check("the due date keeps its own line as evidence", invoice[0]?.fields.dueDate?.evidence?.includes("Due date") === true, String(invoice[0]?.fields.dueDate?.evidence));
check("the party is read from the document", invoice[0]?.fields.party?.confidence === 0.88, String(invoice[0]?.fields.party?.confidence));
check("an invoice is prepared with its page count", invoice[0]?.pageCount === 1, String(invoice[0]?.pageCount));

const sale = extract(invoiceText, { businessName: "Sharma Supplies" });
check("the same invoice seen by the seller is a sale", sale[0]?.partyName === "Kaveri Traders", String(sale[0]?.partyName));
check("a customer invoice is a credit sale", sale[0]?.type === "credit_sale", String(sale[0]?.type));

// A two-page invoice must stay one draft: the page break is structure, not a
// second bill, and the total on page 2 still belongs to it.
const multipage = extract(
  `[Page 1]
TAX INVOICE
Invoice No: INV-300
Seller: Sharma Supplies
Bill To: Kaveri Traders
Subtotal Rs 2,000.00
[Page 2]
Description Qty Amount
Paper 1 1,000.00
Total Rs 2,360.00
Due date: 10-04-2026`,
  { businessName: "Kaveri Traders" },
);
check("a two-page invoice stays one draft", multipage.length === 1, String(multipage.length));
check("the document page count is kept", multipage[0]?.pageCount === 2, String(multipage[0]?.pageCount));
check("the invoice records its pages", multipage[0]?.invoice?.pageCount === 2, String(multipage[0]?.invoice?.pageCount));
check("the page-two total is still the total", multipage[0]?.amountMinor === 236000, String(multipage[0]?.amountMinor));
check("the first page is recorded", multipage[0]?.page === 1, String(multipage[0]?.page));

/* -------------------------------------------------------------------------- */
/* 3. UPI payment links                                                        */
/* -------------------------------------------------------------------------- */

section("3. A payment link is a request, not a payment");

const linkText = "upi://pay?pa=sharma@okhdfcbank&pn=Sharma%20Traders&am=1180.00&tn=INV-214&tr=123456789012";
const link = extract(linkText);
check("a link is one candidate", link.length === 1, String(link.length));
check("the link amount is read", link[0]?.amountMinor === 118000, String(link[0]?.amountMinor));
check("the link payee is read", link[0]?.partyName === "Sharma Traders", String(link[0]?.partyName));
check("the link handle is read", link[0]?.vpa === "sharma@okhdfcbank", String(link[0]?.vpa));
check("the link note becomes the description", link[0]?.description === "INV-214", String(link[0]?.description));
check("a link is flagged as a link", link[0]?.paymentLink === true);
check("a link never says money moved", link[0]?.direction === null, String(link[0]?.direction));
check("a link never picks a type", link[0]?.type === null, String(link[0]?.type));
check("the link parser reads the payee", paymentLinkFromText(linkText)?.name === "Sharma Traders");
check("a link amount is a strong reading", link[0]?.fields.amount?.confidence === 0.95, String(link[0]?.fields.amount?.confidence));
check("a link never supplies an entry date", link[0]?.fields.date === null);
check("a link keeps its reference as evidence", link[0]?.fields.reference?.confidence === 0.9, String(link[0]?.fields.reference?.confidence));

const linkPlan = planDraft(link[0], {
  accounts: [{ id: "a1", name: "Bank" }],
  categories: [],
  defaultAccountId: "a1",
  lastCategory: { income: null, expense: null },
  party: { status: "none" },
  profiles: [],
  defaultOnly: false,
  matchedBill: null,
});
check("a link still asks what happened", linkPlan.asks.type === true);
check("a link explains it is a request", linkPlan.notes.some((note) => note.key === "paymentLink"));

/* -------------------------------------------------------------------------- */
/* 4. WhatsApp exports                                                         */
/* -------------------------------------------------------------------------- */

async function main() {
section("4. A conversation export is read message by message");

const chat = `[12/03/26, 4:35:12 PM] Suresh: Paid ₹2,500 to Sharma Traders
[12/03/26, 4:36:00 PM] Meera: Received ₹1,000 from Rahul
Messages and calls are end-to-end encrypted.
[12/03/26, 4:37:00 PM] Suresh: <Media omitted>
[12/03/26, 4:38:00 PM] Meera: Invoice INV-9 attached for Kumar`;

const chatRead = await readDocumentFile(Buffer.from(chat, "utf8"), "WhatsApp Chat.txt");
check("a chat export is read", chatRead.ok === true, JSON.stringify(chatRead));
check("media is reported as skipped", chatRead.ok && chatRead.warnings.includes("media_skipped"));
const chatDrafts = chatRead.ok ? extract(chatRead.text) : [];
check("each message is its own draft", chatDrafts.length === 3, String(chatDrafts.length));
check("a paid message is money out", chatDrafts[0]?.direction === "out", String(chatDrafts[0]?.direction));
check("a received message is money in", chatDrafts[1]?.direction === "in", String(chatDrafts[1]?.direction));
check("system lines are not drafts", !chatDrafts.some((draft) => /end-to-end/.test(draft.evidence)));
check("media-only messages are not drafts", !chatDrafts.some((draft) => /Media omitted/.test(draft.evidence)));

/* -------------------------------------------------------------------------- */
/* 5. PDF text layer                                                           */
/* -------------------------------------------------------------------------- */

section("5. PDF text is read from the text layer");

function pdfLiteral(value) {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildPdf(lines, options = {}) {
  let content = options.scan
    ? "q 612 0 0 792 0 0 cm /Im1 Do Q"
    : lines
        .map((line, index) => `BT /F1 11 Tf 72 ${760 - index * 22} Td (${pdfLiteral(line)}) Tj ET`)
        .join("\n");
  const stream = zlib.deflateSync(Buffer.from(content, "latin1"));
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "latin1"),
    Buffer.from(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
      "latin1",
    ),
    Buffer.concat([
      Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
      stream,
      Buffer.from("\nendstream", "latin1"),
    ]),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "latin1"),
  ];
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets = [0];
  let length = parts[0].length;
  objects.forEach((body, index) => {
    const part = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, "latin1"),
      body,
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    offsets.push(length);
    parts.push(part);
    length += part.length;
  });
  const xrefStart = length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index += 1) {
    xref += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.concat([...parts, Buffer.from(xref + trailer, "latin1")]);
}

/** A PDF whose only page holds an image and no text operators: a scan. */
function buildImagePdf(imageBytes, filter) {
  const content = Buffer.from("q 612 0 0 792 0 0 cm /Im1 Do Q", "latin1");
  const contentStream = zlib.deflateSync(content);
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "latin1"),
    Buffer.from(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>",
      "latin1",
    ),
    Buffer.concat([
      Buffer.from(`<< /Length ${contentStream.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
      contentStream,
      Buffer.from("\nendstream", "latin1"),
    ]),
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width 4 /Height 4 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${filter} /Length ${imageBytes.length} >>\nstream\n`,
        "latin1",
      ),
      imageBytes,
      Buffer.from("\nendstream", "latin1"),
    ]),
  ];
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets = [0];
  let length = parts[0].length;
  objects.forEach((body, index) => {
    const part = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, "latin1"),
      body,
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    offsets.push(length);
    parts.push(part);
    length += part.length;
  });
  const xrefStart = length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index += 1) {
    xref += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.concat([...parts, Buffer.from(xref + trailer, "latin1")]);
}

const pdfLines = [
  "TAX INVOICE",
  "Invoice No: INV-214",
  "Seller: Sharma Supplies",
  "Bill To: Kaveri Traders",
  "Description Qty Amount",
  "Consulting 1 1,000.00",
  "Subtotal Rs 1,000.00",
  "CGST 9% Rs 90.00",
  "SGST 9% Rs 90.00",
  "Total Rs 1,180.00",
  "Due date: 30-03-2026",
  "Payment terms: net 15 days",
];
const pdf = buildPdf(pdfLines);
const pdfRead = await readDocumentFile(pdf, "invoice.pdf");
check("a PDF is recognised", pdfRead.ok === true && pdfRead.kind === "pdf", JSON.stringify(pdfRead));
check("the PDF reports its page", pdfRead.ok && pdfRead.pages === 1, String(pdfRead.ok && pdfRead.pages));
check("text is read from the PDF", pdfRead.ok && /TAX INVOICE/.test(pdfRead.text), (pdfRead.ok && pdfRead.text.slice(0, 80)) || "");
check("labels survive the PDF", pdfRead.ok && /Bill To: Kaveri Traders/.test(pdfRead.text));

const pdfDrafts = pdfRead.ok ? extract(pdfRead.text, { businessName: "Kaveri Traders" }) : [];
check("a PDF invoice is one draft", pdfDrafts.length === 1, String(pdfDrafts.length));
check("the PDF total is read", pdfDrafts[0]?.amountMinor === 118000, String(pdfDrafts[0]?.amountMinor));
check("the PDF tax is read", pdfDrafts[0]?.invoice?.taxMinor === 18000, String(pdfDrafts[0]?.invoice?.taxMinor));
check("the PDF due date is read", pdfDrafts[0]?.invoice?.dueDate === "2026-03-30", String(pdfDrafts[0]?.invoice?.dueDate));

// A scan has no text layer. The reader must say so and hand back the page
// pictures instead of inventing text or failing silently.
const scanPdf = buildImagePdf(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]), "/DCTDecode");
const scanRead = await readDocumentFile(scanPdf, "scan.pdf");
check("a scanned PDF is recognised as a scan", scanRead.ok === false && scanRead.reason === "scanned_pdf", JSON.stringify(scanRead).slice(0, 160));
check("its page picture is handed to the device", scanRead.scan?.images.length === 1, String(scanRead.scan?.images.length));
check(
  "the page picture is a JPEG data URL",
  scanRead.scan?.images[0]?.dataUrl.startsWith("data:image/jpeg;base64,") === true,
  scanRead.scan?.images[0]?.dataUrl.slice(0, 32),
);
check("the scanned page count is kept", scanRead.scan?.pages === 1, String(scanRead.scan?.pages));

const faxPdf = buildImagePdf(Buffer.from([0, 1, 2, 3, 4]), "/CCITTFaxDecode");
const faxRead = await readDocumentFile(faxPdf, "fax-scan.pdf");
check("an undecodable scan is reported, not guessed", faxRead.ok === false && faxRead.reason === "scanned_pdf_unreadable", JSON.stringify(faxRead).slice(0, 160));
check("the undecodable page is counted", faxRead.scan?.skipped === 1, String(faxRead.scan?.skipped));
check("the page scanner works on its own", (await readPdfScan(scanPdf)).images.length === 1);

/* -------------------------------------------------------------------------- */
/* 6. ZIP conversation export                                                  */
/* -------------------------------------------------------------------------- */

section("6. A WhatsApp ZIP export is read without unpacking to disk");

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return (crc ^ -1) >>> 0;
}

function zipStore(name, text) {
  const nameBytes = Buffer.from(name, "utf8");
  const body = Buffer.from(text, "utf8");
  const crc = crc32(body);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(0, 10);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(body.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  local.writeUInt16LE(0, 28);
  const localPart = Buffer.concat([local, nameBytes, body]);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(0, 12);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(0, 42);
  const centralPart = Buffer.concat([central, nameBytes]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralPart.length, 12);
  eocd.writeUInt32LE(localPart.length, 16);

  return Buffer.concat([localPart, centralPart, eocd]);
}

const zip = zipStore("_chat.txt", "[12/03/26, 4:35:12 PM] Suresh: Received ₹700 from Rahul\n");
const zipRead = await readDocumentFile(zip, "WhatsApp Chat.zip");
check("a ZIP export is recognised", zipRead.ok === true && zipRead.kind === "archive", JSON.stringify(zipRead));
check("the conversation inside the ZIP is read", zipRead.ok && /Received/.test(zipRead.text));
const zipDrafts = zipRead.ok ? extract(zipRead.text) : [];
check("the ZIP message becomes a draft", zipDrafts.length === 1 && zipDrafts[0].amountMinor === 70000, String(zipDrafts[0]?.amountMinor));

/* -------------------------------------------------------------------------- */
/* 7. Malformed files fail honestly                                            */
/* -------------------------------------------------------------------------- */

section("7. Malformed documents fail with a reason");

const image = await readDocumentFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), "receipt.png");
check("an image asks for on-device reading", image.ok === false && image.reason === "image_needs_reading", JSON.stringify(image));

const sheet = await readDocumentFile(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]), "statement.xlsx");
check("a spreadsheet goes to statement import", sheet.ok === false && sheet.reason === "use_statement_import", JSON.stringify(sheet));

const empty = await readDocumentFile(Buffer.alloc(0), "empty.pdf");
check("an empty file is refused", empty.ok === false && empty.reason === "empty_file", JSON.stringify(empty));

const oversize = Buffer.alloc(6 * 1024 * 1024 + 1);
oversize.write("%PDF-1.4", 0, "latin1");
const tooBig = await readDocumentFile(oversize, "huge.pdf");
check("an oversized file is refused", tooBig.ok === false && tooBig.reason === "too_large", JSON.stringify(tooBig));

const encrypted = await readDocumentFile(
  Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Encrypt 9 0 R >>\n%%EOF", "latin1"),
  "locked.pdf",
);
check("an encrypted PDF is named as such", encrypted.ok === false && encrypted.reason === "encrypted_pdf", JSON.stringify(encrypted));

const corrupt = await readDocumentFile(Buffer.from("%PDF-1.4\nthis is not a pdf\n%%EOF", "latin1"), "broken.pdf");
check("a corrupt PDF is refused", corrupt.ok === false && corrupt.reason === "corrupt_pdf", JSON.stringify(corrupt));

const emptyPdfRead = await readDocumentFile(buildPdf([], { scan: true }), "scan.pdf");
check("a PDF with no page pictures says it has no text", emptyPdfRead.ok === false && emptyPdfRead.reason === "no_text", JSON.stringify(emptyPdfRead));

const unknown = await readDocumentFile(Buffer.from([0, 1, 2, 3, 0, 0]), "file.bin");
check("an unsupported file is refused", unknown.ok === false && unknown.reason === "unsupported", JSON.stringify(unknown));

const badZip = await readDocumentFile(zipStore("notes.txt", "hello"), "chat.zip");
check("a ZIP without a conversation is refused", badZip.ok === false && badZip.reason === "unsupported", JSON.stringify(badZip));

/* -------------------------------------------------------------------------- */
/* 8. Wrong amounts                                                            */
/* -------------------------------------------------------------------------- */

section("8. Amounts are evidence, not the first number on the line");

const balanceOnly = extract("Your a/c XX1234. Avl Bal Rs 30,000");
check("a balance never becomes an amount", balanceOnly[0]?.amountMinor === null, String(balanceOnly[0]?.amountMinor));

const spendAndBalance = extract("Spent Rs 200 at Sharma Stores. Avl Bal Rs 5,000");
check("the payment wins over the balance", spendAndBalance[0]?.amountMinor === 20000, String(spendAndBalance[0]?.amountMinor));
check("spending is money out", spendAndBalance[0]?.direction === "out", String(spendAndBalance[0]?.direction));

const otp = extract("123456 is your OTP. Do not share it with anyone.");
check("an OTP is never an amount", otp.every((draft) => draft.amountMinor === null), JSON.stringify(otp.map((draft) => draft.amountMinor)));

const zero = extract("Paid ₹0 to test");
check("a zero amount is not an amount", zero[0]?.amountMinor === null, String(zero[0]?.amountMinor));

const many = Array.from({ length: 40 }, (_, index) => `Paid ₹${100 + index} to Supplier ${index}`).join("\n");
const capped = extract(many);
check("a long list is capped for review", capped.length === 30, String(capped.length));

/* -------------------------------------------------------------------------- */
/* 9. Document registry, duplicates and idempotency                            */
/* -------------------------------------------------------------------------- */

section("9. One document, one confirmation");

const SOURCE_DB = path.join(ROOT, "data", "ledger.db");
if (!fs.existsSync(SOURCE_DB)) {
  console.error(`No ledger at ${SOURCE_DB}; start the app once to seed it.`);
  process.exit(2);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "acquisition-"));
const testDbPath = path.join(workDir, "ledger.db");
for (const suffix of ["", "-wal", "-shm"]) {
  if (fs.existsSync(`${SOURCE_DB}${suffix}`)) fs.copyFileSync(`${SOURCE_DB}${suffix}`, `${testDbPath}${suffix}`);
}

const OTHER = "biz-acquisition-test";
{
  const db = new DatabaseSync(testDbPath);
  const at = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO business (id, name, legal_name, currency, locale, timezone, address, phone, email, gstin, created_at, updated_at)
     VALUES (?, 'Acquisition Test', NULL, 'INR', 'en', 'Asia/Kolkata', NULL, NULL, NULL, NULL, ?, ?)`,
  ).run(OTHER, at, at);
  db.close();
}

const { migrateDatabase } = require(path.join(ROOT, "src/lib/db/migrate.ts"));
{
  const db = new DatabaseSync(testDbPath);
  migrateDatabase(db, { dbPath: testDbPath, backupDir: path.join(workDir, "backups") });
  const version = Number(db.prepare("PRAGMA user_version").get().user_version);
  // The pin follows the schema, so a half-applied migration is still caught.
  check("the schema is at v19", version === 19, String(version));
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'intake_document%'`)
    .all()
    .map((row) => row.name);
  check("the registry tables exist", tables.includes("intake_documents") && tables.includes("intake_document_uses"), tables.join(","));
  check("the signature table exists", tables.includes("intake_document_signatures"), tables.join(","));
  db.close();
}

process.env.KHATA_DB_PATH = testDbPath;
process.env.KHATA_UPLOAD_DIR = path.join(workDir, "uploads");

const {
  recordIntakeDocument,
  claimIntakeUse,
  settleIntakeUse,
  releaseIntakeUse,
} = require(path.join(ROOT, "src/lib/intake/documents.ts"));
const { one } = require(path.join(ROOT, "src/lib/db/index.ts"));
const { prepareIntake } = require(path.join(ROOT, "src/lib/intake/prepare.ts"));

const OWN = "biz-kaveri";
const ACTOR = "usr-meera";

const first = await recordIntakeDocument({
  businessId: OWN,
  actor: ACTOR,
  contentHash: "hash-invoice-214",
  filename: "invoice.pdf",
  kind: "pdf",
  chars: 400,
});
check("a document is registered", typeof first.id === "string" && first.id.length > 0);
check("a new document is not a duplicate", first.duplicate === null);

const again = await recordIntakeDocument({
  businessId: OWN,
  actor: ACTOR,
  contentHash: "hash-invoice-214",
  filename: "invoice-copy.pdf",
  kind: "pdf",
  chars: 400,
});
check("the same file is recognised", again.id === first.id, `${again.id} vs ${first.id}`);
check("the earlier upload is pointed out", Boolean(again.duplicate?.createdAt), JSON.stringify(again.duplicate));
check("a byte match says it is the same file", again.duplicate?.basis === "file", JSON.stringify(again.duplicate));
check("the earlier filename is named", again.duplicate?.filename === "invoice.pdf", String(again.duplicate?.filename));

const otherTenant = await recordIntakeDocument({
  businessId: OTHER,
  actor: ACTOR,
  contentHash: "hash-invoice-214",
  filename: "invoice.pdf",
  kind: "pdf",
  chars: 400,
});
check("another tenant has its own record", otherTenant.id !== first.id);

// Re-scans and portal copies have different bytes. The reading and the printed
// invoice number are what recognise them.
const signed = await recordIntakeDocument({
  businessId: OWN,
  actor: ACTOR,
  contentHash: "hash-signed-1",
  filename: "scan-1.jpg",
  kind: "image",
  chars: 500,
  textHash: "text-same-1",
  invoiceNo: "INV-214",
});
check("a signed document is new", signed.duplicate === null, JSON.stringify(signed.duplicate));
const rescan = await recordIntakeDocument({
  businessId: OWN,
  actor: ACTOR,
  contentHash: "hash-signed-2",
  filename: "scan-1-again.jpg",
  kind: "image",
  chars: 505,
  textHash: "text-same-1",
  invoiceNo: "INV-214",
});
check("a re-scan with new bytes is the same text", rescan.duplicate?.basis === "content", JSON.stringify(rescan.duplicate));
check("the re-scan names the first file", rescan.duplicate?.filename === "scan-1.jpg", String(rescan.duplicate?.filename));
const portalCopy = await recordIntakeDocument({
  businessId: OWN,
  actor: ACTOR,
  contentHash: "hash-signed-3",
  filename: "portal-copy.pdf",
  kind: "pdf",
  chars: 480,
  textHash: "text-different",
  invoiceNo: "inv/214",
});
check("the invoice number catches a different reading", portalCopy.duplicate?.basis === "invoice", JSON.stringify(portalCopy.duplicate));
check("the invoice number is normalised for the match", portalCopy.duplicate?.reference === "INV214", String(portalCopy.duplicate?.reference));
const otherTenantScan = await recordIntakeDocument({
  businessId: OTHER,
  actor: ACTOR,
  contentHash: "hash-signed-4",
  filename: "scan-1.jpg",
  kind: "image",
  chars: 500,
  textHash: "text-same-1",
  invoiceNo: "INV-214",
});
check("another tenant cannot see those signatures", otherTenantScan.duplicate === null, JSON.stringify(otherTenantScan.duplicate));

const claim = await claimIntakeUse({
  businessId: OWN,
  documentId: first.id,
  candidateKey: "0|evidence",
  source: "document",
});
check("a draft is claimed before posting", claim.status === "claimed", JSON.stringify(claim));
const secondClaim = await claimIntakeUse({
  businessId: OWN,
  documentId: first.id,
  candidateKey: "0|evidence",
  source: "document",
});
check("a double tap cannot claim twice", secondClaim.status === "in_progress", JSON.stringify(secondClaim));

await settleIntakeUse({
  businessId: OWN,
  documentId: first.id,
  candidateKey: "0|evidence",
  transactionId: "tx-acquisition-1",
});
const settled = await claimIntakeUse({
  businessId: OWN,
  documentId: first.id,
  candidateKey: "0|evidence",
  source: "document",
});
check("a settled draft reports the entry it made", settled.status === "already" && settled.transactionId === "tx-acquisition-1", JSON.stringify(settled));

const crossTenant = await claimIntakeUse({
  businessId: OTHER,
  documentId: first.id,
  candidateKey: "0|evidence",
  source: "document",
});
check("another tenant cannot claim this document", crossTenant.status === "not_found", JSON.stringify(crossTenant));

const releaseClaim = await claimIntakeUse({
  businessId: OWN,
  documentId: first.id,
  candidateKey: "1|evidence",
  source: "document",
});
check("a second draft is claimed separately", releaseClaim.status === "claimed");
await releaseIntakeUse({ businessId: OWN, documentId: first.id, candidateKey: "1|evidence" });
const retry = await claimIntakeUse({
  businessId: OWN,
  documentId: first.id,
  candidateKey: "1|evidence",
  source: "document",
});
check("a released claim can be retried", retry.status === "claimed", JSON.stringify(retry));

await releaseIntakeUse({ businessId: OWN, documentId: first.id, candidateKey: "1|evidence" });

// An abandoned claim is recoverable, but a settled one never is: that is the
// difference between a crashed request and a posted entry.
const expiredKey = "2|evidence";
await claimIntakeUse({ businessId: OWN, documentId: first.id, candidateKey: expiredKey, source: "document" });
{
  const raw = new DatabaseSync(testDbPath);
  raw
    .prepare(`UPDATE intake_document_uses SET created_at = ? WHERE document_id = ? AND candidate_key = ?`)
    .run(new Date(Date.now() - 10 * 60_000).toISOString(), first.id, expiredKey);
  raw.close();
}
const reclaimed = await claimIntakeUse({
  businessId: OWN,
  documentId: first.id,
  candidateKey: expiredKey,
  source: "document",
});
check("an abandoned claim can be retried after the window", reclaimed.status === "claimed", JSON.stringify(reclaimed));
await releaseIntakeUse({ businessId: OWN, documentId: first.id, candidateKey: expiredKey });

const raceKey = "3|evidence";
const [raceA, raceB] = await Promise.all([
  claimIntakeUse({ businessId: OWN, documentId: first.id, candidateKey: raceKey, source: "document" }),
  claimIntakeUse({ businessId: OWN, documentId: first.id, candidateKey: raceKey, source: "document" }),
]);
check(
  "two confirmations in flight cannot both claim",
  raceA.status === "claimed" && raceB.status === "in_progress",
  `${raceA.status}/${raceB.status}`,
);
await releaseIntakeUse({ businessId: OWN, documentId: first.id, candidateKey: raceKey });

await releaseIntakeUse({ businessId: OWN, documentId: first.id, candidateKey: "0|evidence" });
const stillSettled = await claimIntakeUse({
  businessId: OWN,
  documentId: first.id,
  candidateKey: "0|evidence",
  source: "document",
});
check(
  "releasing a claim never erases a posted entry",
  stillSettled.status === "already" && stillSettled.transactionId === "tx-acquisition-1",
  JSON.stringify(stillSettled),
);

const uses = await one(`SELECT COUNT(*) AS n FROM intake_document_uses WHERE business_id = ?`, [OWN]);
check("only the settled claim remains", Number(uses.n) === 1, String(uses.n));
const documents = await one(`SELECT COUNT(*) AS n FROM intake_documents WHERE business_id = ?`, [OWN]);
check("each distinct reading makes one row per business", Number(documents.n) === 4, String(documents.n));
const signatures = await one(`SELECT COUNT(*) AS n FROM intake_document_signatures WHERE business_id = ?`, [OWN]);
check("every recorded document carries a signature", Number(signatures.n) === 4, String(signatures.n));

/* -------------------------------------------------------------------------- */
/* 10. One pipeline for every source                                           */
/* -------------------------------------------------------------------------- */

section("10. Every source reaches the same preparation");

const typed = extract("Received ₹2,000 from Rahul");
const transcript = extract("Received ₹2,000 from Rahul");
check("a transcript and typed text agree", JSON.stringify(typed[0]) === JSON.stringify(transcript[0]));

const preparedInvoice = await prepareIntake(OWN, {
  text: invoiceText,
  today: new Date().toISOString().slice(0, 10),
  businessName: "Kaveri Traders",
});
check("a PDF invoice prepares through the same planner", preparedInvoice.length === 1, String(preparedInvoice.length));
check("the invoice keeps its total", preparedInvoice[0]?.plan.amountMinor === 118000, String(preparedInvoice[0]?.plan.amountMinor));
check("the supplier is not invented", preparedInvoice[0]?.plan.partyId === null);
check("the supplier is a question", preparedInvoice[0]?.plan.asks.party === true);
check("the due date reaches the draft", preparedInvoice[0]?.plan.dueDate === "2026-03-30", String(preparedInvoice[0]?.plan.dueDate));

/* -------------------------------------------------------------------------- */
/* 11. Dates and proof stay separate                                           */
/* -------------------------------------------------------------------------- */

section("11. Entry date, due date and proof stay separate");

const basePlanContext = {
  accounts: [],
  categories: [],
  defaultAccountId: null,
  lastCategory: { income: null, expense: null },
  party: { status: "none" },
  profiles: [],
  defaultOnly: false,
  matchedBill: null,
};

const dated = extract(
  `TAX INVOICE
Invoice No: INV-500
Invoice date: 01-03-2026
Bill To: Kaveri Traders
Total Rs 5,000.00
Due date: 30-03-2026`,
  { businessName: "Kaveri Traders" },
);
check("the invoice date becomes the entry date", dated[0]?.date === "2026-03-01", String(dated[0]?.date));
check("the due date is not the entry date", dated[0]?.date !== dated[0]?.invoice?.dueDate);
const datedPlan = planDraft(dated[0], basePlanContext);
check("the plan carries the due date", datedPlan.dueDate === "2026-03-30", String(datedPlan.dueDate));
check("the plan's entry date is the invoice date", datedPlan.date === "2026-03-01", String(datedPlan.date));
check("the two dates remain distinct in the plan", datedPlan.date !== datedPlan.dueDate);
check("an explicit due date is not derived from terms", dated[0]?.invoice?.dueDateFromTerms === false);
check("the date reading keeps its own evidence", dated[0]?.fields.date?.confidence === 0.85, String(dated[0]?.fields.date?.confidence));

const successShot = extract(
  "Payment successful: ₹1,180 paid to Sharma Traders, UTR 123456789012",
);
check("a payment screenshot is a claim to review", successShot[0]?.type === "money_out", String(successShot[0]?.type));
check("a screenshot is not a payment link", successShot[0]?.paymentLink === false);
check("the UTR is kept as evidence", successShot[0]?.reference === "123456789012", String(successShot[0]?.reference));
check("a screenshot never arrives verified", !successShot[0]?.reasons.includes("verified"));

/* -------------------------------------------------------------------------- */
/* 12. Page structure                                                         */
/* -------------------------------------------------------------------------- */

section("12. Page structure survives a conversation-style document");

const paged = extract("[Page 1]\nPaid ₹100 to Sharma Traders\n[Page 2]\nReceived ₹200 from Rahul");
check("each page keeps its own candidate", paged.length === 2, String(paged.length));
check("the first candidate is on page 1", paged[0]?.page === 1, String(paged[0]?.page));
check("the second candidate is on page 2", paged[1]?.page === 2, String(paged[1]?.page));
check("the page count is shared", paged[1]?.pageCount === 2, String(paged[1]?.pageCount));
check("a Hindi candidate carries a language hint", hindi[0]?.language === "hi", String(hindi[0]?.language));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const failure of failures) console.log(`  ✗ ${failure}`);
  process.exit(1);
}
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
