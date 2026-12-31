import { randomUUID } from "crypto";
import { env } from "../config/env";
import { prisma } from "../lib/database";
import { metaWhatsApp, MetaWhatsAppError } from "../lib/metaWhatsApp";
import { recordAudit } from "./audit.service";
import {
  isWhatsAppConfigured,
  normaliseWhatsAppNumber,
  sendWhatsAppTemplate,
} from "./whatsapp.service";

/**
 * Vendor WhatsApp notifications (RFQ invite, counter, award, rejection, quote reminder).
 *
 * Every vendor notification still sends its email exactly as before. Alongside
 * email we also try WhatsApp when the deployment has WhatsApp enabled:
 * - Inside the contact's 24-hour customer-service window (since their last
 *   inbound message to us, tracked in `WhatsAppConversation.lastInboundAt`) we
 *   send a free-form message with reply buttons.
 * - Outside that window we send the approved template named in env, passing the
 *   routing payload on its quick-reply button 0 (`rfq:<rfqId>` or
 *   `counter:<threadId>`).
 *
 * A button tap (template quick reply or in-window reply button) arrives at the
 * webhook and is handled by whatsappBot.service.ts / whatsappNav.service.ts.
 *
 * A failed send is NEVER thrown back into the email/award/counter flow: it is
 * logged, recorded in `whatsapp_message_deliveries` (status "failed"), written
 * to the audit trail, and surfaced on the portal by RFQ detail and thread screens.
 */

export const WHATSAPP_SESSION_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Treat the window as closed 2 minutes early so Meta does not refuse at 23:59. */
const WINDOW_SAFETY_MARGIN_MS = 2 * 60 * 1000;

export type WhatsAppNoticeKind = "counter" | "award" | "rejected" | "reminder";

export const WHATSAPP_KIND_LABELS: Record<string, string> = {
  rfq_invite: "Invitation",
  counter: "Counter",
  award: "Award",
  rejected: "Offer status",
  reminder: "Reminder",
};

export function kindLabel(kind: string): string {
  return WHATSAPP_KIND_LABELS[kind] ?? kind;
}

/** WhatsApp/messages are enabled and the Cloud API client has token + phone id. */
function whatsappClientReady(): boolean {
  return env.whatsapp.provider === "meta" && metaWhatsApp().isConfigured;
}

/** True when `lastInboundAt` is recent enough for free-form session messages. */
export function isWhatsAppWindowOpen(
  lastInboundAt: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!lastInboundAt) return false;
  const lastMs = lastInboundAt instanceof Date ? lastInboundAt.getTime() : Date.parse(lastInboundAt);
  if (!Number.isFinite(lastMs)) return false;
  return now.getTime() - lastMs < WHATSAPP_SESSION_WINDOW_MS - WINDOW_SAFETY_MARGIN_MS;
}

/**
 * Meta rejects template body parameters containing newlines, tabs or runs of
 * spaces. Collapse all whitespace to single spaces and cap the length.
 */
function cleanParam(value: unknown, max = 300, fallback = "—"): string {
  const clean = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return fallback;
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/** Indian-grouped number without the currency symbol (templates say "INR {{n}}"). */
export function waAmount(value: number | string): string {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return cleanParam(value);
  return n.toLocaleString("en-IN", { maximumFractionDigits: n % 1 === 0 ? 0 : 2 });
}

function isOutsideWindowError(error: unknown): boolean {
  return (
    error instanceof MetaWhatsAppError &&
    (error.kind === "OUTSIDE_WINDOW" || error.metaCode === 131047)
  );
}

function errorText(error: unknown, fallback = "WhatsApp send failed"): string {
  return cleanParam(error instanceof Error ? error.message : String(error ?? ""), 500, fallback);
}

async function recordDeliveryRow(data: {
  messageId: string;
  kind: string;
  rfqId: string;
  vendorId: string;
  threadId: string | null;
  toPhone: string;
  status: string;
  error: string | null;
}): Promise<void> {
  await prisma.whatsAppMessageDelivery
    .create({ data })
    .catch((err) => console.error("[whatsapp] could not save delivery record", data.kind, err));
}

async function recordDeliveryFailure(input: {
  kind: string;
  rfqId: string;
  vendorId: string;
  threadId: string | null;
  toPhone: string;
  mode: "session" | "template";
  error: string;
}): Promise<void> {
  console.error(
    `[whatsapp] ${input.kind} notification failed (${input.mode}) rfq=${input.rfqId} thread=${input.threadId ?? "-"} phone=…${input.toPhone.slice(-4)}: ${input.error}`,
  );
  await recordDeliveryRow({
    messageId: `failed:${randomUUID()}`,
    kind: input.kind,
    rfqId: input.rfqId,
    vendorId: input.vendorId,
    threadId: input.threadId,
    toPhone: input.toPhone,
    status: "failed",
    error: input.error,
  });
  await recordAudit({
    entity: input.threadId ? "quote_thread" : "rfq",
    entityId: input.threadId ?? input.rfqId,
    action: "whatsapp.notification_failed",
    newValue: {
      kind: input.kind,
      mode: input.mode,
      toPhone: input.toPhone,
      error: input.error,
    },
  });
}

async function recordDeliverySuccess(input: {
  kind: string;
  rfqId: string;
  vendorId: string;
  threadId: string | null;
  toPhone: string;
  mode: "session" | "template";
  messageId: string;
}): Promise<void> {
  await recordDeliveryRow({
    messageId: input.messageId,
    kind: input.kind,
    rfqId: input.rfqId,
    vendorId: input.vendorId,
    threadId: input.threadId,
    toPhone: input.toPhone,
    status: "sent",
    error: null,
  });
  await recordAudit({
    entity: input.threadId ? "quote_thread" : "rfq",
    entityId: input.threadId ?? input.rfqId,
    action: "whatsapp.notification",
    newValue: { kind: input.kind, status: "sent", mode: input.mode, messageId: input.messageId, toPhone: input.toPhone },
  });
}

export interface VendorWhatsAppOutcome {
  /** False when nothing was attempted (WhatsApp disabled, opted out, or no phone). */
  attempted: boolean;
  sent: boolean;
  mode?: "session" | "template";
  error?: string | null;
}

interface SendNoticeInput {
  kind: WhatsAppNoticeKind;
  vendorId: string;
  rfqId: string;
  threadId?: string | null;
  to: string;
  insideText: string;
  insideButton: { id: string; title: string };
  templateName: string;
  bodyParams: string[];
  /** Quick-reply button payload at index 0 (e.g. `rfq:<id>`, `counter:<threadId>:<quotationId>`). */
  payload: string;
}

/**
 * Sends one proactive WhatsApp notice to one phone number. Never throws: email
 * delivery and business transactions must never depend on WhatsApp succeeding.
 */
export async function sendVendorWhatsAppNotice(input: SendNoticeInput): Promise<VendorWhatsAppOutcome> {
  if (!whatsappClientReady()) return { attempted: false, sent: false };

  const to = normaliseWhatsAppNumber(input.to);
  if (!to) return { attempted: false, sent: false };

  let mode: "session" | "template" = "template";
  try {
    const convo = await prisma.whatsAppConversation.findUnique({
      where: { phone: to },
      select: { lastInboundAt: true, optedOutAt: true },
    });
    if (convo?.optedOutAt) {
      console.info(`[whatsapp] ${input.kind} skipped: …${to.slice(-4)} opted out`);
      return { attempted: false, sent: false };
    }

    mode = isWhatsAppWindowOpen(convo?.lastInboundAt) ? "session" : "template";
    const sendSession = () =>
      metaWhatsApp().sendButtons({
        to,
        bodyText: input.insideText.slice(0, 1024),
        buttons: [input.insideButton],
      });
    const sendTemplate = () =>
      metaWhatsApp().sendTemplate({
        to,
        templateName: input.templateName,
        languageCode: env.whatsapp.templateLanguage,
        bodyParams: input.bodyParams.map((p) => cleanParam(p)),
        buttonParams: [{ subType: "quick_reply", index: 0, payload: input.payload }],
      });

    let messageId: string;
    if (mode === "session") {
      try {
        messageId = await sendSession();
      } catch (err) {
        // Clock skew or an untracked window close: Meta answered 131047, so send
        // the approved template straight away rather than failing the notice.
        if (!isOutsideWindowError(err)) throw err;
        console.warn(`[whatsapp] ${input.kind} hit 131047 despite open window; sending template`);
        mode = "template";
        messageId = await sendTemplate();
      }
    } else {
      messageId = await sendTemplate();
    }

    await recordDeliverySuccess({
      kind: input.kind,
      rfqId: input.rfqId,
      vendorId: input.vendorId,
      threadId: input.threadId ?? null,
      toPhone: to,
      mode,
      messageId,
    });
    return { attempted: true, sent: true, mode };
  } catch (err) {
    const message = errorText(err);
    await recordDeliveryFailure({
      kind: input.kind,
      rfqId: input.rfqId,
      vendorId: input.vendorId,
      threadId: input.threadId ?? null,
      toPhone: to,
      mode,
      error: message,
    });
    return { attempted: true, sent: false, mode, error: message };
  }
}

// ---------------------------------------------------------------------------
// RFQ invitation (uses the existing WHATSAPP_TEMPLATE_NAME + optional Flow button
// outside the window; a free-form message with a `rfq:<id>` button inside it).
// ---------------------------------------------------------------------------

export interface InviteWhatsAppInput {
  vendorId: string;
  rfqId: string;
  to: string;
  vendorName: string;
  rfqNumber: string;
  itemReference: string;
  requirementDetails: string;
  smlContact: string;
  portalUrl: string;
}

export interface InviteWhatsAppResult {
  status: "sent" | "failed" | "skipped";
  mode?: "session" | "template";
  error?: string | null;
}

export async function sendInviteWhatsApp(input: InviteWhatsAppInput): Promise<InviteWhatsAppResult> {
  // Matches the existing channel semantics: disabled WhatsApp is skipped, not a failure.
  if (!isWhatsAppConfigured() || !whatsappClientReady()) return { status: "skipped" };
  const to = normaliseWhatsAppNumber(input.to);
  if (!to) return { status: "skipped" };

  let mode: "session" | "template" = "template";
  try {
    const convo = await prisma.whatsAppConversation.findUnique({
      where: { phone: to },
      select: { lastInboundAt: true, optedOutAt: true },
    });
    if (convo?.optedOutAt) {
      console.info(`[whatsapp] invite skipped: …${to.slice(-4)} opted out`);
      return { status: "skipped" };
    }

    mode = isWhatsAppWindowOpen(convo?.lastInboundAt) ? "session" : "template";
    if (mode === "session") {
      const payload = `rfq:${input.rfqId}`;
      const header = `Dear ${input.vendorName}, SML invites you to quote for RFQ ${input.rfqNumber} (${input.itemReference}).`;
      const footer =
        `\n\nSML contact: ${input.smlContact}` +
        `\nFull requirement: ${input.portalUrl}` +
        `\n\nTap View RFQ to quote on WhatsApp, or reply with your rates.`;
      const budget = Math.max(120, 1000 - header.length - footer.length - 4);
      const details = cleanParam(input.requirementDetails, budget, "See portal");
      const bodyText = `${header}\n\n${details}${footer}`;
      try {
        const messageId = await metaWhatsApp().sendButtons({
          to,
          bodyText: bodyText.slice(0, 1024),
          buttons: [{ id: payload, title: "View RFQ" }],
        });
        await recordDeliverySuccess({
          kind: "rfq_invite",
          rfqId: input.rfqId,
          vendorId: input.vendorId,
          threadId: null,
          toPhone: to,
          mode: "session",
          messageId,
        });
        return { status: "sent", mode: "session" };
      } catch (err) {
        if (!isOutsideWindowError(err)) throw err;
        console.warn("[whatsapp] invite hit 131047 despite open window; sending template");
        mode = "template";
      }
    }

    // Outside the 24-hour window: approved RFQ template with optional Flow button.
    let flowToken: string | undefined;
    let flowCraneList: Array<{ id: string; title: string; description?: string }> | undefined;
    try {
      const { buildQuoteFlowCraneList } = await import("./whatsappFlow.service");
      const built = await buildQuoteFlowCraneList({ vendorId: input.vendorId, phone: to, rfqId: input.rfqId });
      flowToken = built?.token;
      flowCraneList = built?.craneList;
    } catch (e) {
      console.error("[whatsapp] invite flow token/list failed", e);
    }

    const attempt = await sendWhatsAppTemplate({
      to,
      vendorName: input.vendorName,
      rfqNumber: input.rfqNumber,
      itemReference: input.itemReference,
      requirementDetails: input.requirementDetails,
      smlContact: input.smlContact,
      portalUrl: input.portalUrl,
      flowToken,
      flowCraneList,
    });
    if (attempt.sent && attempt.messageId) {
      await recordDeliverySuccess({
        kind: "rfq_invite",
        rfqId: input.rfqId,
        vendorId: input.vendorId,
        threadId: null,
        toPhone: to,
        mode: "template",
        messageId: attempt.messageId,
      });
      return { status: "sent", mode: "template" };
    }
    const error = attempt.error ?? "send failed";
    await recordDeliveryFailure({
      kind: "rfq_invite",
      rfqId: input.rfqId,
      vendorId: input.vendorId,
      threadId: null,
      toPhone: to,
      mode: "template",
      error,
    });
    return { status: "failed", mode: "template", error };
  } catch (err) {
    const error = errorText(err);
    await recordDeliveryFailure({
      kind: "rfq_invite",
      rfqId: input.rfqId,
      vendorId: input.vendorId,
      threadId: null,
      toPhone: to,
      mode,
      error,
    });
    return { status: "failed", mode, error };
  }
}

// ---------------------------------------------------------------------------
// Proactive vendor notices
// ---------------------------------------------------------------------------

/**
 * The phone a vendor's RFQ notifications go to: the RFQ recipient's first stored
 * WhatsApp number (same convention as dispatch), falling back to the primary
 * contact's mobile when no recipient row or number was stored.
 */
async function phoneForVendor(vendorId: string, rfqId: string): Promise<string | null> {
  const recipient = await prisma.rfqVendorRecipient.findUnique({
    where: { rfqId_vendorId: { rfqId, vendorId } },
    select: { whatsappPhones: true },
  });
  for (const raw of recipient?.whatsappPhones ?? []) {
    const normalised = normaliseWhatsAppNumber(raw);
    if (normalised) return normalised;
  }
  const contact = await prisma.vendorContact.findFirst({
    where: { vendorId, isPrimary: true },
    select: { mobile: true },
    orderBy: { createdAt: "asc" },
  });
  return contact ? normaliseWhatsAppNumber(contact.mobile) : null;
}

async function sendToFirstPhone(
  vendorId: string,
  rfqId: string,
  build: (to: string) => Omit<SendNoticeInput, "vendorId" | "rfqId" | "to">,
): Promise<VendorWhatsAppOutcome> {
  try {
    if (!whatsappClientReady()) return { attempted: false, sent: false };
    const to = await phoneForVendor(vendorId, rfqId);
    if (!to) return { attempted: false, sent: false };
    return await sendVendorWhatsAppNotice({ ...build(to), vendorId, rfqId, to });
  } catch (err) {
    console.error("[whatsapp] notification setup failed", err);
    return { attempted: false, sent: false };
  }
}

export interface CounterWhatsAppNotice {
  vendorId: string;
  rfqId: string;
  threadId: string;
  /** Counter offer (`Quotation.id`) this notice is about. */
  quotationId?: string | null;
  vendorName: string;
  rfqNumber: string;
  craneLabel: string;
  /** Formatted amount without currency symbol, e.g. "90,000" (use `waAmount`). */
  amountText: string;
  /** Rate / GST / terms summary shown alongside the button in session messages. */
  termsSummary?: string | null;
  remarks?: string | null;
}

/** Button payload for counter notices: `counter:<threadId>:<quotationId>`. */
export function counterNoticePayload(n: { threadId: string; quotationId?: string | null }): string {
  return n.quotationId ? `counter:${n.threadId}:${n.quotationId}` : `counter:${n.threadId}`;
}

/** Pure notice content for an SML counter (session button id + template quick-reply payload). */
export function counterNoticeContent(n: CounterWhatsAppNotice) {
  const payload = counterNoticePayload(n);
  const remarks = n.remarks?.trim() || "—";
  const termsLine = n.termsSummary?.trim() ? `\nTerms: ${n.termsSummary.trim()}` : "";
  return {
    kind: "counter" as const,
    threadId: n.threadId,
    insideText:
      `Hi ${n.vendorName}, SML has sent a counter for RFQ ${n.rfqNumber}.\n\n` +
      `Crane: ${n.craneLabel}\n` +
      `Counter total: INR ${n.amountText}${termsLine}\n` +
      `Remarks: ${remarks}\n\n` +
      `Tap View counter below to accept, revise your quote or decline.`,
    insideButton: { id: payload, title: "View counter" },
    templateName: env.whatsapp.templateCounter,
    bodyParams: [n.vendorName, n.rfqNumber, n.craneLabel, n.amountText, remarks],
    payload,
  };
}

export function notifyCounterWhatsApp(n: CounterWhatsAppNotice): Promise<VendorWhatsAppOutcome> {
  return sendToFirstPhone(n.vendorId, n.rfqId, () => counterNoticeContent(n));
}

export interface AwardWhatsAppNotice {
  vendorId: string;
  rfqId: string;
  threadId?: string | null;
  vendorName: string;
  rfqNumber: string;
  craneLabel: string;
  periodText: string;
  amountText: string;
}

export function notifyAwardWhatsApp(n: AwardWhatsAppNotice): Promise<VendorWhatsAppOutcome> {
  const payload = `rfq:${n.rfqId}`;
  return sendToFirstPhone(n.vendorId, n.rfqId, () => ({
    kind: "award",
    threadId: n.threadId ?? null,
    insideText:
      `Hi ${n.vendorName}, congratulations! SML has accepted your quotation for RFQ ${n.rfqNumber}.\n\n` +
      `Crane: ${n.craneLabel}\n` +
      `Reservation period: ${n.periodText}\n` +
      `Agreed value: INR ${n.amountText}\n\n` +
      `Our team will contact you regarding mobilisation. Tap View RFQ below for details.`,
    insideButton: { id: payload, title: "View RFQ" },
    templateName: env.whatsapp.templateAward,
    bodyParams: [n.vendorName, n.rfqNumber, n.craneLabel, n.periodText, n.amountText],
    payload,
  }));
}

export interface RejectionWhatsAppNotice {
  vendorId: string;
  rfqId: string;
  threadId?: string | null;
  vendorName: string;
  rfqNumber: string;
  craneLabel: string;
  reason?: string | null;
}

export function notifyRejectionWhatsApp(n: RejectionWhatsAppNotice): Promise<VendorWhatsAppOutcome> {
  const payload = `rfq:${n.rfqId}`;
  const remarks = n.reason?.trim() || "—";
  return sendToFirstPhone(n.vendorId, n.rfqId, () => ({
    kind: "rejected",
    threadId: n.threadId ?? null,
    insideText:
      `Hi ${n.vendorName}, thank you for your quotation for RFQ ${n.rfqNumber} (${n.craneLabel}).\n\n` +
      `Your offer has not been taken forward for this requirement.\n` +
      `Remarks: ${remarks}\n\n` +
      `We appreciate your participation and look forward to future requirements.`,
    insideButton: { id: payload, title: "View RFQ" },
    templateName: env.whatsapp.templateRejected,
    bodyParams: [n.vendorName, n.rfqNumber, n.craneLabel, remarks],
    payload,
  }));
}

export interface ReminderWhatsAppNotice {
  vendorId: string;
  rfqId: string;
  vendorName: string;
  rfqNumber: string;
  /** Short human-readable summary of cranes still awaiting a quote. */
  craneSummary: string;
}

export function notifyQuoteReminderWhatsApp(n: ReminderWhatsAppNotice): Promise<VendorWhatsAppOutcome> {
  const payload = `rfq:${n.rfqId}`;
  return sendToFirstPhone(n.vendorId, n.rfqId, () => ({
    kind: "reminder",
    threadId: null,
    insideText:
      `Hi ${n.vendorName}, a reminder from Sanghvi Movers Ltd.: we are still awaiting your quotation for RFQ ${n.rfqNumber}.\n\n` +
      `Cranes awaiting quote: ${n.craneSummary}\n\n` +
      `Tap View RFQ below to submit your quotation on WhatsApp.`,
    insideButton: { id: payload, title: "View RFQ" },
    templateName: env.whatsapp.templateReminder,
    bodyParams: [n.vendorName, n.rfqNumber, n.craneSummary],
    payload,
  }));
}

// ---------------------------------------------------------------------------
// Portal status helpers (latest attempt per scope — a later success clears an
// earlier failure rather than leaving a stale warning on screen).
// ---------------------------------------------------------------------------

export interface WhatsAppFailureView {
  kind: string;
  label: string;
  error: string | null;
  updatedAt: string;
}

const NOTICE_KINDS: WhatsAppNoticeKind[] = ["counter", "award", "rejected", "reminder"];

/**
 * For each thread in `threadIds`, returns a failure view only when its most
 * recent proactive WhatsApp notification attempt failed. Keyed by threadId.
 */
export async function latestThreadWhatsAppFailures(
  threadIds: string[],
): Promise<Map<string, WhatsAppFailureView>> {
  const result = new Map<string, WhatsAppFailureView>();
  if (threadIds.length === 0) return result;
  const rows = await prisma.whatsAppMessageDelivery
    .findMany({
      where: { threadId: { in: threadIds }, kind: { in: NOTICE_KINDS } },
      orderBy: { createdAt: "desc" },
      select: { threadId: true, kind: true, status: true, error: true, updatedAt: true },
    })
    .catch(() => []);
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.threadId || seen.has(row.threadId)) continue;
    seen.add(row.threadId);
    if (row.status === "failed") {
      result.set(row.threadId, {
        kind: row.kind,
        label: kindLabel(row.kind),
        error: row.error,
        updatedAt: row.updatedAt.toISOString(),
      });
    }
  }
  return result;
}

/**
 * For each vendor in `vendorIds` on one RFQ, returns one entry per notification
 * kind (`counter`, `award`, `rejected`, `reminder`) whose latest attempt failed.
 * Used for vendor-level badges on the RFQ detail screen.
 */
export async function latestVendorRfqWhatsAppFailures(
  rfqId: string,
  vendorIds: string[],
): Promise<Map<string, Array<WhatsAppFailureView & { toPhone: string }>>> {
  const result = new Map<string, Array<WhatsAppFailureView & { toPhone: string }>>();
  if (vendorIds.length === 0) return result;
  const rows = await prisma.whatsAppMessageDelivery
    .findMany({
      where: {
        rfqId,
        vendorId: { in: vendorIds },
        kind: { in: NOTICE_KINDS },
      },
      orderBy: { createdAt: "desc" },
      select: { vendorId: true, kind: true, status: true, error: true, toPhone: true, updatedAt: true },
    })
    .catch(() => []);

  const seenByVendor = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!row.vendorId) continue;
    let seen = seenByVendor.get(row.vendorId);
    if (!seen) {
      seen = new Set();
      seenByVendor.set(row.vendorId, seen);
    }
    if (seen.has(row.kind)) continue;
    seen.add(row.kind);
    if (row.status !== "failed") continue;
    const list = result.get(row.vendorId) ?? [];
    list.push({
      kind: row.kind,
      label: kindLabel(row.kind),
      error: row.error,
      toPhone: row.toPhone,
      updatedAt: row.updatedAt.toISOString(),
    });
    result.set(row.vendorId, list);
  }
  return result;
}
