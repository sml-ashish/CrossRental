import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/database";
import { metaWhatsApp } from "../lib/metaWhatsApp";
import { formatInr } from "../lib/emailFormat";
import { TASK_STATE } from "./whatsappNav.service";
import { friendlyError, validateVendorCounter, type VendorCounterCheck } from "./whatsappSave.service";

/**
 * Shared counter card sender used by both the inbound router and the counter
 * revise chat. Keeping it here (instead of importing the bot service from the
 * chat service) avoids a circular module dependency and keeps every counter
 * prompt on the exact same DB validation + message format.
 */

async function setConversation(
  phone: string,
  data: { vendorId?: string | null; state?: string; context?: unknown },
) {
  // Bot replies never write `lastInboundAt` (only genuine inbound webhooks do).
  return prisma.whatsAppConversation.upsert({
    where: { phone },
    create: {
      phone,
      state: data.state ?? "IDLE",
      vendorId: data.vendorId ?? null,
      context: (data.context as any) ?? undefined,
    },
    update: {
      ...(data.vendorId !== undefined ? { vendorId: data.vendorId } : {}),
      ...(data.state !== undefined ? { state: data.state } : {}),
      ...(data.context !== undefined ? { context: data.context as any } : {}),
    },
  });
}

/**
 * One self-contained counter card: full crane name, rate, GST, mob/demob, total,
 * availability and terms in the same message as the three action buttons.
 * Button IDs bind the exact thread and counter `quotationId`.
 */
export async function sendCounterSummaryButtons(
  to: string,
  vendorId: string,
  validated: Extract<VendorCounterCheck, { ok: true }>,
): Promise<void> {
  const { thread, quote, craneLabel } = validated;
  const basis = quote.rateBasis === "PER_DAY" ? "per day" : "per month";
  const availableFrom = quote.availableFrom ? new Date(quote.availableFrom).toISOString().slice(0, 10) : null;
  const remarksRaw = (quote.message ?? quote.remarks ?? "").trim();
  const remarks = remarksRaw.length > 220 ? `${remarksRaw.slice(0, 217)}...` : remarksRaw;
  const deviationRaw = (quote.deviationText ?? "").trim();
  const deviation = deviationRaw.length > 160 ? `${deviationRaw.slice(0, 157)}...` : deviationRaw;

  let bodyText = [
    `SML sent a counter for ${craneLabel}`,
    `RFQ: ${thread.rfq.rfqNumber}`,
    `Rate: ${formatInr(Number(quote.rentalRate), 2)} ${basis}`,
    `GST: ${quote.taxBasis === "INCLUSIVE_OF_GST" ? "GST included" : "GST extra"}`,
    `Mobilisation: ${formatInr(Number(quote.mobilisationCharges ?? 0), 2)}`,
    `Demobilisation: ${formatInr(Number(quote.demobilisationCharges ?? 0), 2)}`,
    `Total: ${formatInr(Number(quote.totalQuotedValue), 2)}`,
    `Availability: ${quote.availabilityConfirmed ? "Confirmed" : "Not confirmed"}${availableFrom ? ` from ${availableFrom}` : ""}`,
    `Terms: ${quote.acceptsCommercialTerms ? "Accepted" : "Deviations"}${deviation ? ` (${deviation})` : ""}`,
    remarks ? `Remarks: ${remarks}` : "",
    "What would you like to do?",
  ].join("\n");
  if (bodyText.length > 1024) bodyText = bodyText.slice(0, 1021) + "...";

  await setConversation(to, {
    state: TASK_STATE.COUNTER_ACTIONS,
    context: {
      contextKind: "counter_actions",
      threadId: thread.id,
      quotationId: quote.id,
      rfqId: thread.rfqId,
      expiresAt: Number.MAX_SAFE_INTEGER,
    },
    vendorId,
  });

  await metaWhatsApp().sendButtons({
    to,
    bodyText,
    buttons: [
      { id: `counter_accept:${thread.id}:${quote.id}`, title: "Accept counter" },
      { id: `counter_revise:${thread.id}:${quote.id}`, title: "Revise quote" },
      { id: `counter_decline:${thread.id}:${quote.id}`, title: "Decline" },
    ],
  }).catch(async () => {
    const plainBody = bodyText.replace(/\n?What would you like to do\?$/, "");
    await metaWhatsApp().sendText({
      to,
      body: `${plainBody}\n\nReply 1 to Accept counter, 2 to Revise quote, 3 to Decline, or "menu".`,
    }).catch(() => null);
  });
}

/** DB-validates a counter and either shows its card or explains why it cannot be actioned. */
export async function openValidatedCounterCard(
  to: string,
  vendorId: string,
  threadId: string,
  quotationId?: string,
  extraNote?: string,
  cause?: unknown,
): Promise<void> {
  const check = await validateVendorCounter(threadId, vendorId, quotationId);
  await setConversation(to, { state: "IDLE", context: Prisma.DbNull, vendorId });

  if (!check.ok) {
    const body = extraNote ? `${check.reason} ${extraNote}` : check.reason;
    await metaWhatsApp().sendText({ to, body }).catch(() => null);
    if (!check.terminal) {
      const latest = await validateVendorCounter(threadId, vendorId);
      if (latest.ok) await sendCounterSummaryButtons(to, vendorId, latest);
    }
    return;
  }

  if (cause !== undefined) {
    const detail = friendlyError(cause, "Please try again.");
    await metaWhatsApp().sendText({
      to,
      body: `Could not complete that action: ${detail} The counter is still open — review it below.`,
    }).catch(() => null);
  }
  await sendCounterSummaryButtons(to, vendorId, check);
}
