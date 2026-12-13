/**
 * What a shared conversation says, read deterministically.
 *
 * A WhatsApp export is text the person chose to share. The reading here answers
 * one question per message: is this a promise to pay, a claim that payment was
 * made, a due amount, a dispute, or a reference to a payment? Nothing is
 * scraped from an app, no database is opened, and no message leaves the device
 * unless the person submits the export.
 *
 * The distinction the ledger depends on: a *promise* is not a payment. Somebody
 * saying "I will pay tomorrow" creates a reminder, never money in. A claim that
 * payment was made is still only a claim — it stays unverified until a bank or
 * provider record reconciles it.
 */
import { parseAmount } from "../money";

export type ChatSignal =
  | "payment_promise"
  | "payment_completed"
  | "amount_due"
  | "dispute"
  | "payment_reference"
  | "invoice_attachment";

export interface ChatMessage {
  index: number;
  speaker: string | null;
  /** YYYY-MM-DD, when the export carried a parseable date. */
  date: string | null;
  time: string | null;
  text: string;
  /** 1-based line in the export, so the evidence can be found again. */
  line: number;
}

export interface ChatFinding {
  message: ChatMessage;
  signals: ChatSignal[];
  amountMinor: number | null;
  reference: string | null;
  /** 0–0.85. A promise is never rated like a recorded payment. */
  confidence: number;
  /** The sentence handed to Add; never a posting. */
  sentence: string;
}

const HEADER_BRACKET =
  /^\[(\d{1,2})\/(\d{1,2})\/(\d{2,4}),\s*(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*([ap]m))?\]\s*/i;
const HEADER_DASH =
  /^(\d{1,2})\/(\d{1,2})\/(\d{2,4}),\s*(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*([ap]m))?\s*-\s*/i;

const SYSTEM =
  /^(?:messages and calls are end-to-end encrypted|you joined using this group|.+ changed the subject|.+ changed this group|.+ added you|.+ pinned a message|.+ deleted this message|.+ left|.+ created group)/i;

/** A message that was only an attachment placeholder, with no words of its own. */
const MEDIA_ONLY = /^(?:<media omitted>|image omitted|video omitted|sticker omitted|document omitted|audio omitted|gif omitted)$/i;

function isoDate(day: string, month: string, year: string): string | null {
  const d = Number(day);
  const m = Number(month);
  let y = Number(year);
  if (year.length === 2) y += y >= 70 ? 1900 : 2000;
  if (!d || !m || !y || d > 31 || m > 12 || y < 2000 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function clock(hourRaw: string | undefined, minuteRaw: string | undefined, meridiem: string | undefined) {
  if (hourRaw === undefined || minuteRaw === undefined) return null;
  let hour = Number(hourRaw);
  const minute = Number(minuteRaw);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute > 59 || hour > 24) return null;
  if (meridiem) {
    const pm = meridiem.toLowerCase() === "pm";
    if (hour === 12) hour = pm ? 12 : 0;
    else if (pm) hour += 12;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

interface Header {
  date: string | null;
  time: string | null;
  rest: string;
}

function headerOf(line: string): Header | null {
  const bracket = line.match(HEADER_BRACKET);
  if (bracket) {
    return {
      date: isoDate(bracket[1], bracket[2], bracket[3]),
      time: clock(bracket[4], bracket[5], bracket[6]),
      rest: line.slice(bracket[0].length),
    };
  }
  const dash = line.match(HEADER_DASH);
  if (dash) {
    return {
      date: isoDate(dash[1], dash[2], dash[3]),
      time: clock(dash[4], dash[5], dash[6]),
      rest: line.slice(dash[0].length),
    };
  }
  return null;
}

function splitSpeaker(value: string): { speaker: string | null; text: string } {
  const match = value.match(/^([^:\n]{1,48}):\s*([\s\S]*)$/);
  if (match) return { speaker: match[1].trim(), text: match[2].trim() };
  return { speaker: null, text: value.trim() };
}

/**
 * A conversation, message by message.
 *
 * Both export shapes are read: the bracketed `[date, time] Speaker: text` and
 * the dashed `date, time - Speaker: text`. System lines and attachment-only
 * placeholders are dropped; a wrapped message stays one message, because
 * splitting it would separate an amount from its sentence.
 */
export function parseChatMessages(source: string): ChatMessage[] {
  const text = String(source ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const messages: ChatMessage[] = [];
  let current: ChatMessage | null = null;

  const commit = () => {
    if (!current) return;
    const body = current.text.trim();
    if (!body || MEDIA_ONLY.test(body) || SYSTEM.test(body)) {
      current = null;
      return;
    }
    messages.push({ ...current, index: messages.length });
    current = null;
  };

  text.split("\n").forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (SYSTEM.test(trimmed)) return;

    const header = headerOf(trimmed);
    if (header) {
      if (SYSTEM.test(header.rest)) return;
      commit();
      const spoken = splitSpeaker(header.rest);
      current = {
        index: 0,
        speaker: spoken.speaker ? spoken.speaker.slice(0, 60) : null,
        date: header.date,
        time: header.time,
        text: spoken.text.slice(0, 2000),
        line: index + 1,
      };
      return;
    }

    // A continuation line belongs to the message above it.
    if (current) {
      current.text = `${current.text} ${trimmed}`.trim().slice(0, 2000);
      return;
    }

    const spoken = splitSpeaker(trimmed);
    current = {
      index: 0,
      speaker: spoken.speaker ? spoken.speaker.slice(0, 60) : null,
      date: null,
      time: null,
      text: spoken.text,
      line: index + 1,
    };
  });

  commit();
  return messages.map((message, index) => ({ ...message, index }));
}

const FUTURE =
  /\b(?:will|shall|going\s+to|gonna|tomorrow|tonight|later|next\s+(?:week|month)|by\s+(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*|by\s+(?:the\s+)?(?:end|eod|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|kal|parso|agle\s+hafte|agle\s+mahine|baad\s+mein|कल|परसों|अगले\s+(?:हफ्ते|महीने)|बाद\s+में)\b|(?:\b(?:kal|parso)\b)/i;

const PROMISE =
  /\b(?:will\s+pay|will\s+transfer|will\s+send|will\s+settle|pay\s+you|send\s+you|transfer\s+you|promise|committed|bhej\s+dunga|bhejta\s+hoon|bhej\s+doonga|kar\s+dunga|karunga|de\s+dunga|transfer\s+kar\s+dunga|pahuncha\s+dunga|भेज\s+दूंगा|भेज\s+दूँगा|कर\s+दूंगा|कर\s+दूँगा|दे\s+दूंगा|दे\s+दूँगा|ट्रांसफर\s+कर\s+दूंगा)\b/i;

const COMPLETED =
  /\b(?:paid|payment\s+done|done|sent|transferred|credited|deposited|successful|success|receipt|utr|kar\s+diya|kar\s+di|bhej\s+diya|bhej\s+di|de\s+diya|de\s+di|mil\s+gaya|mil\s+gaye|कर\s+दिया|भेज\s+दिया|दे\s+दिया|मिल\s+गया|मिल\s+गए)\b/i;

const DISPUTE =
  /\b(?:not\s+received|didn'?t\s+receive|did\s+not\s+receive|haven'?t\s+received|not\s+got|wrong\s+amount|incorrect|short|shortfall|less|difference|dispute|galat|kam\s+aaya|kam\s+mila|nahi\s+mila|nahin\s+mila|गलत|कम\s+आया|कम\s+मिला|नहीं\s+मिला)\b/i;

const DUE =
  /\b(?:due|pending|outstanding|balance|baaki|baki|owes?|owed|बाकी|बकाया|उधार|बकाया\s+है)\b/i;

const MONEY =
  /(?:₹|rs\.?|inr|rupees?|रु\.?|रुपये)\s*([\d,]+(?:\.\d{1,2})?)|([\d,]+(?:\.\d{1,2})?)\s*(?:₹|rs\.?|inr|rupees?|रुपये)/i;

const REFERENCE =
  /\b(?:UTR|RRN|UPI\s*ref(?:erence)?|ref(?:erence)?|txn|transaction(?:\s+id)?)[\s:#-]*([A-Za-z0-9]{6,24})\b|\b(\d{12})\b/i;

const ATTACHMENT = /\b(?:invoice|bill|receipt)\b[^\n]{0,20}\.(?:pdf|jpg|jpeg|png)\b|<\s*attached:\s*[^>]+>/i;

function amountOf(text: string): number | null {
  const match = text.match(MONEY);
  if (!match) return null;
  const raw = (match[1] ?? match[2] ?? "").replace(/,/g, "");
  const parsed = parseAmount(raw);
  return parsed.ok && parsed.minor > 0 ? parsed.minor : null;
}

function referenceOf(text: string): string | null {
  const match = text.match(REFERENCE);
  return match ? (match[1] ?? match[2] ?? null) : null;
}

/**
 * Classifies each message. A future marker always wins over a completion word,
 * so "I will pay you tomorrow" can never be read as money received.
 */
export function analyseChat(source: string): { messages: ChatMessage[]; findings: ChatFinding[] } {
  const messages = parseChatMessages(source);
  const findings: ChatFinding[] = [];

  for (const message of messages) {
    const text = message.text;
    if (!text) continue;

    const amountMinor = amountOf(text);
    const reference = referenceOf(text);
    const signals: ChatSignal[] = [];

    const future = FUTURE.test(text);
    const promise = PROMISE.test(text);
    const completed = COMPLETED.test(text) && !future;
    const dispute = DISPUTE.test(text);
    const due = DUE.test(text) && !completed;

    if (promise || (future && (amountMinor !== null || due))) signals.push("payment_promise");
    if (completed) signals.push("payment_completed");
    if (due) signals.push("amount_due");
    if (dispute) signals.push("dispute");
    if (reference) signals.push("payment_reference");
    if (ATTACHMENT.test(text)) signals.push("invoice_attachment");

    if (signals.length === 0) continue;

    const confidence = signals.includes("payment_promise")
      ? 0.55
      : signals.includes("dispute")
        ? 0.6
        : signals.includes("payment_completed")
          ? 0.6
          : 0.65;

    const who = message.speaker ?? "They";
    const rupees = amountMinor !== null ? `₹${(amountMinor / 100).toFixed(2)}` : null;
    const sentence =
      signals.includes("payment_promise") && rupees
        ? `${who}: will pay ${rupees}${message.date ? ` on ${message.date}` : ""} — "${text}"`
        : `${who}: ${text}`;

    findings.push({ message, signals, amountMinor, reference, confidence, sentence: sentence.slice(0, 400) });
  }

  return { messages, findings };
}

/** Which signals mean a person still has to decide something. */
export function needsReview(signals: ChatSignal[]): boolean {
  return signals.some((signal) =>
    ["payment_promise", "payment_completed", "amount_due", "dispute"].includes(signal),
  );
}
