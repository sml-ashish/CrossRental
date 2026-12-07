import { RateBasis } from "../generated/prisma/client";
import { parseDateInput, startOfUtcDay } from "../lib/dates";

/**
 * P6 free-text reply parser.
 *
 * Vendors answer by email or WhatsApp in prose, not in a form. This module turns
 * the common shapes into fields the validation queue can pre-fill. It is
 * deliberately conservative: anything it cannot read stays null and the reply
 * waits for an admin, rather than guessing a price.
 */
export interface ParsedReplyFields {
  rentalRate: number | null;
  rateBasis: RateBasis | null;
  mobilisationCharges: number | null;
  demobilisationCharges: number | null;
  availabilityConfirmed: boolean | null;
  availableFrom: Date | null;
  craneRef: string | null;
  remarks: string | null;
  acceptsCommercialTerms: boolean | null;
}

const EMPTY: ParsedReplyFields = {
  rentalRate: null,
  rateBasis: null,
  mobilisationCharges: null,
  demobilisationCharges: null,
  availabilityConfirmed: null,
  availableFrom: null,
  craneRef: null,
  remarks: null,
  acceptsCommercialTerms: null,
};

function amount(raw: string): number | null {
  const cleaned = raw.replace(/,/g, "").trim();
  if (cleaned === "") return null;
  const value = Number(cleaned);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function labelled(text: string, labels: string[]): string | null {
  const pattern = new RegExp(
    `\\b(?:${labels.join("|")})[ \\t]*(?:is|are|:|=|-|of)?[ \\t]*(?:rs\\.?|inr|₹)?[ \\t]*([\\d,]+(?:\\.\\d+)?)`,
    "i",
  );
  const match = text.match(pattern);
  return match?.[1] ?? null;
}

function labelledText(text: string, labels: string[]): string | null {
  const pattern = new RegExp(
    `\\b(?:${labels.join("|")})[ \\t]*(?:is|are|:|=|-)?[ \\t]*([^\\n;:=][^\\n;]*)`,
    "i",
  );
  const match = text.match(pattern);
  const value = match?.[1]?.trim();
  // "Crane registration:" left blank reads as label "crane", value "registration:".
  // A value ending in a colon is the rest of an unanswered label, not an answer.
  if (!value || value.endsWith(":")) return null;
  return value.replace(/[.,;]+$/, "").trim() || null;
}

/** A labelled Yes/No answer ("Accept the commercial terms: Yes"); null when absent or unclear. */
function yesNo(text: string, labels: string[]): boolean | null {
  const value = labelledText(text, labels);
  if (!value) return null;
  if (/^(?:yes|y|ok|okay|confirmed|agreed?|accepted?)\b/i.test(value)) return true;
  if (/^(?:no|n|not)\b/i.test(value)) return false;
  return null;
}

/**
 * The vendor's own words, without the message they replied to.
 *
 * Replies quote the RFQ email underneath, and that text says things like "not
 * available" and carries the blank reply template; read as the vendor's answer
 * it would set wrong fields. Cuts at the first reply header (Gmail's "On … wrote:",
 * Outlook's "From: … / Sent:" block or "Original Message" rule) and drops
 * ">"-quoted lines. Falls back to the whole text if nothing is left.
 */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r/g, "").split("\n");
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    const next = lines[index + 1]?.trim() ?? "";
    const isHeader =
      /^-{2,}\s*original message\s*-{2,}$/i.test(line) ||
      /^_{8,}$/.test(line) ||
      /^on\b.{0,200}\bwrote:$/i.test(line) ||
      (/^on\b/i.test(line) && /\bwrote:$/i.test(next)) ||
      (/^from:\s/i.test(line) && /^(?:sent|date|to):\s/i.test(next));
    if (isHeader) break;
    if (line.startsWith(">")) continue;
    kept.push(lines[index]!);
  }
  const own = kept.join("\n").trim();
  return own || text;
}

/** Accepts 2026-11-15, 15/11/2026, 15-11-2026 and 15 Nov 2026. */
export function parseLooseDate(raw: string): Date | null {
  const value = raw.trim();
  const iso = value.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return parseDateInput(`${iso[1]}-${iso[2]}-${iso[3]}`);

  const dmy = value.match(/\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})\b/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]!.length === 2 ? `20${dmy[3]}` : dmy[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    ) {
      return parsed;
    }
  }

  const named = value.match(
    /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{2,4})\b/i,
  );
  if (named) {
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const month = months.indexOf(named[2]!.toLowerCase().slice(0, 3));
    const year = Number(named[3]!.length === 2 ? `20${named[3]}` : named[3]);
    const parsed = new Date(Date.UTC(year, month, Number(named[1])));
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  const any = parseDateInput(value);
  return any === null ? null : startOfUtcDay(any);
}

function basisFrom(text: string): RateBasis | null {
  if (/\b(per\s*month|monthly|\/\s*month|p\.?m\.?)\b/i.test(text)) return RateBasis.PER_MONTH;
  if (/\b(per\s*day|daily|\/\s*day|p\.?d\.?)\b/i.test(text)) return RateBasis.PER_DAY;
  return null;
}

/**
 * `stripQuoted` is for message bodies. Attachment text is not a reply thread,
 * and a quotation's own "From: … / Date: …" letterhead must not be cut.
 */
export function parseReply(text: string, options: { stripQuoted?: boolean } = {}): ParsedReplyFields {
  const body = options.stripQuoted === false ? text.replace(/\r/g, "") : stripQuotedReply(text);
  if (!body.trim()) return { ...EMPTY };

  const labelledRate = labelled(body, ["rental\\s*rate", "day\\s*rate", "monthly\\s*rate", "rate", "quoted\\s*price", "price"]);
  // A bare amount followed by a period word ("4500 per day") is the usual
  // WhatsApp answer, and is only consulted when no label was present.
  const bareRate = body.match(/(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d+)?)\s*(?:\/\s*|per\s*)(day|month)\b/i);
  const rentalRate = amount(labelledRate ?? bareRate?.[1] ?? "");

  const basis =
    basisFrom(body) ??
    (labelledRate === null && bareRate?.[2]?.toLowerCase() === "month"
      ? RateBasis.PER_MONTH
      : labelledRate === null && bareRate?.[2]?.toLowerCase() === "day"
        ? RateBasis.PER_DAY
        : null);

  const mobilisation =
    amount(labelled(body, ["mobilisation", "mobilization", "mob"]) ?? "") ?? null;
  const demobilisation =
    amount(labelled(body, ["demobilisation", "demobilization", "demob"]) ?? "") ?? null;

  // A labelled answer from the reply template wins over the prose heuristics,
  // whose keywords ("available", "accept") also appear in the labels themselves.
  const labelledAvailability = yesNo(body, ["available\\s*for\\s*(?:the\\s*)?required\\s*dates"]);
  const labelledAcceptance = yesNo(body, ["accept(?:s|ed)?\\s*(?:the\\s*)?commercial\\s*terms(?:\\s*above)?"]);

  const availabilityConfirmed = labelledAvailability ?? (/\b(not\s+available|unavailable|can(?:no|')t\s+offer|no\s+availability)\b/i.test(body)
    ? false
    : /\b(available|availability\s*(?:is|:)?\s*yes|can\s+offer)\b/i.test(body)
      ? true
      : null);

  const availableFromRaw = labelledText(body, ["available\\s*from", "free\\s*from", "available\\s*on"]);
  const craneRaw = labelledText(body, ["crane\\s*(?:ref(?:erence)?|no\\.?|number|registration)?", "registration"]);
  const remarks = labelledText(body, ["remarks?", "comments?", "note"]);
  const availableFrom = availableFromRaw ? parseLooseDate(availableFromRaw) : null;

  const acceptsCommercialTerms = labelledAcceptance ?? (/\b(do\s+not|don't|not)\s+accept\b/i.test(body)
    ? false
    : /\b(accept|agree|accepted|agreed)\b/i.test(body)
      ? true
      : null);

  return {
    rentalRate,
    rateBasis: basis,
    mobilisationCharges: mobilisation,
    demobilisationCharges: demobilisation,
    availabilityConfirmed,
    availableFrom,
    craneRef: craneRaw && !/^(?:is|are|available|not)$/i.test(craneRaw) ? craneRaw : null,
    remarks,
    acceptsCommercialTerms,
  };
}
