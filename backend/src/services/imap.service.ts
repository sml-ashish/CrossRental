import { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import { PDFParse } from "pdf-parse";
import { env } from "../config/env";
import { getImapAccessToken, oauthConfigured } from "../lib/imapAuth";
import { storage } from "../lib/storage";
import { MessageChannel } from "../generated/prisma/client";
import { ingestInboundMessage, type InboundAttachmentRef } from "./inbound.service";
import { tokenFromAddresses } from "./replyAddress.service";

/**
 * P6 IMAP polling for the shared vendor-reply mailbox.
 *
 * Polling rather than a provider webhook because that was the owner's choice
 * (open item 9): it works with the existing mailbox and needs no inbound domain
 * or MX change. Messages are marked Seen only after ingestion succeeds, so a
 * database outage leaves the mail for the next tick instead of losing it.
 */
const ALLOWED_MIME = new Set(["application/pdf", "image/jpeg", "image/png"]);
const MAX_PER_POLL = 50;

/** Subjects are untrusted text: keep them on one log line and bounded. */
function logSubject(subject: string | null | undefined): string {
  const clean = (subject ?? "—").replace(/\s+/g, " ").trim();
  return `"${clean.slice(0, 120)}"`;
}

function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Every address the message was delivered to, where a plus-address token can sit. */
function recipientAddresses(parsed: ParsedMail): string[] {
  const objects = [parsed.to, parsed.cc]
    .flatMap((value) => (Array.isArray(value) ? value : value ? [value] : []))
    .filter((value): value is AddressObject => Boolean(value));
  const listed = objects.flatMap((object) => object.value.map((entry) => entry.address ?? ""));
  const headers = ["delivered-to", "x-original-to", "envelope-to"].flatMap((name) => {
    const value = parsed.headers.get(name);
    return typeof value === "string" ? [value] : [];
  });
  return [...listed, ...headers].filter(Boolean);
}

/** Cap on text read from attachments, so a 200-page catalogue cannot flood the parser. */
const MAX_ATTACHMENT_TEXT = 20_000;

/**
 * The text layer of PDF attachments, read on this server (nothing leaves it).
 * A scanned PDF has no text layer and yields nothing; that reply simply waits
 * for review as before.
 */
async function pdfText(parsed: ParsedMail): Promise<string | null> {
  const parts: string[] = [];
  for (const attachment of parsed.attachments ?? []) {
    if (attachment.contentType !== "application/pdf" || !Buffer.isBuffer(attachment.content)) continue;
    const parser = new PDFParse({ data: attachment.content });
    try {
      const result = await parser.getText();
      const text = result.text.trim();
      if (text) parts.push(text);
    } catch (error) {
      console.warn(`[imap] could not read text from ${attachment.filename ?? "a PDF attachment"}`, error);
    } finally {
      await parser.destroy().catch(() => undefined);
    }
  }
  const joined = parts.join("\n\n").slice(0, MAX_ATTACHMENT_TEXT);
  return joined || null;
}

async function storeAttachments(parsed: ParsedMail): Promise<InboundAttachmentRef[]> {
  const stored: InboundAttachmentRef[] = [];
  for (const attachment of parsed.attachments ?? []) {
    const mimeType = attachment.contentType ?? "application/octet-stream";
    if (!ALLOWED_MIME.has(mimeType) || !Buffer.isBuffer(attachment.content)) continue;
    try {
      const file = await storage().save(attachment.content, {
        fileName: attachment.filename ?? "reply-attachment",
        mimeType,
        scope: "inbound",
      });
      stored.push({
        fileRef: file.fileRef,
        fileName: file.fileName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      });
    } catch (error) {
      console.error("[imap] attachment could not be stored", error);
    }
  }
  return stored;
}

export function isImapConfigured(): boolean {
  return Boolean(
    env.imap.enabled &&
      env.imap.host &&
      env.imap.user &&
      (oauthConfigured(env.imap) || env.imap.pass),
  );
}

export async function pollInboundMailbox(): Promise<{ processed: number; failed: number }> {
  if (!isImapConfigured()) return { processed: 0, failed: 0 };

  let auth: { user: string; pass?: string; accessToken?: string };
  if (oauthConfigured(env.imap)) {
    const accessToken = await getImapAccessToken(env.imap);
    if (!accessToken) {
      throw new Error(
        "IMAP OAuth2 is configured but no access or refresh token is available. Run `npm run imap:token`.",
      );
    }
    auth = { user: env.imap.user!, accessToken };
  } else {
    auth = { user: env.imap.user!, pass: env.imap.pass! };
  }

  const client = new ImapFlow({
    host: env.imap.host!,
    port: env.imap.port,
    secure: env.imap.secure,
    auth,
    logger: false,
  });

  let processed = 0;
  let failed = 0;

  try {
    await client.connect();
    await client.mailboxOpen(env.imap.mailbox);

    // A bounded window keeps a first run on a large mailbox from ingesting years
    // of unrelated mail. Older replies can still be handled manually.
    const since = new Date(Date.now() - 14 * 86_400_000);
    // Drain the fetch iterator before running any other IMAP command. ImapFlow
    // serialises commands per connection, so calling messageFlagsAdd while a
    // fetch is still streaming stalls forever — the message is then never
    // marked Seen and is retried on every poll.
    const messages: Array<{ uid: number; source?: Buffer }> = [];
    for await (const message of client.fetch({ seen: false, since }, { source: true, uid: true }, { uid: true })) {
      if (messages.length >= MAX_PER_POLL) break;
      messages.push({ uid: message.uid, source: message.source });
    }

    for (const message of messages) {
      if (!message.source) {
        console.warn(`[imap] uid=${message.uid} → skipped (no source)`);
        continue;
      }

      let from: string | undefined;
      let subject = logSubject(null);
      try {
        const parsed = await simpleParser(message.source);
        from = parsed.from?.value?.[0]?.address?.trim().toLowerCase();
        subject = logSubject(parsed.subject);
        if (!from) {
          failed += 1;
          console.warn(`[imap] uid=${message.uid} subject=${subject} → skipped (no sender)`);
          continue;
        }

        const bodyText =
          parsed.text?.trim() ||
          (parsed.html ? htmlToText(String(parsed.html)) : "") ||
          "[no message body]";

        const attachments = await storeAttachments(parsed);
        const attachmentText = await pdfText(parsed);

        await ingestInboundMessage({
          channel: MessageChannel.EMAIL,
          fromAddress: from,
          subject: parsed.subject ?? null,
          bodyText,
          bodyHtml: parsed.html ? String(parsed.html) : null,
          receivedAt: parsed.date ?? new Date(),
          providerMessageId: parsed.messageId ?? "",
          attachments,
          replyToken: tokenFromAddresses(recipientAddresses(parsed)),
          attachmentText,
        });

        await client.messageFlagsAdd(message.uid, ["\\Seen"], { uid: true });
        processed += 1;
        console.log(`[imap] uid=${message.uid} from=${from} subject=${subject} → ingested`);
      } catch (error) {
        // Leave the message unseen so the next poll retries it. A permanently
        // bad message repeats in the log but never silently disappears.
        failed += 1;
        console.error(
          `[imap] uid=${message.uid} from=${from} subject=${subject} → failed`,
          error,
        );
      }
    }
  } catch (error) {
    console.error("[imap] poll failed", error);
    throw error;
  } finally {
    await client.logout().catch(() => undefined);
  }

  return { processed, failed };
}
