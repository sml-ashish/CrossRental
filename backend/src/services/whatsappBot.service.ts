import { prisma } from "../lib/database";
import { recordAudit } from "./audit.service";
import { normaliseWhatsAppNumber } from "./whatsapp.service";
import { metaWhatsApp } from "../lib/metaWhatsApp";
import { env } from "../config/env";
import { VENDOR_SELECTABLE_STATUSES, CRANE_STATUS_LABELS, needsAvailableFrom } from "../lib/craneStatus";
import { OnboardingStatus } from "../generated/prisma/client";
import type { ParsedWhatsAppMessage, ParsedWhatsAppStatus } from "./whatsapp.service";
import { issueFlowToken, consumeFlowToken, flowConfigured, buildQuoteFlowCraneList } from "./whatsappFlow.service";
import { createCrane, updateCrane } from "./crane.service";
import { storage } from "../lib/storage";
import { validateUpload } from "../middleware/upload";
import { ensureThreadForCrane, previewOffer, appendOffer } from "./thread.service";
import { calculateTotal } from "../validation/quotationFields";
import { getSettings } from "../utils/settings";
import {
  CHAT_STATE,
  MENU_ID,
  type ChatContext,
  startAddCraneChat,
  startQuoteChat,
  handleChatFlowReply,
  promptAfterCraneSaved,
  promptForLoadChart,
} from "./whatsappChat.service";

type BotResult = { handled: boolean; reply?: string };

function digits(value: string): string {
  return value.replace(/\D/g, "");
}
function lastTen(value: string): string {
  return digits(value).slice(-10);
}

async function findIdentity(from: string) {
  const phone = normaliseWhatsAppNumber(from) ?? digits(from);
  const tail = lastTen(phone);
  // active vendor contacts whose mobile matches sender
  const contacts = await prisma.vendorContact.findMany({
    where: { mobile: { not: "" } },
    select: {
      id: true,
      name: true,
      mobile: true,
      isPrimary: true,
      vendorId: true,
      vendor: { select: { id: true, name: true, onboardingStatus: true } },
    },
  });
  const matched = contacts.filter((c) => lastTen(c.mobile) === tail);
  const vendorIds = [...new Set(matched.map((c) => c.vendorId))];
  if (vendorIds.length !== 1) return { kind: "none" as const, phone };
  const vendor = matched[0]!.vendor;
  const contact = matched.find((c) => c.isPrimary) ?? matched[0]!;
  // actor = primary/oldest active vendor_user for that vendor
  const user = await prisma.user.findFirst({
    where: { vendorId: vendor.id, role: "vendor_user", isActive: true },
    orderBy: [{ createdAt: "asc" }],
    select: { id: true, email: true, fullName: true, role: true, vendorId: true },
  });
  return { kind: "ok" as const, phone, vendor, contact, user, ambiguous: false };
}

async function getConversation(phone: string) {
  return prisma.whatsAppConversation.upsert({
    where: { phone },
    create: { phone, state: "IDLE" },
    update: {},
  });
}

async function setConversation(phone: string, data: { vendorId?: string | null; contactId?: string | null; userId?: string | null; state?: string; context?: unknown; optedOutAt?: Date | null; lastInboundAt?: Date }) {
  return prisma.whatsAppConversation.upsert({
    where: { phone },
    create: { phone, state: data.state ?? "IDLE", vendorId: data.vendorId ?? null, contactId: data.contactId ?? null, userId: data.userId ?? null, context: (data.context as any) ?? undefined, optedOutAt: data.optedOutAt ?? null, lastInboundAt: data.lastInboundAt ?? new Date() },
    update: { ...(data.vendorId !== undefined ? { vendorId: data.vendorId } : {}), ...(data.contactId !== undefined ? { contactId: data.contactId } : {}), ...(data.userId !== undefined ? { userId: data.userId } : {}), ...(data.state !== undefined ? { state: data.state } : {}), ...(data.context !== undefined ? { context: data.context as any } : {}), ...(data.optedOutAt !== undefined ? { optedOutAt: data.optedOutAt } : {}), lastInboundAt: data.lastInboundAt ?? new Date() },
  });
}

function isStop(text: string) {
  return /^(stop|unsubscribe)$/i.test(text.trim());
}
function isMenu(text: string) {
  return /^(hi|hello|hey|menu|start|cancel)$/i.test(text.trim());
}

async function sendMenu(to: string, name: string, openCount: number) {
  const body = `Hi ${name}. You have ${openCount} open RFQ${openCount === 1 ? "" : "s"}.\n\nChoose an option:`;
  try {
    await metaWhatsApp().sendButtons({
      to,
      bodyText: body,
      buttons: [
        { id: MENU_ID.RFQS, title: "My RFQs" },
        { id: MENU_ID.CRANES, title: "My cranes" },
        { id: MENU_ID.ADD_CRANE, title: "Add crane" },
      ],
    });
  } catch {
    await metaWhatsApp().sendText({ to, body: `${body}\n1. My RFQs\n2. My cranes\n3. Add crane\nReply with 1, 2, 3 or "menu".` });
  }
}

async function countOpenRfqs(vendorId: string): Promise<number> {
  return prisma.rfq.count({ where: { recipients: { some: { vendorId } }, status: { in: ["OPEN"] } } as any });
}

async function sendAddCraneFlow(to: string, vendorId: string, name: string, context: any = {}) {
  const flowId = env.whatsapp.addCraneFlowId;
  if (!flowConfigured("add_crane") || !flowId) {
    await startAddCraneChat({ to, vendorId, contactName: name, context, flowError: "Add crane Flow is not configured" });
    return;
  }
  const { token } = await issueFlowToken({ vendorId, phone: to, purpose: "add_crane", rfqId: context.rfqId ?? null });
  const { sendWhatsAppFlow } = await import("./whatsapp.service");
  const result = await sendWhatsAppFlow({
    to,
    flowId,
    ctaText: "Add crane",
    bodyText: `Hi ${name}, please fill the crane details form. After submit, I will ask for location pin and load chart in chat (optional).`,
    flowToken: token,
    flowActionPayload: { screen: "ADD_CRANE" },
  });
  if (!result.sent) {
    // Meta can refuse a Flow send (e.g. 139000 before business verification or
    // for a non-tester number). Keep the Flow first, but finish in chat.
    console.warn("[whatsapp] add crane Flow failed, falling back to chat:", result.error);
    await startAddCraneChat({ to, vendorId, contactName: name, context, flowError: result.error });
    return;
  }
  await setConversation(to, { state: "ADD_CRANE_FLOW", context, vendorId, lastInboundAt: new Date() });
}

const STATUS_ALIASES: Record<string, string> = {
  AVAILABLE: "AVAILABLE",
  NOT_AVAILABLE: "NOT_AVAILABLE",
  UNAVAILABLE: "NOT_AVAILABLE",
  RESERVED: "RESERVED",
  BOOKED: "RESERVED",
  UNDER_MAINTENANCE: "UNDER_MAINTENANCE",
  MAINTENANCE: "UNDER_MAINTENANCE",
  MOBILIZATION_IN_PROGRESS: "MOBILIZATION_IN_PROGRESS",
  MOBILIZING: "MOBILIZATION_IN_PROGRESS",
  ON_RENT: "ON_RENT",
  ON_HIRE: "ON_RENT",
  DEMOBILIZATION_IN_PROGRESS: "DEMOBILIZATION_IN_PROGRESS",
  DEMOBILIZING: "DEMOBILIZATION_IN_PROGRESS",
};

/**
 * Applies a chat-driven crane edit through the portal's own `updateCrane`
 * service so validation, geocoding, statusUpdatedAt and audit stay in one place.
 */
async function updateCraneFromWhatsApp(
  crane: any,
  actor: any,
  patch: {
    currentStatus?: string;
    availableFrom?: string | Date | null;
    latitude?: number;
    longitude?: number;
    currentLocation?: string;
    stateCode?: string;
    pincode?: string | null;
  },
) {
  const numberOrUndefined = (value: unknown) =>
    value === null || value === undefined ? undefined : Number(value);
  return updateCrane(
    crane.id,
    {
      typeOfCraneCode: crane.typeOfCraneCode,
      capacityT: Number(crane.capacityT),
      currentLocation: patch.currentLocation ?? crane.currentLocation,
      stateCode: patch.stateCode ?? crane.stateCode,
      make: crane.make,
      model: crane.model,
      yom: crane.yom,
      mainBoomM: numberOrUndefined(crane.mainBoomM),
      fixedJibM: numberOrUndefined(crane.fixedJibM),
      luffingJibM: numberOrUndefined(crane.luffingJibM),
      windJibM: numberOrUndefined(crane.windJibM),
      serialRegistrationNo: crane.serialRegistrationNo,
      pincode: patch.pincode !== undefined ? patch.pincode : (crane.pincode ?? null),
      latitude: patch.latitude ?? undefined,
      longitude: patch.longitude ?? undefined,
      currentStatus: (patch.currentStatus ?? crane.currentStatus) as any,
      availableFrom:
        patch.availableFrom !== undefined
          ? patch.availableFrom
          : (crane.availableFrom ?? undefined),
      isDeployed: Boolean(crane.isDeployed),
    },
    actor,
  );
}

async function handleMenuAction(to: string, action: string, vendorId: string, name: string): Promise<void> {
  if (action === MENU_ID.RFQS || action === "1") {
    const rfqs = await prisma.rfq.findMany({ where: { recipients: { some: { vendorId } }, status: "OPEN" } as any, select: { id: true, rfqNumber: true, siteLocation: true, requiredStartDate: true, durationValue: true, durationUnit: true, craneType: true, craneTypeRef: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 10 });
    if (rfqs.length === 0) { await metaWhatsApp().sendText({ to, body: "You have no open RFQs right now. Reply \"menu\" for options." }); return; }
    const lines = rfqs.map((r: any, i: number) => `${i + 1}. ${r.rfqNumber} · ${r.siteLocation} · ${r.craneTypeRef.name} · start ${r.requiredStartDate.toISOString().slice(0, 10)}`);
    await setConversation(to, { state: "MY_RFQS_LIST", context: { rfqIds: rfqs.map((r:any)=>r.id) }, lastInboundAt: new Date() });
    await metaWhatsApp().sendText({ to, body: `Open RFQs:\n${lines.join("\n")}\n\nReply with the RFQ number (1-${rfqs.length}) to view options, or "menu".` });
    return;
  }
  if (action === MENU_ID.CRANES || action === "2") {
    const cranes = await prisma.crane.findMany({ where: { vendorId }, select: { id: true, craneCode: true, make: true, model: true, capacityT: true, currentStatus: true }, orderBy: { createdAt: "desc" }, take: 10 });
    if (cranes.length === 0) { await metaWhatsApp().sendText({ to, body: "No cranes found. Reply \"menu\" then Add crane to add one." }); return; }
    const lines = cranes.map((c: any, i: number) => `${i + 1}. ${c.craneCode ?? "Crane"} · ${c.make} ${c.model} · ${c.capacityT}T · ${c.currentStatus}`);
    await setConversation(to, { state: "MY_CRANES_LIST", context: { craneIds: cranes.map((c:any)=>c.id) }, lastInboundAt: new Date() });
    await metaWhatsApp().sendText({ to, body: `Your cranes:\n${lines.join("\n")}\n\nReply with crane number (1-${cranes.length}) to update, or "menu".` });
    return;
  }
  if (action === MENU_ID.ADD_CRANE || action === "3" || action === MENU_ID.ADD_ANOTHER) {
    await setConversation(to, { state: "ADD_CRANE_FLOW", context: {}, vendorId, lastInboundAt: new Date() });
    await sendAddCraneFlow(to, vendorId, name, {});
    return;
  }
  if (action === MENU_ID.MAIN_MENU) {
    await setConversation(to, { state: "IDLE", context: null, vendorId, lastInboundAt: new Date() });
    await sendMenu(to, name, await countOpenRfqs(vendorId));
    return;
  }
  await sendMenu(to, name, await countOpenRfqs(vendorId));
}

export async function handleInboundMessage(message: ParsedWhatsAppMessage): Promise<void> {
  const from = normaliseWhatsAppNumber(message.from) ?? digits(message.from);
  const text = (message.text || message.interactiveTitle || "").trim();
  const interactiveId = message.interactiveId ?? "";
  let effectiveId = interactiveId;

  // dedupe
  const eventKey = { providerMessageId: message.providerMessageId, kind: message.kind };
  const exists = await prisma.whatsAppWebhookEvent.findUnique({ where: { providerMessageId_kind: eventKey } }).catch(() => null);
  if (exists) return;
  await prisma.whatsAppWebhookEvent.create({ data: { providerMessageId: message.providerMessageId, kind: message.kind, phone: from, payload: message as any } }).catch(() => null);

  const convo = await getConversation(from);
  if (convo.optedOutAt && !isStop(text)) {
    // opted out: ignore silently (SML can see opt-out record)
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  if (isStop(text)) {
    await setConversation(from, { state: "OPTED_OUT", optedOutAt: new Date(), context: null, lastInboundAt: new Date() });
    await recordAudit({ action: "whatsapp.opt_out", entity: "vendor_contact", entityId: from, actor: { id: "whatsapp-bot", email: "whatsapp@system", role: "admin_user", vendorId: null } as any, newValue: { phone: from, optedOutAt: new Date().toISOString() } as any }).catch(() => null);
    await metaWhatsApp().sendText({ to: from, body: "You have been opted out of WhatsApp messages from SML. Reply START to resume." }).catch(() => null);
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  const identity = await findIdentity(from);
  if (identity.kind !== "ok") {
    await metaWhatsApp().sendText({ to: from, body: "This number is not registered with SML Crane Portal. Please contact SML or register on the portal to continue." }).catch(() => null);
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  const { vendor, contact, user } = identity;
  await setConversation(from, { vendorId: vendor.id, contactId: contact.id, userId: user?.id ?? null, lastInboundAt: new Date() });

  if (vendor.onboardingStatus === "CORRECTION_REQUESTED") {
    await metaWhatsApp().sendText({ to: from, body: `Hi ${contact.name}. Your registration needs correction. Please open the SML portal to update and resubmit: ${env.appUrl}` }).catch(() => null);
    return;
  }
  if (vendor.onboardingStatus !== OnboardingStatus.APPROVED) {
    await metaWhatsApp().sendText({ to: from, body: `Hi ${contact.name}. Your registration is under review. We will message you once it is approved.` }).catch(() => null);
    return;
  }
  if (!user) {
    await metaWhatsApp().sendText({ to: from, body: "No active portal user was found for this vendor account. Please contact SML." }).catch(() => null);
    return;
  }

  // menu/cancel/reset
  if (isMenu(text) || interactiveId === "" && /^(1|2|3)$/.test(text) === false && convo.state !== "IDLE" && isMenu(text)) {
    // handled below
  }
  if (isMenu(text)) {
    await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
    if (convo.state === "IDLE" && env.whatsapp.flowMessageMode === "draft") {
      // Draft Flow testing: greeting ("hi"/"hello"/"menu") sends the draft
      // Add crane Flow as an interactive message (no RFQ template required).
      if (env.whatsapp.addCraneFlowId) {
        await sendAddCraneFlow(from, vendor.id, contact.name);
      } else {
        await metaWhatsApp().sendText({ to: from, body: "Draft Flow mode is on, but WHATSAPP_ADD_CRANE_FLOW_ID is not set. Set it to your draft Flow ID and restart the backend." }).catch(() => null);
        await sendMenu(from, contact.name, await countOpenRfqs(vendor.id));
      }
    } else {
      await sendMenu(from, contact.name, await countOpenRfqs(vendor.id));
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // Chat fallback wizard (started when a Flow send fails). "cancel"/"menu"
  // are already handled by isMenu above, so this branch owns all other replies.
  if (convo.state === CHAT_STATE) {
    await handleChatFlowReply({
      to: from,
      message,
      context: (convo.context ?? {}) as unknown as ChatContext,
      vendorId: vendor.id,
      contactName: contact.name,
      user,
    });
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // menu actions
  if ([MENU_ID.RFQS, MENU_ID.CRANES, MENU_ID.ADD_CRANE, "1", "2", "3"].includes(interactiveId || text)) {
    await handleMenuAction(from, interactiveId || text, vendor.id, contact.name);
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // My cranes list selection (Phase 4)
  if (convo.state === "MY_CRANES_LIST") {
    const idx = Number(text.trim()) - 1;
    const ids = ((convo.context as any)?.craneIds ?? []) as string[];
    const craneId = ids[idx];
    if (!craneId) {
      await metaWhatsApp().sendText({ to: from, body: `Reply with a crane number (1-${ids.length}) or "menu".` }).catch(() => null);
    } else {
      await setConversation(from, { state: "MY_CRANE_ACTION", context: { craneId }, vendorId: vendor.id, lastInboundAt: new Date() });
      await metaWhatsApp().sendButtons({ to: from, bodyText: "What do you want to update?", buttons: [{ id: "crane_status", title: "Update status" }, { id: "crane_location", title: "Update location" }, { id: MENU_ID.MAIN_MENU, title: "Main menu" }] }).catch(async () => {
        await metaWhatsApp().sendText({ to: from, body: "Reply 1 to Update status, 2 to Update location, or menu." }).catch(() => null);
      });
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }
  if (convo.state === "MY_CRANE_ACTION") {
    const craneId = String((convo.context as any)?.craneId ?? "");
    const choice = interactiveId || text.trim();
    if (choice === "crane_status" || choice === "1") {
      await setConversation(from, { state: "MY_CRANE_STATUS", context: { craneId }, vendorId: vendor.id, lastInboundAt: new Date() });
      await metaWhatsApp().sendText({ to: from, body: "Reply with status: AVAILABLE, ON_HIRE, IN_TRANSIT, BREAKDOWN, MAINTENANCE, or UNAVAILABLE (with optional note after space)." }).catch(() => null);
    } else if (choice === "crane_location" || choice === "2") {
      await setConversation(from, { state: "MY_CRANE_LOCATION", context: { craneId }, vendorId: vendor.id, lastInboundAt: new Date() });
      await metaWhatsApp().sendText({ to: from, body: "Send the new location pin now (WhatsApp location). Or reply \"cancel\" for menu." }).catch(() => null);
    } else {
      await sendMenu(from, contact.name, await countOpenRfqs(vendor.id));
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }
  if (convo.state === "MY_CRANE_STATUS") {
    const craneId = String((convo.context as any)?.craneId ?? "");
    const [statusRaw, dateRaw] = text.trim().split(/\s+/);
    const status = STATUS_ALIASES[(statusRaw ?? "").toUpperCase()];
    if (!status || !VENDOR_SELECTABLE_STATUSES.includes(status as any)) {
      await metaWhatsApp().sendText({ to: from, body: `Reply with a status: ${VENDOR_SELECTABLE_STATUSES.join(", ")} (add YYYY-MM-DD for Booked, On hire or Under maintenance). Or "menu".` }).catch(() => null);
    } else {
      try {
        const crane = await prisma.crane.findFirst({ where: { id: craneId, vendorId: vendor.id } as any });
        if (!crane) throw new Error("Crane not found in your fleet");
        if (needsAvailableFrom(status as any)) {
          if (!dateRaw || !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
            await setConversation(from, { state: "MY_CRANE_STATUS_DATE", context: { craneId, status }, vendorId: vendor.id, lastInboundAt: new Date() });
            await metaWhatsApp().sendText({ to: from, body: `Reply with the date (YYYY-MM-DD) this crane becomes available as ${CRANE_STATUS_LABELS[status as keyof typeof CRANE_STATUS_LABELS]}. Or "menu".` }).catch(() => null);
            await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
            return;
          }
          await updateCraneFromWhatsApp(crane, user, { currentStatus: status, availableFrom: dateRaw });
        } else {
          await updateCraneFromWhatsApp(crane, user, { currentStatus: status });
        }
        await metaWhatsApp().sendText({ to: from, body: `Crane status updated to ${CRANE_STATUS_LABELS[status as keyof typeof CRANE_STATUS_LABELS]}. Reply "menu" for options.` }).catch(() => null);
      } catch (e: any) {
        await metaWhatsApp().sendText({ to: from, body: `Could not update status: ${e?.message ?? "error"}. Reply with a valid status or "menu".` }).catch(() => null);
      }
    }
    await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }
  if (convo.state === "MY_CRANE_STATUS_DATE") {
    const { craneId, status } = (convo.context ?? {}) as { craneId?: string; status?: string };
    try {
      const crane = await prisma.crane.findFirst({ where: { id: craneId, vendorId: vendor.id } as any });
      if (!crane) throw new Error("Crane not found in your fleet");
      await updateCraneFromWhatsApp(crane, user, { currentStatus: status, availableFrom: text.trim() });
      await metaWhatsApp().sendText({ to: from, body: `Crane status updated to ${status ? CRANE_STATUS_LABELS[status as keyof typeof CRANE_STATUS_LABELS] ?? status : "the new status"}. Reply "menu" for options.` }).catch(() => null);
    } catch (e: any) {
      await metaWhatsApp().sendText({ to: from, body: `Could not update status: ${e?.message ?? "error"}. Reply with a valid date (YYYY-MM-DD) or "menu".` }).catch(() => null);
      await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
      return;
    }
    await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }
  if (convo.state === "MY_CRANE_LOCATION" && message.kind === "location") {
    const craneId = String((convo.context as any)?.craneId ?? "");
    try {
      const lat = Number(message.location?.latitude);
      const lng = Number(message.location?.longitude);
      const patch: { latitude: number; longitude: number; currentLocation?: string; stateCode?: string; pincode?: string | null } = { latitude: lat, longitude: lng };
      // Non-blocking: store the pin even when reverse geocoding cannot fill the city.
      try {
        const { getGeoProvider } = await import("../lib/geo");
        const provider = getGeoProvider();
        if (provider.reverseGeocode) {
          const rev = await provider.reverseGeocode({ lat, lng });
          if (rev.ok) {
            if (rev.address.currentLocation) patch.currentLocation = rev.address.currentLocation;
            if (rev.address.stateCode) patch.stateCode = rev.address.stateCode;
            if (rev.address.pincode) patch.pincode = rev.address.pincode;
          }
        }
      } catch {}
      const crane = await prisma.crane.findFirst({ where: { id: craneId, vendorId: vendor.id } as any });
      if (!crane) throw new Error("Crane not found in your fleet");
      await updateCraneFromWhatsApp(crane, user, patch);
      await metaWhatsApp().sendText({ to: from, body: "Crane location updated. Reply \"menu\" for options." }).catch(() => null);
    } catch (e: any) {
      await metaWhatsApp().sendText({ to: from, body: `Could not update location: ${e?.message ?? "error"}` }).catch(() => null);
    }
    await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // My RFQs selection (Phase 4)
  if (convo.state === "MY_RFQS_LIST") {
    const idx = Number(text.trim()) - 1;
    const ids = ((convo.context as any)?.rfqIds ?? []) as string[];
    const rfqId = ids[idx];
    if (!rfqId) {
      await metaWhatsApp().sendText({ to: from, body: `Reply with an RFQ number (1-${ids.length}) or "menu".` }).catch(() => null);
    } else {
      await setConversation(from, { state: "MY_RFQ_ACTION", context: { rfqId }, vendorId: vendor.id, lastInboundAt: new Date() });
      await metaWhatsApp().sendButtons({ to: from, bodyText: "Choose an action for this RFQ:", buttons: [{ id: "rfq_quote", title: "Submit quotation" }, { id: "rfq_revise", title: "Revise quote" }, { id: "rfq_view", title: "View my quote" }] }).catch(async () => {
        await metaWhatsApp().sendText({ to: from, body: "Reply 1 Submit quotation, 2 Revise quote, 3 View my quote, or menu." }).catch(() => null);
      });
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }
  if (convo.state === "MY_RFQ_ACTION") {
    const rfqId = String((convo.context as any)?.rfqId ?? "");
    const choice = interactiveId || text.trim();
    if (choice === "rfq_view" || choice === "3") {
      const threads = await prisma.quoteThread.findMany({ where: { rfqId, vendorId: vendor.id }, include: { quotations: { orderBy: { version: 'desc' }, take: 1 }, crane: { select: { craneCode: true, make: true, model: true } } } });
      if (threads.length === 0) await metaWhatsApp().sendText({ to: from, body: "No quote submitted yet for this RFQ. Reply \"menu\"." }).catch(()=>null);
      else {
        const lines = threads.map((t:any)=>`${t.crane.craneCode ?? t.crane.make} ${t.crane.model}: ${t.quotations[0] ? `${t.quotations[0].rentalRate} ${t.quotations[0].rateBasis} total ${t.quotations[0].totalQuotedValue}` : 'no quote'}`);
        await metaWhatsApp().sendText({ to: from, body: `Your quotes:\n${lines.join('\n')}\n\nReply \"menu\".` }).catch(()=>null);
      }
      await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
    } else if (choice === "rfq_quote" || choice === "1" || choice === "rfq_revise" || choice === "2") {
      const built = await buildQuoteFlowCraneList({ vendorId: vendor.id, phone: from, rfqId });
      if (!built) {
        await metaWhatsApp().sendText({ to: from, body: 'That RFQ was not found. Reply "menu" for options.' }).catch(()=>null);
        await setConversation(from, { state: 'IDLE', context: null, lastInboundAt: new Date() });
        await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
        return;
      }
      const { token, craneList, rfq } = built;
      const flowId = env.whatsapp.quoteFlowId;
      let flowError: string | undefined;
      if (flowConfigured("quote") && flowId) {
        const { sendWhatsAppFlow } = await import('./whatsapp.service');
        const result = await sendWhatsAppFlow({ to: from, flowId, ctaText: 'Submit quote', bodyText: `Submit quotation for ${rfq.rfqNumber ?? 'this RFQ'}. Select a crane and enter details.`, flowToken: token, flowActionPayload: { screen: 'QUOTE_DETAILS', data: { rfq_id: rfqId, flow_token: token, rfq_number: rfq.rfqNumber ?? '', crane_list: craneList, rate_basis_options: [{id:'PER_MONTH',title:'Per month'},{id:'PER_DAY',title:'Per day'}], tax_basis_options: [{id:'EXCLUSIVE_OF_GST',title:'GST extra'},{id:'INCLUSIVE_OF_GST',title:'GST included'}], availability_options: [{id:'true',title:'Yes, available'},{id:'false',title:'No / tentative'}] } } });
        if (result.sent) {
          await setConversation(from, { state: 'IDLE', context: { rfqId }, lastInboundAt: new Date() });
          await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
          return;
        }
        flowError = result.error;
      } else {
        flowError = "Quote Flow is not configured";
      }
      // Flow refused (e.g. 139000): collect the same quote fields in chat.
      console.warn("[whatsapp] quote Flow failed, falling back to chat:", flowError);
      await startQuoteChat({
        to: from,
        vendorId: vendor.id,
        contactName: contact.name,
        rfqId,
        rfqNumber: rfq.rfqNumber ?? undefined,
        craneOptions: craneList,
        flowError,
      });
    } else {
      await sendMenu(from, contact.name, await countOpenRfqs(vendor.id));
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // Quote send confirmation (Phase 3)
  if (effectiveId === "quote_send" && (convo.context as any)?.pendingQuote) {
    const pending = (convo.context as any).pendingQuote;
    try {
      await ensureThreadForCrane(pending.rfqId, vendor.id, pending.craneId);
      const thread = await prisma.quoteThread.findUnique({ where: { rfqId_vendorId_craneId: { rfqId: pending.rfqId, vendorId: vendor.id, craneId: pending.craneId } }, select: { id: true, status: true, version: true, quotations: { orderBy: { version: 'desc' }, take: 1, select: { offeredBy: true } } } });
      if (!thread) throw new Error('Thread not found');
      const action = thread.quotations[0]?.offeredBy === 'VENDOR' ? 'update_offer' : 'send_quote';
      await appendOffer(thread.id, { id: user.id, email: user.email, role: user.role as any, vendorId: vendor.id } as any, action as any, {
        ...pending.offer,
        source: 'WHATSAPP',
        expectedVersion: thread.version,
        acknowledgeWarnings: true,
      });
      await setConversation(from, { state: 'IDLE', context: null, lastInboundAt: new Date() });
      await metaWhatsApp().sendText({ to: from, body: `Quote submitted for RFQ ${pending.rfqNumber ?? ''} (${pending.craneLabel ?? 'crane'}). Reply \"menu\" for options.` }).catch(() => null);
    } catch (err: any) {
      await metaWhatsApp().sendText({ to: from, body: `Could not submit quote: ${err?.message ?? 'error'}. Reply \"menu\" and try again.` }).catch(() => null);
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }
  if (effectiveId === "quote_edit") {
    await setConversation(from, { state: 'IDLE', context: null, lastInboundAt: new Date() });
    await metaWhatsApp().sendText({ to: from, body: 'To edit, reopen the quote form from the RFQ message/button. Reply "menu" for options.' }).catch(() => null);
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // quote confirm by text
  if ((convo.state === "QUOTE_CONFIRM") && /^(send|yes)$/i.test(text.trim())) effectiveId = "quote_send";
  if ((convo.state === "QUOTE_CONFIRM") && /^(edit|no)$/i.test(text.trim())) effectiveId = "quote_edit";

  // skip / continue buttons during add-crane follow-ups
  if (interactiveId === MENU_ID.SKIP_PIN || text.toLowerCase() === "skip location") {
    if (convo.state === "ADD_CRANE_PIN") {
      await promptForLoadChart(from, vendor.id, (convo.context as any) ?? {});
      await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
      return;
    }
  }
  if (interactiveId === MENU_ID.SKIP_CHART || (convo.state === "ADD_CRANE_CHART" && text.toLowerCase() === "skip")) {
    await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
    await metaWhatsApp().sendText({ to: from, body: "Load chart skipped. You can upload it later in the portal. Reply \"menu\" for options." }).catch(() => null);
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }
  if (interactiveId === MENU_ID.ADD_ANOTHER) {
    await handleMenuAction(from, MENU_ID.ADD_ANOTHER, vendor.id, contact.name);
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }
  if (interactiveId === MENU_ID.MAIN_MENU) {
    await handleMenuAction(from, MENU_ID.MAIN_MENU, vendor.id, contact.name);
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // Flow replies (Add crane / Quote - Phase 2/3)
  if (message.kind === "interactive_flow") {
    const flow = (message.flowResponse ?? {}) as Record<string, any>;
    const flowToken = String(flow.flow_token ?? flow.token ?? "");
    const purpose = String(flow.purpose ?? flow.form ?? (flow.rfqId ? "quote" : "add_crane"));
    if (flowToken) {
      const tok = await consumeFlowToken(flowToken, { vendorId: vendor.id, phone: from, purpose: purpose === "quote" ? "quote" : "add_crane" });
      if (!tok) {
        await metaWhatsApp().sendText({ to: from, body: "This form session is invalid or expired. Reply \"menu\" and try again." }).catch(() => null);
        await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
        return;
      }
    }

    // Quote flow (Phase 3)
    if (purpose === "quote" || flow.rfqId || flow.action === "submit_quote" || flow.notAvailable) {
      const rfqId = String(flow.rfqId ?? (convo.context as any)?.rfqId ?? "");
      if (!rfqId) {
        await metaWhatsApp().sendText({ to: from, body: "Missing RFQ reference. Please open the RFQ message and try again." }).catch(() => null);
      } else if (String(flow.notAvailable) === "true" || flow.availability === "not_available" || String(flow.craneId) === "not_available" || String(flow.selectedOption) === "not_available") {
        const reason = String(flow.reason ?? flow.notAvailableReason ?? "").trim() || "Not available";
        await prisma.rfqVendorResponse.upsert({
          where: { rfqId_vendorId_status: { rfqId, vendorId: vendor.id, status: "NOT_AVAILABLE" } },
          create: { rfqId, vendorId: vendor.id, status: "NOT_AVAILABLE", reason, channel: "WHATSAPP", createdById: user.id },
          update: { reason, createdById: user.id },
        } as any).catch(async () => {
          await prisma.rfqVendorResponse.create({ data: { rfqId, vendorId: vendor.id, status: "NOT_AVAILABLE", reason, channel: "WHATSAPP", createdById: user.id } as any }).catch(() => null);
        });
        await recordAudit({ action: "whatsapp.rfq_not_available", entity: "rfq", entityId: rfqId, actor: { id: user.id, email: user.email, role: user.role, vendorId: vendor.id } as any, newValue: { vendorId: vendor.id, reason } }).catch(() => null);
        await metaWhatsApp().sendText({ to: from, body: `Thanks. We recorded that you are not available for this RFQ.${reason ? ` Reason: ${reason}` : ""} Reply "menu" for options.` }).catch(() => null);
      } else {
        const craneId = String(flow.craneId ?? "");
        if (!craneId) {
          await metaWhatsApp().sendText({ to: from, body: "Please select a crane in the form." }).catch(() => null);
        } else {
          try {
            const crane = await prisma.crane.findFirst({ where: { id: craneId, vendorId: vendor.id }, select: { id: true, craneCode: true, make: true, model: true, loadChartFileRef: true, loadChartFileName: true } });
            if (!crane) throw new Error("Crane not found in your fleet.");
            if (!crane.loadChartFileRef && !crane.loadChartFileName) {
              await setConversation(from, { state: "QUOTE_WAIT_CHART", context: { rfqId, craneId, flow, craneLabel: crane.craneCode ?? `${crane.make} ${crane.model}` }, vendorId: vendor.id, lastInboundAt: new Date() });
              await metaWhatsApp().sendText({ to: from, body: `Load chart is required before quoting for ${crane.craneCode ?? "this crane"}. Please upload PDF/JPG/PNG now.` }).catch(() => null);
              await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
              return;
            }
            await ensureThreadForCrane(rfqId, vendor.id, craneId);
            const thread = await prisma.quoteThread.findUnique({ where: { rfqId_vendorId_craneId: { rfqId, vendorId: vendor.id, craneId } }, select: { id: true, version: true, status: true, quotations: { orderBy: { version: 'desc' }, take: 1, select: { offeredBy: true } } } });
            if (!thread) throw new Error("Quote thread not found.");
            const action = thread.quotations[0]?.offeredBy === 'VENDOR' ? 'update_offer' : 'send_quote';
            const offer = {
              rentalRate: Number(flow.rentalRate),
              rateBasis: String(flow.rateBasis ?? "PER_MONTH"),
              mobilisationCharges: Number(flow.mobilisationCharges ?? 0),
              demobilisationCharges: Number(flow.demobilisationCharges ?? 0),
              taxBasis: String(flow.taxBasis ?? "EXCLUSIVE_OF_GST"),
              availabilityConfirmed: String(flow.availabilityConfirmed ?? "true") === "true",
              availableFrom: flow.availableFrom ? String(flow.availableFrom) : null,
              deviationText: flow.deviationText ? String(flow.deviationText) : null,
              message: flow.message ? String(flow.message) : null,
              onBehalfOfVendor: false,
            };
            const preview = await previewOffer(thread.id, { id: user.id, email: user.email, role: user.role as any, vendorId: vendor.id } as any, offer);
            const total = (preview as any)?.result?.totalQuotedValue ?? (preview as any)?.totalQuotedValue;
            const warnings = ((preview as any)?.result?.warnings ?? (preview as any)?.warnings ?? []).map((w: any) => `- ${w.message}`).join("\n");
            await setConversation(from, { state: "QUOTE_CONFIRM", context: { pendingQuote: { rfqId, craneId, offer, action, rfqNumber: rfqId, craneLabel: crane.craneCode ?? `${crane.make} ${crane.model}` } }, vendorId: vendor.id, lastInboundAt: new Date() });
            await metaWhatsApp().sendButtons({ to: from, bodyText: `Quote summary\nCrane: ${crane.craneCode ?? craneId}\nRate: ${offer.rentalRate} ${offer.rateBasis}\nMob: ${offer.mobilisationCharges}  Demob: ${offer.demobilisationCharges}\nTax: ${offer.taxBasis}\nTotal: ${total ?? "see portal"}\n${warnings ? `\nWarnings:\n${warnings}` : ""}\n\nSend this quote?`, buttons: [{ id: "quote_send", title: "Send quote" }, { id: "quote_edit", title: "Edit" }, { id: MENU_ID.MAIN_MENU, title: "Main menu" }] }).catch(async () => {
              await metaWhatsApp().sendText({ to: from, body: `Quote summary total: ${total ?? "n/a"}. Reply SEND to submit or EDIT to change.` }).catch(() => null);
            });
          } catch (err: any) {
            await metaWhatsApp().sendText({ to: from, body: `Could not prepare quote: ${err?.message ?? "error"}. Reply \"menu\" and try again.` }).catch(() => null);
          }
        }
      }
      await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
      return;
    }

    // Add crane flow (Phase 2)
    try {
      const payload = {
        typeOfCraneCode: String(flow.typeOfCraneCode ?? "").trim(),
        make: String(flow.make ?? "").trim(),
        model: String(flow.model ?? "").trim(),
        capacityT: flow.capacityT,
        mainBoomM: flow.mainBoomM,
        yom: flow.yom,
        serialRegistrationNo: String(flow.serialRegistrationNo ?? "").trim(),
        currentStatus: String(flow.currentStatus ?? "").trim(),
        availableFrom: flow.availableFrom ? String(flow.availableFrom) : null,
        currentLocation: String(flow.currentLocation ?? "").trim(),
        stateCode: String(flow.stateCode ?? "").trim().toUpperCase(),
        pincode: flow.pincode ? String(flow.pincode) : null,
        vendorId: vendor.id,
      };
      const crane = await createCrane(payload as any, { id: user.id, email: user.email, role: user.role as any, vendorId: vendor.id } as any);
      await recordAudit({ action: "whatsapp.crane_created", entity: "crane", entityId: crane.id, actor: { id: user.id, email: user.email, role: user.role, vendorId: vendor.id } as any, newValue: { source: "whatsapp", phone: from } }).catch(() => null);
      await promptAfterCraneSaved(from, vendor.id, crane, { rfqId: (convo.context as any)?.rfqId ?? null });
    } catch (err: any) {
      const msg = err?.details?.[0]?.message || err?.message || "Could not save crane.";
      await metaWhatsApp().sendText({ to: from, body: `Could not add crane: ${msg}. Reply \"menu\" then Add crane to try again.` }).catch(() => null);
      await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // Location pin follow-up
  if (message.kind === "location" && convo.state === "ADD_CRANE_PIN") {
    const ctx = (convo.context as any) ?? {};
    if (ctx.craneId) {
      try {
        const lat = Number(message.location?.latitude);
        const lng = Number(message.location?.longitude);
        const data: any = { latitude: lat, longitude: lng, coordinateSource: "manual_pin", geocodedAt: new Date(), geocodedBy: "whatsapp_pin" };
        try {
          const { getGeoProvider } = await import("../lib/geo");
          const provider = getGeoProvider();
          if (provider.reverseGeocode) {
            const rev = await provider.reverseGeocode({ lat, lng });
            if (rev.ok) {
              if (rev.address.currentLocation) data.currentLocation = rev.address.currentLocation;
              if (rev.address.stateCode) data.stateCode = rev.address.stateCode;
              if (rev.address.pincode) data.pincode = rev.address.pincode;
              data.coordinateSource = "geocoded";
              data.geocodedBy = rev.provider;
            }
          }
        } catch {}
        await prisma.crane.update({ where: { id: ctx.craneId, vendorId: vendor.id }, data });
        await metaWhatsApp().sendText({ to: from, body: "Location saved." }).catch(() => null);
      } catch {
        await metaWhatsApp().sendText({ to: from, body: "Could not save that location. You can skip or send another pin." }).catch(() => null);
      }
    }
    await promptForLoadChart(from, vendor.id, ctx);
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // Load chart upload follow-up (also used for quote flow)
  if ((convo.state === "ADD_CRANE_CHART" || convo.state === "QUOTE_WAIT_CHART") && (message.kind === "document" || message.kind === "image")) {
    const ctx = (convo.context as any) ?? {};
    const media = message.media?.[0];
    if (!media || !ctx.craneId) {
      await metaWhatsApp().sendText({ to: from, body: "Please send the load chart as a PDF/JPG/PNG, or tap Skip." }).catch(() => null);
      return;
    }
    try {
      // download and store
      const meta = await fetch(`https://graph.facebook.com/${env.whatsapp.apiVersion}/${media.id}`, { headers: { Authorization: `Bearer ${env.whatsapp.accessToken}` } });
      const info = await meta.json() as any;
      const fileRes = await fetch(info.url, { headers: { Authorization: `Bearer ${env.whatsapp.accessToken}` } });
      const buffer = Buffer.from(await fileRes.arrayBuffer());
      const mimeType = info.mime_type ?? (message.kind === "image" ? "image/jpeg" : "application/pdf");
      const fileName = media.fileName ?? `load-chart-${ctx.craneCode ?? ctx.craneId}`;
      const upload = { buffer, originalname: fileName, mimetype: mimeType, size: buffer.length } as any;
      const validated = validateUpload(upload);
      const stored = await storage().save(validated!.buffer, { fileName: validated!.fileName, mimeType: validated!.mimeType, scope: "load-charts" });
      await prisma.crane.update({ where: { id: ctx.craneId }, data: { loadChartFileRef: stored.fileRef, loadChartFileName: stored.fileName, loadChartMimeType: stored.mimeType, loadChartSizeBytes: stored.sizeBytes, loadChartUploadedAt: new Date() } as any });
      if (convo.state === "QUOTE_WAIT_CHART") {
        const resume = ctx.chatResume as any;
        if (resume?.kind === "quote") {
          await metaWhatsApp().sendText({ to: from, body: "Load chart saved. Continuing your quote in chat." }).catch(() => null);
          await startQuoteChat({
            to: from,
            vendorId: vendor.id,
            contactName: contact.name,
            rfqId: resume.rfqId,
            rfqNumber: resume.rfqNumber,
            craneOptions: resume.craneOptions ?? [],
            startStep: resume.step,
            values: resume.values ?? {},
            craneId: resume.craneId,
            craneLabel: resume.craneLabel,
            craneStatus: resume.craneStatus,
          });
        } else {
          // resume quote: ask vendor to reopen/submit form again after chart saved (simple safe resume)
          await setConversation(from, { state: "IDLE", context: { ...(ctx || {}), chartSavedForQuote: true }, lastInboundAt: new Date() });
          await metaWhatsApp().sendText({ to: from, body: "Load chart saved. Please reopen the quote form from the RFQ message and submit the quote now." }).catch(() => null);
        }
      } else {
        await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
        await metaWhatsApp().sendButtons({ to: from, bodyText: "Load chart saved. What next?", buttons: [{ id: MENU_ID.ADD_ANOTHER, title: "Add another" }, { id: MENU_ID.MAIN_MENU, title: "Main menu" }, { id: MENU_ID.RFQS, title: "My RFQs" }] }).catch(async () => {
          await metaWhatsApp().sendText({ to: from, body: "Load chart saved. Reply \"menu\" for options." }).catch(() => null);
        });
      }
    } catch (err: any) {
      await metaWhatsApp().sendText({ to: from, body: `Could not save that file: ${err?.message ?? "invalid file"}. Send PDF/JPG/PNG or tap Skip.` }).catch(() => null);
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  if (message.kind === "location") {
    await metaWhatsApp().sendText({ to: from, body: "Location received. If you want to update a crane location, open My cranes (next phase) or update it in the portal." }).catch(() => null);
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // default fallback (bot owns free text per decision)
  await sendMenu(from, contact.name, await countOpenRfqs(vendor.id));
  await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
}

export async function handleInboundStatus(status: ParsedWhatsAppStatus): Promise<void> {
  await prisma.whatsAppWebhookEvent.create({
    data: { providerMessageId: status.id, kind: `status:${status.status}`, phone: status.recipientId, payload: status as any, processedAt: new Date() },
  }).catch(() => null);

  // Phase 5: update outbound delivery status so SML can see failures.
  const error = status.errors?.[0] ?? null;
  await prisma.whatsAppMessageDelivery.update({
    where: { messageId: status.id },
    data: { status: status.status, error, toPhone: status.recipientId ?? undefined },
  }).catch(() => null);
}
