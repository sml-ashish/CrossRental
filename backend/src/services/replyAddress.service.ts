import { createHmac, timingSafeEqual } from "crypto";
import { env } from "../config/env";
import { prisma } from "../lib/database";

/**
 * Where a vendor's emailed quote should go, and how it is traced back.
 *
 * Every vendor-facing RFQ email sets Reply-To to the mailbox the IMAP poller
 * reads. With MAIL_REPLY_PLUS_ADDRESSING on, the address also carries a token
 * for that RFQ and vendor (`quotes+rfq<token>@domain`), so a reply is matched
 * even when a colleague answers from an address SML has never seen.
 *
 * The token is an HMAC of the RFQ and vendor ids, so nothing is stored and it
 * cannot be guessed or forged for another vendor's RFQ.
 */

const TOKEN_LENGTH = 16;
const TOKEN_PATTERN = /\+rfq([0-9a-f]{16})@/i;
/** Replies older than this are not matched by token; the RFQ will have closed. */
const TOKEN_LOOKBACK_DAYS = 180;

export function replyToken(rfqId: string, vendorId: string): string {
  return createHmac("sha256", env.fieldEncryptionKey)
    .update(`rfq-reply:${rfqId}:${vendorId}`)
    .digest("hex")
    .slice(0, TOKEN_LENGTH);
}

/** The Reply-To for one vendor on one RFQ; undefined when no mailbox is configured. */
export function replyAddressFor(rfqId: string, vendorId: string): string | undefined {
  const base = env.mail.replyTo?.trim();
  if (!base) return undefined;
  if (!env.mail.replyPlusAddressing) return base;
  const at = base.lastIndexOf("@");
  if (at <= 0) return base;
  const local = base.slice(0, at).split("+")[0];
  return `${local}+rfq${replyToken(rfqId, vendorId)}${base.slice(at)}`;
}

/** The token from any of a message's recipient addresses (To, Cc, Delivered-To). */
export function tokenFromAddresses(addresses: string[]): string | null {
  for (const address of addresses) {
    const match = address.match(TOKEN_PATTERN);
    if (match?.[1]) return match[1].toLowerCase();
  }
  return null;
}

/** The RFQ and vendor a token was issued for, or null when it matches no recent dispatch. */
export async function resolveReplyToken(
  token: string,
): Promise<{ rfqId: string; vendorId: string } | null> {
  const since = new Date(Date.now() - TOKEN_LOOKBACK_DAYS * 86_400_000);
  const recipients = await prisma.rfqVendorRecipient.findMany({
    where: { createdAt: { gte: since } },
    select: { rfqId: true, vendorId: true },
  });
  const wanted = Buffer.from(token.toLowerCase());
  for (const recipient of recipients) {
    const candidate = Buffer.from(replyToken(recipient.rfqId, recipient.vendorId));
    if (candidate.length === wanted.length && timingSafeEqual(candidate, wanted)) {
      return recipient;
    }
  }
  return null;
}

/**
 * Appended to vendor RFQ emails, outside the editable template. The labels are
 * the ones the reply parser reads, and a reply carrying all of them converts
 * into a quote without anyone retyping it.
 */
export function emailReplyBlock(): string {
  return [
    "Prefer to quote by email? Reply to this message, keep the subject line, and fill in:",
    "",
    "Crane registration:",
    "Rental rate: INR            per day / per month",
    "Mobilisation: INR",
    "Demobilisation: INR",
    "Available from:",
    "Available for the required dates: Yes / No",
    "Accept the commercial terms above: Yes / No",
    "Remarks:",
    "",
    "Please write your answers above the quoted message. A PDF quotation can be attached;",
    "SML will check it before it is recorded.",
  ].join("\n");
}
