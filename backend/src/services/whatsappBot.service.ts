import { prisma } from "../lib/database";
import { recordAudit } from "./audit.service";
import { normaliseWhatsAppNumber } from "./whatsapp.service";
import { metaWhatsApp } from "../lib/metaWhatsApp";
import { env } from "../config/env";
import { VENDOR_SELECTABLE_STATUSES, CRANE_STATUS_LABELS, needsAvailableFrom } from "../lib/craneStatus";
import { OnboardingStatus, Prisma } from "../generated/prisma/client";
import type { ParsedWhatsAppMessage, ParsedWhatsAppStatus } from "./whatsapp.service";
import { issueFlowToken, consumeFlowToken, flowConfigured, buildQuoteFlowCraneList, buildQuoteCraneOptions } from "./whatsappFlow.service";
import { updateCrane } from "./crane.service";
import {
  CHAT_STATE,
  type ChatContext,
  startAddCraneChat,
  startCounterReviseChat,
  startQuoteChat,
  startReviseQuoteChat,
  handleChatFlowReply,
  sendCraneSavedOptions,
} from "./whatsappChat.service";
import {
  friendlyError,
  fullCraneLabel,
  normalizeAddCraneFlowPayload,
  normalizeQuoteFlowPayload,
  parseFlowFiles,
  recordRfqNotAvailable,
  saveCraneFromWhatsApp,
  submitQuoteFromWhatsApp,
  validateVendorCounter,
  type WhatsAppActor,
  type WhatsAppFileRef,
} from "./whatsappSave.service";
import { openValidatedCounterCard, sendCounterSummaryButtons } from "./whatsappCounterCard.service";
import {
  formatMyCraneRow,
  formatQuotationView,
  formatRfqDetails,
  formatRfqListRow,
  WHATSAPP_RFQ_SELECT,
  type FormattableQuotation,
} from "./whatsappFormat.service";
import { formatInr } from "../lib/emailFormat";
import {
  ACTION_STATE,
  LIST_STATE,
  MENU_ID,
  TASK_STATE,
  activeStateContext,
  actionButtonId,
  decideInboundAction,
  listBodyText,
  listRowId,
  makeActionContext,
  makeListContext,
  makeMenuContext,
  makeStateContext,
  menuButtonId,
  pageOf,
  staleButtonReason,
  type MenuShortcut,
  type StateContext,
} from "./whatsappNav.service";

type BotResult = { handled: boolean; reply?: string };

function digits(value: string): string {
  return value.replace(/\D/g, "");
}
function lastTen(value: string): string {
  return digits(value).slice(-10);
}

/** Mode is chosen once per task. No chat questions after a Flow task starts, and no Flow during a chat task. */
function inputMode() {
  return env.whatsapp.inputMode;
}
function flowAllowed(): boolean {
  return inputMode() === "auto" || inputMode() === "flow";
}
function chatAllowed(): boolean {
  return inputMode() === "auto" || inputMode() === "chat";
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

async function setConversation(phone: string, data: { vendorId?: string | null; contactId?: string | null; userId?: string | null; state?: string; context?: unknown; optedOutAt?: Date | null; /** Ignored: only genuine inbound webhooks update lastInboundAt. */ lastInboundAt?: Date }) {
  // Most callers are bot replies or state transitions. Writing lastInboundAt
  // here would fake an open 24-hour customer-service window for notifications,
  // so only handleInboundMessage (on a real webhook) sets it.
  return prisma.whatsAppConversation.upsert({
    where: { phone },
    create: { phone, state: data.state ?? "IDLE", vendorId: data.vendorId ?? null, contactId: data.contactId ?? null, userId: data.userId ?? null, context: (data.context as any) ?? undefined, optedOutAt: data.optedOutAt ?? null },
    update: { ...(data.vendorId !== undefined ? { vendorId: data.vendorId } : {}), ...(data.contactId !== undefined ? { contactId: data.contactId } : {}), ...(data.userId !== undefined ? { userId: data.userId } : {}), ...(data.state !== undefined ? { state: data.state } : {}), ...(data.context !== undefined ? { context: data.context as any } : {}), ...(data.optedOutAt !== undefined ? { optedOutAt: data.optedOutAt } : {}) },
  });
}

/** One sendButtons call with context-carrying IDs; returns the menu nonce. */
async function sendMenu(to: string, name: string, openCount: number, note?: string, vendorId?: string | null): Promise<string> {
  const menuId = makeMenuContext().menuId;
  await setConversation(to, { state: "IDLE", context: makeMenuContext(menuId), ...(vendorId !== undefined ? { vendorId } : {}), lastInboundAt: new Date() });
  const body = `${note ? `${note}\n\n` : ""}Hi ${name}. You have ${openCount} open RFQ${openCount === 1 ? "" : "s"}.\n\nChoose an option:`;
  try {
    await metaWhatsApp().sendButtons({
      to,
      bodyText: body,
      buttons: [
        { id: menuButtonId(menuId, "rfqs"), title: "My RFQs" },
        { id: menuButtonId(menuId, "cranes"), title: "My cranes" },
        { id: menuButtonId(menuId, "add_crane"), title: "Add crane" },
      ],
    });
  } catch {
    await metaWhatsApp().sendText({ to, body: `${body}\n1. My RFQs\n2. My cranes\n3. Add crane\nReply with 1, 2, 3 or "menu".` }).catch(() => null);
  }
  return menuId;
}

function isStop(text: string) {
  return /^(stop|unsubscribe)$/i.test(text.trim());
}
function isMenu(text: string) {
  return /^(hi|hello|hey|menu|start|cancel)$/i.test(text.trim());
}

async function sendExpiredMenu(to: string, name: string, vendorId: string, note = "That list has expired. Please start again from the main menu.") {
  await sendMenu(to, name, await countOpenRfqs(vendorId), note, vendorId);
}

async function sendCraneList(to: string, vendorId: string, page: number, now = Date.now(), listId?: string) {
  const cranes = await prisma.crane.findMany({ where: { vendorId, isActive: true }, select: { id: true, make: true, model: true, capacityT: true, currentStatus: true, currentLocation: true, stateCode: true, state: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 100 });
  if (cranes.length === 0) {
    await setConversation(to, { state: "IDLE", context: null, vendorId, lastInboundAt: new Date() });
    await metaWhatsApp().sendText({ to, body: "No cranes found. Reply \"menu\" then Add crane to add one." });
    return;
  }
  const context = makeListContext("crane", cranes.map((c) => c.id), page, now, listId);
  const info = pageOf(cranes, context.page, context.listId);
  const rows = info.visible.map((c: any, i: number) => {
    const formatted = formatMyCraneRow(c, info.start + i + 1);
    return { id: listRowId("crane", c.id), title: formatted.title, description: formatted.description };
  });
  if (info.navRow) rows.push(info.navRow);
  await setConversation(to, { state: LIST_STATE.CRANES, context, vendorId, lastInboundAt: new Date() });
  await metaWhatsApp().sendList({
    to,
    bodyText: listBodyText("crane", info),
    buttonText: "Select crane",
    sections: [{ title: "Your cranes", rows }],
  }).catch(async () => {
    const lines = info.visible.map((c: any, i: number) => formatMyCraneRow(c, info.start + i + 1).textLine);
    const nav = info.navRow ? `\nReply "${info.hasNext ? "more" : "back"}" to change page.` : "";
    await metaWhatsApp().sendText({ to, body: `Your cranes (${info.start + 1}-${info.end} of ${info.total}):\n${lines.join("\n")}\n\nReply with crane number (1-${info.visible.length}) to update, or "menu".${nav}` }).catch(() => null);
  });
}

async function sendRfqList(to: string, vendorId: string, page: number, now = Date.now(), listId?: string) {
  const rfqs = await prisma.rfq.findMany({ where: { recipients: { some: { vendorId } }, status: "OPEN" } as any, select: WHATSAPP_RFQ_SELECT, orderBy: { createdAt: "desc" }, take: 100 });
  if (rfqs.length === 0) {
    await setConversation(to, { state: "IDLE", context: null, vendorId, lastInboundAt: new Date() });
    await metaWhatsApp().sendText({ to, body: "You have no open RFQs right now. Reply \"menu\" for options." });
    return;
  }
  const context = makeListContext("rfq", rfqs.map((r) => r.id), page, now, listId);
  const info = pageOf(rfqs, context.page, context.listId);
  const rows = info.visible.map((r, i) => {
    const formatted = formatRfqListRow(r, info.start + i + 1);
    return { id: listRowId("rfq", r.id), title: formatted.title, description: formatted.description };
  });
  if (info.navRow) rows.push(info.navRow);
  await setConversation(to, { state: LIST_STATE.RFQS, context, vendorId, lastInboundAt: new Date() });
  await metaWhatsApp().sendList({
    to,
    bodyText: listBodyText("rfq", info),
    buttonText: "Select RFQ",
    sections: [{ title: "Open RFQs", rows }],
  }).catch(async () => {
    const lines = info.visible.map((r, i) => formatRfqListRow(r, info.start + i + 1).textLine);
    const nav = info.navRow ? `\nReply "${info.hasNext ? "more" : "back"}" to change page.` : "";
    await metaWhatsApp().sendText({ to, body: `Open RFQs (${info.start + 1}-${info.end} of ${info.total}):\n${lines.join("\n")}\n\nReply with the RFQ number (1-${info.visible.length}) to view details, or "menu".${nav}` }).catch(() => null);
  });
}

async function countOpenRfqs(vendorId: string): Promise<number> {
  return prisma.rfq.count({ where: { recipients: { some: { vendorId } }, status: { in: ["OPEN"] } } as any });
}

/** Sent when WHATSAPP_INPUT_MODE=flow and Meta refuses the Flow: no chat questions. */
async function sendFlowUnavailableNotice(to: string, task: string) {
  await setConversation(to, { state: "IDLE", context: null, lastInboundAt: new Date() });
  await metaWhatsApp().sendText({
    to,
    body: `The ${task} form could not open on WhatsApp right now. Please complete it on the SML portal: ${env.appUrl}`,
  }).catch(() => null);
}

/**
 * Start an add-crane task in exactly one mode:
 * - chat: send no Flow at all, run the chat wizard.
 * - flow: send the Flow, or stop with a plain-text notice on failure.
 * - auto: try the Flow; start the chat wizard only if Meta refuses the send.
 */
async function startAddCraneTask(to: string, vendorId: string, name: string, context: any = {}) {
  if (!flowAllowed()) {
    await startAddCraneChat({ to, vendorId, contactName: name, context });
    return;
  }
  const flowId = env.whatsapp.addCraneFlowId;
  if (!flowConfigured("add_crane") || !flowId) {
    if (chatAllowed()) {
      await startAddCraneChat({ to, vendorId, contactName: name, context });
    } else {
      await sendFlowUnavailableNotice(to, "add crane");
    }
    return;
  }
  const { token } = await issueFlowToken({ vendorId, phone: to, purpose: "add_crane", rfqId: context?.rfqId ?? null });
  const { sendWhatsAppFlow } = await import("./whatsapp.service");
  const result = await sendWhatsAppFlow({
    to,
    flowId,
    ctaText: "Add crane",
    bodyText: `Hi ${name}, please fill the crane details form. Enter state, city and pincode in order, and attach the load chart in the form.`,
    flowToken: token,
    flowActionPayload: { screen: "ADD_CRANE" },
  });
  if (!result.sent) {
    console.warn("[whatsapp] add crane Flow failed:", result.error);
    if (chatAllowed()) {
      await startAddCraneChat({ to, vendorId, contactName: name, context });
    } else {
      await sendFlowUnavailableNotice(to, "add crane");
    }
    return;
  }
  await setConversation(to, { state: "ADD_CRANE_FLOW", context: makeStateContext("add_crane_flow", { ...(context ?? {}) }), vendorId, lastInboundAt: new Date() });
}

/**
 * Start a quote task in exactly one mode. Same rules as startAddCraneTask.
 */
type CraneOption = { id: string; title: string; description?: string };

async function startQuoteTask(input: {
  to: string;
  vendorId: string;
  name: string;
  rfqId: string;
  rfqNumber?: string;
  token: string;
  craneList: CraneOption[];
  eligibleOptions: CraneOption[];
  suggestedOption: CraneOption | null;
  cranePicker?: "main" | "all";
}) {
  const { to, vendorId, name, rfqId, rfqNumber, token, craneList, eligibleOptions, suggestedOption, cranePicker } = input;
  const chatInput = {
    to,
    vendorId,
    contactName: name,
    rfqId,
    rfqNumber,
    craneOptions: eligibleOptions,
    suggestedOption,
    cranePicker,
  };
  if (!flowAllowed()) {
    await startQuoteChat(chatInput);
    return;
  }
  const flowId = env.whatsapp.quoteFlowId;
  if (!flowConfigured("quote") || !flowId) {
    if (chatAllowed()) {
      await startQuoteChat(chatInput);
    } else {
      await sendFlowUnavailableNotice(to, "quote");
    }
    return;
  }
  const { sendWhatsAppFlow } = await import("./whatsapp.service");
  const result = await sendWhatsAppFlow({
    to,
    flowId,
    ctaText: "Submit quote",
    bodyText: `Submit quotation for ${rfqNumber ?? "this RFQ"}. Select a crane, enter your rates and attach the load chart in the form.`,
    flowToken: token,
    flowActionPayload: {
      screen: "QUOTE_DETAILS",
      data: {
        rfq_id: rfqId,
        flow_token: token,
        rfq_number: rfqNumber ?? "",
        crane_list: craneList,
        rate_basis_options: [{ id: "PER_MONTH", title: "Per month" }, { id: "PER_DAY", title: "Per day" }],
        tax_basis_options: [{ id: "EXCLUSIVE_OF_GST", title: "GST extra" }, { id: "INCLUSIVE_OF_GST", title: "GST included" }],
        availability_options: [{ id: "true", title: "Yes, available" }, { id: "false", title: "No / tentative" }],
      },
    },
  });
  if (!result.sent) {
    console.warn("[whatsapp] quote Flow failed:", result.error);
    if (chatAllowed()) {
      await startQuoteChat(chatInput);
    } else {
      await sendFlowUnavailableNotice(to, "quote");
    }
    return;
  }
  await setConversation(to, { state: "IDLE", context: makeMenuContext(), lastInboundAt: new Date() });
}

const STATUS_ALIASES: Record<string, string> = {
  AVAILABLE: "AVAILABLE",
  "NOT AVAILABLE": "NOT_AVAILABLE",
  NOT_AVAILABLE: "NOT_AVAILABLE",
  UNAVAILABLE: "NOT_AVAILABLE",
  RESERVED: "RESERVED",
  BOOKED: "RESERVED",
  "UNDER MAINTENANCE": "UNDER_MAINTENANCE",
  UNDER_MAINTENANCE: "UNDER_MAINTENANCE",
  MAINTENANCE: "UNDER_MAINTENANCE",
  "MOBILISING": "MOBILIZATION_IN_PROGRESS",
  "MOBILIZING": "MOBILIZATION_IN_PROGRESS",
  MOBILIZATION_IN_PROGRESS: "MOBILIZATION_IN_PROGRESS",
  "ON HIRE": "ON_RENT",
  ON_RENT: "ON_RENT",
  ON_HIRE: "ON_RENT",
  "DEMOBILISING": "DEMOBILIZATION_IN_PROGRESS",
  "DEMOBILIZING": "DEMOBILIZATION_IN_PROGRESS",
  DEMOBILIZATION_IN_PROGRESS: "DEMOBILIZATION_IN_PROGRESS",
};

/** Accepts a friendly label ("Not available") or a stored code, with an optional date. */
function parseStatusReply(text: string): { status?: string; dateRaw?: string } {
  const cleaned = text.trim().replace(/\s+/g, " ").toUpperCase();
  const keys = Object.keys(STATUS_ALIASES).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    if (cleaned === key) return { status: STATUS_ALIASES[key] };
    if (cleaned.startsWith(`${key} `)) {
      return { status: STATUS_ALIASES[key], dateRaw: cleaned.slice(key.length + 1).trim().split(/\s+/)[0] };
    }
  }
  return {};
}

function statusPromptText(): string {
  const options = VENDOR_SELECTABLE_STATUSES
    .map((s) => CRANE_STATUS_LABELS[s as keyof typeof CRANE_STATUS_LABELS])
    .join(", ");
  return `Reply with a status: ${options} (add YYYY-MM-DD for Booked, On hire or Under maintenance). Or "menu".`;
}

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
    await sendRfqList(to, vendorId, 0);
    return;
  }
  if (action === MENU_ID.CRANES || action === "2") {
    await sendCraneList(to, vendorId, 0);
    return;
  }
  if (action === MENU_ID.ADD_CRANE || action === "3" || action === MENU_ID.ADD_ANOTHER) {
    await startAddCraneTask(to, vendorId, name, {});
    return;
  }
  if (action === MENU_ID.MAIN_MENU) {
    await setConversation(to, { state: "IDLE", context: null, vendorId, lastInboundAt: new Date() });
    await sendMenu(to, name, await countOpenRfqs(vendorId));
    return;
  }
  await sendMenu(to, name, await countOpenRfqs(vendorId));
}

/** Handles a Flow submission with the same save services and rules as chat mode. */
async function handleFlowReply(input: {
  from: string;
  flow: Record<string, any>;
  convoContext: any;
  vendorId: string;
  user: WhatsAppActor;
  eventKey: { providerMessageId: string; kind: string };
}): Promise<void> {
  const { from, flow, convoContext, vendorId, user, eventKey } = input;
  const flowToken = String(flow.flow_token ?? flow.token ?? "");
  const purpose = String(flow.purpose ?? flow.form ?? (flow.rfqId ? "quote" : "add_crane"));
  const actualPurpose = purpose === "quote" ? "quote" : "add_crane";
  const rfqIdFromFlow = String(flow.rfqId ?? flow.rfq_id ?? convoContext?.rfqId ?? "");
  // A Flow completion always carries its single-use token; an untokened reply
  // cannot be tied to an authorized task.
  const tok = flowToken ? await consumeFlowToken(flowToken, {
    vendorId,
    phone: from,
    purpose: actualPurpose,
    rfqId: rfqIdFromFlow || undefined,
  }) : null;
  if (!tok) {
    await metaWhatsApp().sendText({ to: from, body: "This form session is invalid or expired. Reply \"menu\" and try again." }).catch(() => null);
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }
  const loadChart: WhatsAppFileRef | null = parseFlowFiles(flow.load_chart ?? flow.loadChart)[0] ?? null;

  if (actualPurpose === "quote" || flow.rfqId || flow.action === "submit_quote" || flow.notAvailable) {
    const rfqId = String(flow.rfqId ?? flow.rfq_id ?? convoContext?.rfqId ?? tok.rfqId ?? "");
    if (!rfqId) {
      await metaWhatsApp().sendText({ to: from, body: "Missing RFQ reference. Please open the RFQ message and try again." }).catch(() => null);
    } else if (String(flow.notAvailable) === "true" || flow.availability === "not_available" || String(flow.craneId) === "not_available" || String(flow.crane_id) === "not_available" || String(flow.selectedOption) === "not_available") {
      try {
        const reason = await recordRfqNotAvailable({
          rfqId,
          vendorId,
          reason: String(flow.reason ?? flow.notAvailableReason ?? "").trim() || "Not available",
          actor: user,
          source: "whatsapp_flow",
        });
        await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
        await metaWhatsApp().sendText({ to: from, body: `Thanks. We recorded that you are not available for this RFQ.${reason ? ` Reason: ${reason}` : ""} Reply "menu" for options.` }).catch(() => null);
      } catch (err: any) {
        await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
        await metaWhatsApp().sendText({ to: from, body: `${friendlyError(err, "Could not record your response.")} Reply "menu" for options.` }).catch(() => null);
      }
    } else {
      const craneId = String(flow.craneId ?? flow.crane_id ?? "");
      if (!craneId) {
        await metaWhatsApp().sendText({ to: from, body: "Please select a crane in the form." }).catch(() => null);
      } else {
        try {
          const result = await submitQuoteFromWhatsApp({
            rfqId,
            craneId,
            offer: normalizeQuoteFlowPayload(flow),
            loadChart,
            actor: user,
            vendorId,
            source: "whatsapp_flow",
          });
          const menu = makeMenuContext();
          const savedContext = makeStateContext("quote_submitted", { rfqId, craneLabel: result.craneLabel, menuId: menu.menuId });
          await setConversation(from, { state: TASK_STATE.QUOTE_SUBMITTED, context: savedContext, lastInboundAt: new Date() });
          const warnings = result.warnings.length ? `\nWarnings:\n${result.warnings.map((w) => `• ${w.message}`).join("\n")}` : "";
          await metaWhatsApp().sendButtons({
            to: from,
            bodyText: `Quote submitted for this RFQ (${result.craneLabel}).${warnings} Choose what to do next:`,
            buttons: [
              { id: menuButtonId(menu.menuId, "rfqs"), title: "My RFQs" },
              { id: menuButtonId(menu.menuId, "main"), title: "Main menu" },
            ],
          }).catch(async () => {
            await metaWhatsApp().sendText({
              to: from,
              body: `Quote submitted for this RFQ (${result.craneLabel}).${warnings} Reply "menu" for options.`,
            }).catch(() => null);
          });
        } catch (err: any) {
          // Flow mode never switches to chat: tell the vendor what to fix or use the portal.
          const message = friendlyError(err, "Could not submit quote.");
          const needsChart = String(err?.code ?? "") === "LOAD_CHART_REQUIRED" || /load chart/i.test(message);
          await metaWhatsApp().sendText({
            to: from,
            body: needsChart
              ? `Please attach the load chart in the quote form and submit again, or upload it on the portal: ${env.appUrl}`
              : `Could not submit quote: ${message}. Please try again on the portal: ${env.appUrl}`,
          }).catch(() => null);
          await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
        }
      }
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // Add-crane Flow: save all fields (including location and load chart) in one shot.
  try {
    const { crane, loadChartStored } = await saveCraneFromWhatsApp({
      payload: normalizeAddCraneFlowPayload(flow, vendorId),
      loadChart,
      actor: user,
      vendorId,
      phone: from,
      source: "whatsapp_flow",
    });
    const chartNote = loadChart
      ? loadChartStored ? " Load chart saved." : " Load chart could not be saved; upload it in the portal."
      : "";
    await sendCraneSavedOptions(
      from,
      `Crane saved: ${crane.craneCode ?? crane.id} (${crane.make} ${crane.model}, ${crane.capacityT}T).${chartNote} Choose what to do next:`,
      vendorId,
      { craneCode: crane.craneCode ?? null, craneId: crane.id, make: crane.make, model: crane.model },
    );
  } catch (err: any) {
    const message = friendlyError(err, "Could not save crane.");
    await metaWhatsApp().sendText({
      to: from,
      body: `Could not add crane: ${message}. Please try again on the portal: ${env.appUrl}`,
    }).catch(() => null);
    await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
  }
  await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
}

async function selectCraneRow(input: { to: string; vendorId: string; name: string; craneId: string; now: number }) {
  const { to, vendorId, name, craneId, now } = input;
  const crane = await prisma.crane.findFirst({ where: { id: craneId, vendorId } as any, select: { id: true, craneCode: true } });
  if (!crane) {
    await sendExpiredMenu(to, name, vendorId, "That crane option is no longer available. Please start again from the main menu.");
    return;
  }

  // If a location pin was shared just before picking this crane, update directly.
  const convo = await getConversation(to);
  const ctx = convo.context as { pendingLocation?: { latitude: number; longitude: number } } | null;
  const pending = ctx?.pendingLocation;
  if (pending && pending.latitude != null && pending.longitude != null) {
    try {
      const fullCrane = await prisma.crane.findFirst({ where: { id: craneId, vendorId } as any });
      if (!fullCrane) throw new Error("Crane not found");
      const actor: WhatsAppActor = { id: "whatsapp", email: "whatsapp@system", role: "vendor_user", vendorId };
      // Reverse-geocode to fill city/state if possible.
      const patch: { latitude: number; longitude: number; currentLocation?: string; stateCode?: string; pincode?: string | null } = {
        latitude: pending.latitude,
        longitude: pending.longitude,
      };
      try {
        const { getGeoProvider } = await import("../lib/geo");
        const provider = getGeoProvider();
        if (provider.reverseGeocode) {
          const rev = await provider.reverseGeocode({ lat: pending.latitude, lng: pending.longitude });
          if (rev.ok) {
            if (rev.address.currentLocation) patch.currentLocation = rev.address.currentLocation;
            if (rev.address.stateCode) patch.stateCode = rev.address.stateCode;
            if (rev.address.pincode) patch.pincode = rev.address.pincode;
          }
        }
      } catch {}
      await updateCraneFromWhatsApp(fullCrane, actor, patch);
      await metaWhatsApp().sendText({
        to,
        body: `Location updated for ${crane.craneCode ?? "crane"}. Reply "menu" for options.`,
      }).catch(() => null);
    } catch (e: any) {
      await metaWhatsApp().sendText({ to, body: `Could not update location: ${e?.message ?? "error"}. Reply "menu".` }).catch(() => null);
    }
    await setConversation(to, { state: "IDLE", context: null, lastInboundAt: new Date() });
    return;
  }

  const context = makeActionContext("crane_action", craneId, now);
  await setConversation(to, { state: ACTION_STATE.CRANE, context, vendorId, lastInboundAt: new Date() });
  await metaWhatsApp().sendButtons({
    to,
    bodyText: `What do you want to update for ${crane.craneCode ?? "this crane"}?`,
    buttons: [
      { id: actionButtonId("crane_action", craneId, "status"), title: "Update status" },
      { id: actionButtonId("crane_action", craneId, "location"), title: "Update location" },
      { id: menuButtonId(context.menuId, "main"), title: "Main menu" },
    ],
  }).catch(async () => {
    await metaWhatsApp().sendText({ to, body: "Reply 1 to Update status, 2 to Update location, or menu." }).catch(() => null);
  });
}

async function selectRfqRow(input: { to: string; vendorId: string; name: string; rfqId: string; now: number }) {
  const { to, vendorId, name, rfqId, now } = input;
  const rfq = await prisma.rfq.findFirst({ where: { id: rfqId, recipients: { some: { vendorId } } } as any, select: WHATSAPP_RFQ_SELECT });
  if (!rfq) {
    await sendExpiredMenu(to, name, vendorId, "That RFQ option is no longer available. Please start again from the main menu.");
    return;
  }

  // Check the vendor's quote state on this RFQ to offer only valid actions.
  const threads = await prisma.quoteThread.findMany({
    where: { rfqId, vendorId },
    select: {
      id: true,
      status: true,
      quotations: { orderBy: { version: "desc" }, take: 1, select: { id: true, status: true, version: true, offeredBy: true } },
    },
  });
  const hasQuotation = threads.some((t) => t.quotations.length > 0);
  const latestThread = threads
    .filter((t) => t.quotations.length > 0)
    .sort((a, b) => b.quotations[0]!.version - a.quotations[0]!.version)[0];
  const latestQuote = latestThread?.quotations[0];
  const canRevise = Boolean(
    latestQuote &&
    rfq.status === "OPEN" &&
    latestQuote.status !== "WITHDRAWN" &&
    latestThread?.status === "WAITING_FOR_SML",
  );
  // SML has sent a counter: thread is WAITING_FOR_VENDOR and latest offer is from SML.
  const hasCounter = Boolean(
    latestThread &&
    latestThread.status === "WAITING_FOR_VENDOR" &&
    latestQuote &&
    latestQuote.offeredBy === "SML" &&
    rfq.status === "OPEN",
  );
  const rfqClosed = rfq.status !== "OPEN";

  const details = formatRfqDetails(rfq);

  // Build only the valid action buttons. `actions` records the exact slug order
  // so typed 1/2/3 fallbacks map to the buttons actually shown.
  const slugs: string[] = [];
  if (!rfqClosed) {
    if (hasCounter) {
      slugs.push("view", "respond_counter");
    } else if (!hasQuotation) {
      slugs.push("quote");
    } else {
      slugs.push("view");
      if (canRevise) slugs.push("revise");
      const quotedThreads = await prisma.quoteThread.findMany({
        where: { rfqId, vendorId },
        select: { craneId: true },
      });
      const alreadyQuotedCraneIds = new Set(quotedThreads.map((t) => t.craneId));
      const built = await buildQuoteFlowCraneList({ vendorId, phone: to, rfqId });
      if (built) {
        const unquotedEligible = built.eligibleOptions.filter(
          (opt) => !alreadyQuotedCraneIds.has(opt.id),
        );
        if (unquotedEligible.length > 0) slugs.push("quote_another");
      }
    }
  } else if (hasQuotation) {
    slugs.push("view");
  }

  const titles: Record<string, string> = {
    quote: "Submit quotation",
    view: hasCounter ? "View counter" : "View my quote",
    revise: "Revise quote",
    respond_counter: "Respond to counter",
    quote_another: "Quote another crane",
  };
  const context = { ...makeActionContext("rfq_action", rfqId, now), actions: slugs };
  await setConversation(to, { state: ACTION_STATE.RFQ, context, vendorId, lastInboundAt: new Date() });

  const actionButtons = slugs.map((slug) => ({
    id: actionButtonId("rfq_action", rfqId, slug),
    title: titles[slug] ?? slug,
  }));
  const menuButton = { id: menuButtonId(context.menuId, "main"), title: "Main menu" };
  const buttons = [...actionButtons, menuButton];
  const actionHint = slugs.map((slug, i) => `${i + 1} for ${titles[slug] ?? slug}`).join(", ");

  // WhatsApp buttons max at 3. Use a list when there are more actions.
  if (actionButtons.length > 2) {
    const rows = buttons.map((b) => ({
      id: b.id,
      title: b.title.slice(0, 24),
      description: "",
    }));
    await metaWhatsApp().sendList({
      to,
      bodyText: `${details}\n\nChoose an action:`,
      buttonText: "Select action",
      sections: [{ title: "Actions", rows }],
    }).catch(async () => {
      await metaWhatsApp().sendText({ to, body: `${details}\n\nReply ${actionHint || '"menu"'}${actionHint ? ', or "menu"' : ""}.` }).catch(() => null);
    });
    return;
  }

  await metaWhatsApp().sendButtons({
    to,
    bodyText: `${details}\n\nChoose an action:`,
    buttons,
  }).catch(async () => {
    await metaWhatsApp().sendText({ to, body: `${details}\n\nReply ${actionHint || '"menu"'}${actionHint ? ', or "menu"' : ""}.` }).catch(() => null);
  });
}

async function handleNumberedAction(input: {
  to: string;
  vendorId: string;
  name: string;
  action: "crane_status" | "crane_location" | "rfq_quote" | "rfq_quote_another" | "rfq_revise" | "rfq_view" | "rfq_respond_counter" | "rfq_accept_counter" | "rfq_decline_counter" | "rfq_counter_again";
  id: string;
  actor: WhatsAppActor;
}) {
  const { to, vendorId, name, action, id, actor } = input;
  if (action.startsWith("rfq_")) {
    // Every RFQ button is validated against the database (recipient + open
    // status), never against conversation state or a clock TTL. `rfq_view` is
    // read-only and stays available after close so vendors can read their quotes.
    const rfq = id
      ? await prisma.rfq.findFirst({
          where: { id, recipients: { some: { vendorId } } } as any,
          select: { id: true, status: true, rfqNumber: true },
        })
      : null;
    if (!rfq) {
      await metaWhatsApp().sendText({
        to,
        body: 'That RFQ was not found for your vendor account. Reply "menu" to see your RFQs.',
      }).catch(() => null);
      await setConversation(to, { state: "IDLE", context: Prisma.DbNull, vendorId, lastInboundAt: new Date() });
      return;
    }
    if (rfq.status !== "OPEN" && action !== "rfq_view") {
      const why = rfq.status === "AWARDED"
        ? "SML has already awarded this RFQ"
        : rfq.status === "CANCELLED"
          ? "SML has cancelled this RFQ"
          : rfq.status === "EXPIRED"
            ? "This RFQ has expired"
            : "This RFQ is closed";
      await metaWhatsApp().sendText({
        to,
        body: `${why}, so it is no longer accepting quotes or counter responses. Reply "menu" to see your open RFQs.`,
      }).catch(() => null);
      await setConversation(to, { state: "IDLE", context: Prisma.DbNull, vendorId, lastInboundAt: new Date() });
      return;
    }
  }
  if (action === "crane_status" || action === "crane_location") {
    await setConversation(to, {
      state: action === "crane_status" ? TASK_STATE.CRANE_STATUS : TASK_STATE.CRANE_LOCATION,
      context: makeStateContext("crane_edit", { craneId: id }),
      vendorId,
      lastInboundAt: new Date(),
    });
    if (action === "crane_status") {
      // Show a selection list of statuses instead of free-text input.
      const rows = VENDOR_SELECTABLE_STATUSES.map((s) => ({
        id: `status_pick:${id}:${s}`,
        title: CRANE_STATUS_LABELS[s as keyof typeof CRANE_STATUS_LABELS].slice(0, 24),
        description: s === "AVAILABLE"
          ? "Free now (date auto-set to today)"
          : "Asked for available-from date",
      }));
      await metaWhatsApp().sendList({
        to,
        bodyText: `Select the new status for this crane:`,
        buttonText: "Select status",
        sections: [{ title: "Status", rows }],
      }).catch(async () => {
        const lines = VENDOR_SELECTABLE_STATUSES
          .map((s) => CRANE_STATUS_LABELS[s as keyof typeof CRANE_STATUS_LABELS])
          .join(", ");
        await metaWhatsApp().sendText({ to, body: `Reply with a status: ${lines}. Or "menu".` }).catch(() => null);
      });
    } else {
      // Show a paged state picker.
      await sendLocationPickerList(to, vendorId, id, "state", 0);
    }
    return;
  }
  if (action === "rfq_view") {
    const rfqRow = await prisma.rfq.findFirst({
      where: { id, recipients: { some: { vendorId } } } as any,
      select: { id: true, status: true },
    });
    const threads = rfqRow
      ? await prisma.quoteThread.findMany({
          where: { rfqId: id, vendorId },
          include: {
            quotations: { orderBy: { version: "desc" } },
            crane: {
              select: {
                craneCode: true, make: true, model: true, capacityT: true,
                typeOfCrane: { select: { name: true } },
                loadChartFileRef: true, loadChartFileName: true,
              },
            },
            rfq: { select: { rfqNumber: true } },
          },
          orderBy: { updatedAt: "desc" },
        })
      : [];
    if (!rfqRow) {
      await metaWhatsApp().sendText({ to, body: 'That RFQ was not found for your vendor account. Reply "menu" to see your RFQs.' }).catch(() => null);
      await setConversation(to, { state: "IDLE", context: Prisma.DbNull, vendorId, lastInboundAt: new Date() });
      return;
    }
    const withQuotes = threads.filter((t: any) => t.quotations.length > 0);
    if (withQuotes.length === 0) {
      await metaWhatsApp().sendText({ to, body: "No quote submitted yet for this RFQ. Reply \"menu\"." }).catch(() => null);
      await setConversation(to, { state: "IDLE", context: Prisma.DbNull, lastInboundAt: new Date() });
      return;
    }

    // Show ALL quotes directly, each in a neat formatted block.
    // For threads with a counter (WAITING_FOR_VENDOR + latest offeredBy=SML),
    // show both the vendor's offer and SML's counter side by side.
    const formatOne = (t: any) => {
      const latestQ = t.quotations[0];
      const hasCounter = t.status === "WAITING_FOR_VENDOR" && latestQ?.offeredBy === "SML";
      const vendorQuote = hasCounter
        ? t.quotations.find((q: any) => q.offeredBy === "VENDOR")
        : latestQ;
      const counterQuote = hasCounter ? latestQ : null;

      const baseView = formatQuotationView({
        rfqNumber: t.rfq.rfqNumber,
        crane: {
          craneCode: t.crane.craneCode,
          make: t.crane.make,
          model: t.crane.model,
          capacityT: t.crane.capacityT,
          typeOfCrane: t.crane.typeOfCrane,
        },
        rentalRate: vendorQuote.rentalRate,
        rateBasis: vendorQuote.rateBasis,
        mobilisationCharges: vendorQuote.mobilisationCharges,
        demobilisationCharges: vendorQuote.demobilisationCharges,
        taxBasis: vendorQuote.taxBasis,
        totalQuotedValue: vendorQuote.totalQuotedValue,
        calculationNote: vendorQuote.calculationNote,
        availabilityConfirmed: vendorQuote.availabilityConfirmed,
        availableFrom: vendorQuote.availableFrom,
        acceptsCommercialTerms: vendorQuote.acceptsCommercialTerms,
        deviationText: vendorQuote.deviationText,
        message: vendorQuote.message ?? vendorQuote.remarks,
        offeredBy: vendorQuote.offeredBy,
        status: vendorQuote.status,
        submittedAt: vendorQuote.submittedAt,
        threadStatus: t.status,
        threadClosedReason: t.closedReason,
        loadChartAttached: Boolean(t.crane.loadChartFileRef || t.crane.loadChartFileName),
      } as FormattableQuotation);

      if (!hasCounter || !counterQuote) return baseView;

      // Append SML's counter offer details.
      const basis = counterQuote.rateBasis === "PER_DAY" ? "per day" : "per month";
      const counterLines = [
        "",
        "──────────",
        "📤 SML's Counter Offer:",
        `Rate: ${formatInr(Number(counterQuote.rentalRate), 2)} ${basis}`,
        `GST: ${counterQuote.taxBasis === "INCLUSIVE_OF_GST" ? "GST included" : "GST extra"}`,
        `▶ Total: ${formatInr(Number(counterQuote.totalQuotedValue), 2)}`,
        counterQuote.message ? `Note: ${counterQuote.message}` : "",
        `Status: Countered — awaiting your response`,
      ].filter(Boolean);
      return baseView + "\n" + counterLines.join("\n");
    };

    const views = withQuotes.map(formatOne);
    // Send each quote as a separate message for readability.
    for (const view of views) {
      await metaWhatsApp().sendText({ to, body: view }).catch(() => null);
    }

    // Pending SML counters only exist while the RFQ is open.
    const counterThreads = rfqRow.status === "OPEN"
      ? withQuotes.filter(
          (t: any) => t.status === "WAITING_FOR_VENDOR" && t.quotations[0]?.offeredBy === "SML",
        )
      : [];

    if (counterThreads.length === 1) {
      // Unified counter card: amount + terms + DB-bound buttons in one message.
      const validated = await validateVendorCounter(counterThreads[0]!.id, vendorId);
      if (validated.ok) {
        await sendCounterSummaryButtons(to, vendorId, validated);
        return;
      }
      await metaWhatsApp().sendText({ to, body: validated.reason }).catch(() => null);
      await setConversation(to, { state: "IDLE", context: Prisma.DbNull, lastInboundAt: new Date() });
      return;
    }

    if (counterThreads.length > 1) {
      await sendCounterPickerList(to, counterThreads.map((t: any) => t.id));
      return;
    }

    // No counters — show only actions that are genuinely allowed right now.
    const mctx = makeActionContext("rfq_action", id);
    const canRevise = rfqRow.status === "OPEN" && withQuotes.some(
      (t: any) => t.status === "WAITING_FOR_SML" && t.quotations[0]?.status !== "WITHDRAWN",
    );
    const canQuoteAnother = rfqRow.status === "OPEN";
    const slugs: string[] = [];
    if (canRevise) slugs.push("revise");
    if (canQuoteAnother) slugs.push("quote_another");
    await setConversation(to, {
      state: ACTION_STATE.RFQ,
      context: { ...mctx, actions: slugs },
      vendorId,
      lastInboundAt: new Date(),
    });
    const buttons: Array<{ id: string; title: string }> = [];
    if (canRevise) buttons.push({ id: actionButtonId("rfq_action", id, "revise"), title: "Revise quote" });
    if (canQuoteAnother) buttons.push({ id: actionButtonId("rfq_action", id, "quote_another"), title: "Quote another crane" });
    buttons.push({ id: menuButtonId(mctx.menuId, "main"), title: "Main menu" });
    await metaWhatsApp().sendButtons({
      to,
      bodyText: "What would you like to do?",
      buttons,
    }).catch(async () => {
      const hints = buttons.filter((b) => !b.id.startsWith("menu:")).map((b, i) => `${i + 1} for ${b.title}`).join(", ");
      await metaWhatsApp().sendText({
        to,
        body: hints ? `Reply ${hints}, or "menu".` : 'Reply "menu" for options.',
      }).catch(() => null);
    });
    return;
  }

  if (action === "rfq_revise") {
    const threads = await prisma.quoteThread.findMany({
      where: { rfqId: id, vendorId, status: "WAITING_FOR_SML" },
      include: {
        quotations: { orderBy: { version: "desc" }, take: 1 },
        crane: { select: { craneCode: true, make: true, model: true, capacityT: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
    const revisable = threads.filter((t: any) => t.quotations.length > 0 && t.quotations[0].status !== "WITHDRAWN");
    if (revisable.length === 0) {
      await metaWhatsApp().sendText({
        to,
        body: "No quote found to revise for this RFQ. Reply \"menu\" for options.",
      }).catch(() => null);
      await setConversation(to, { state: "IDLE", context: null, lastInboundAt: new Date() });
      return;
    }

    if (revisable.length === 1) {
      await startReviseQuoteChat({ to, vendorId, contactName: name, quotationId: revisable[0].quotations[0].id, user: actor });
      return;
    }

    // Multiple revisable quotes: show a list to pick which one to revise.
    const rows = revisable.map((t: any) => {
      const q = t.quotations[0];
      // Title ≤24 chars (WhatsApp limit), description ≤72 chars.
      const title = (t.crane.craneCode || `${t.crane.make} ${t.crane.model}`.slice(0, 20)).slice(0, 24);
      const desc = [
        `${t.crane.make} ${t.crane.model}`.slice(0, 30),
        `${Number(t.crane.capacityT)}T`,
        `₹${Number(q.rentalRate).toLocaleString("en-IN")}/${q.rateBasis === "PER_DAY" ? "day" : "month"}`,
      ].filter(Boolean).join(" · ").slice(0, 72);
      return {
        id: `revise_quote:${q.id}`,
        title,
        description: desc,
      };
    });
    await setConversation(to, { state: "IDLE", context: null, lastInboundAt: new Date() });
    await metaWhatsApp().sendList({
      to,
      bodyText: `You have ${revisable.length} quotes you can revise. Select one:`,
      buttonText: "Select quote",
      sections: [{ title: "Revise quote", rows: rows.slice(0, 10) }],
    }).catch(async () => {
      const lines = revisable.slice(0, 10).map((t: any, i: number) => {
        const q = t.quotations[0];
        const craneLabel = [t.crane.craneCode, `${t.crane.make} ${t.crane.model}`].filter(Boolean).join(" ");
        return `${i + 1}. ${craneLabel} — ₹${Number(q.rentalRate).toLocaleString("en-IN")} ${q.rateBasis === "PER_DAY" ? "per day" : "per month"}`;
      }).join("\n");
      await metaWhatsApp().sendText({
        to,
        body: `Your quotes to revise:\n${lines}\n\nReply with a number (1-${Math.min(10, revisable.length)}) to revise that quote, or "menu".`,
      }).catch(() => null);
    });
    return;
  }

  // action === "rfq_respond_counter": show counter response options.
  if (action === "rfq_respond_counter") {
    // Find all threads with pending counters for this RFQ + vendor.
    const counterThreads = await prisma.quoteThread.findMany({
      where: {
        rfqId: id,
        vendorId,
        status: "WAITING_FOR_VENDOR",
        quotations: { some: { offeredBy: "SML" } },
      },
      include: {
        quotations: { orderBy: { version: "desc" }, take: 1 },
        crane: { select: { craneCode: true, make: true, model: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
    const withCounter = counterThreads.filter(
      (t: any) => t.quotations[0]?.offeredBy === "SML",
    );

    if (withCounter.length === 0) {
      await metaWhatsApp().sendText({ to, body: "No counter is waiting for your response on this RFQ right now. Reply \"menu\"." }).catch(() => null);
      await setConversation(to, { state: "IDLE", context: Prisma.DbNull, lastInboundAt: new Date() });
      return;
    }

    if (withCounter.length === 1) {
      const validated = await validateVendorCounter(withCounter[0]!.id, vendorId);
      if (validated.ok) {
        await sendCounterSummaryButtons(to, vendorId, validated);
      } else {
        await metaWhatsApp().sendText({ to, body: validated.reason }).catch(() => null);
        await setConversation(to, { state: "IDLE", context: Prisma.DbNull, lastInboundAt: new Date() });
      }
      return;
    }

    // Multiple counters — ask which crane first.
    await sendCounterPickerList(to, withCounter.map((t: any) => t.id));
    return;
  }

  // Legacy RFQ-level counter actions: resolve the latest counter from the
  // database and route through the same Confirm / Back flow as counter buttons.
  if (action === "rfq_accept_counter" || action === "rfq_decline_counter" || action === "rfq_counter_again") {
    const thread = await prisma.quoteThread.findFirst({
      where: { rfqId: id, vendorId, status: "WAITING_FOR_VENDOR" },
      include: { quotations: { orderBy: { version: "desc" }, take: 1 } },
      orderBy: { updatedAt: "desc" },
    });
    const quote = thread?.quotations[0];
    if (!thread || !quote || quote.offeredBy !== "SML") {
      await metaWhatsApp().sendText({
        to,
        body: "No counter from SML is waiting for your response on this RFQ right now. Reply \"menu\" for options.",
      }).catch(() => null);
      await setConversation(to, { state: "IDLE", context: Prisma.DbNull, lastInboundAt: new Date() });
      return;
    }
    const subAction = action === "rfq_accept_counter" ? "accept" : action === "rfq_decline_counter" ? "decline" : "revise";
    await handleCounterAction(to, vendorId, name, subAction, thread.id, quote.id, "start", actor);
    return;
  }

  // action === "rfq_quote_another": start quote flow directly, filtering out
  // cranes the vendor has already quoted on this RFQ.
  if (action === "rfq_quote_another") {
    const built = await buildQuoteFlowCraneList({ vendorId, phone: to, rfqId: id });
    if (!built) {
      await metaWhatsApp().sendText({ to, body: 'That RFQ is no longer open for quotations. Reply "menu" for options.' }).catch(() => null);
      await setConversation(to, { state: 'IDLE', context: null, lastInboundAt: new Date() });
      return;
    }
    // Exclude cranes the vendor already has a quote thread for.
    const quotedThreads = await prisma.quoteThread.findMany({
      where: { rfqId: id, vendorId },
      select: { craneId: true },
    });
    const alreadyQuoted = new Set(quotedThreads.map((t) => t.craneId));
    const filteredOptions = built.eligibleOptions.filter((opt) => !alreadyQuoted.has(opt.id));
    if (filteredOptions.length === 0) {
      await metaWhatsApp().sendText({
        to,
        body: `You have already quoted on all eligible cranes for this RFQ. Reply "menu" for options.`,
      }).catch(() => null);
      await setConversation(to, { state: 'IDLE', context: null, lastInboundAt: new Date() });
      return;
    }
    // If the suggested crane was already quoted, pick the first unquoted one.
    const filteredSuggested = built.suggestedOption && !alreadyQuoted.has(built.suggestedOption.id)
      ? built.suggestedOption
      : filteredOptions[0] ?? null;
    const { token, craneList, rfq } = built;
    await startQuoteTask({
      to,
      vendorId,
      name,
      rfqId: id,
      rfqNumber: rfq.rfqNumber ?? undefined,
      token,
      craneList,
      eligibleOptions: filteredOptions,
      suggestedOption: filteredSuggested,
      cranePicker: "all",
    });
    return;
  }

  // action === "rfq_quote": check if a quote already exists.
  const existingThreads = await prisma.quoteThread.findMany({
    where: { rfqId: id, vendorId },
    include: { quotations: { orderBy: { version: "desc" }, take: 1 } },
  });
  const hasQuote = existingThreads.some((t: any) => t.quotations.length > 0);
  if (hasQuote) {
    const canRevise = existingThreads.some(
      (t: any) => t.status === "WAITING_FOR_SML" && t.quotations[0]?.status !== "WITHDRAWN",
    );
    const mctx = makeActionContext("rfq_action", id);
    const slugs = canRevise ? ["view", "revise"] : ["view"];
    await setConversation(to, {
      state: ACTION_STATE.RFQ,
      context: { ...mctx, actions: slugs },
      vendorId,
      lastInboundAt: new Date(),
    });
    const buttons = [
      { id: actionButtonId("rfq_action", id, "view"), title: "View my quote" },
      ...(canRevise ? [{ id: actionButtonId("rfq_action", id, "revise"), title: "Revise quote" }] : []),
      { id: menuButtonId(mctx.menuId, "main"), title: "Main menu" },
    ];
    await metaWhatsApp().sendButtons({
      to,
      bodyText: "You have already submitted a quote for this RFQ. What would you like to do?",
      buttons,
    }).catch(async () => {
      await metaWhatsApp().sendText({
        to,
        body: canRevise
          ? "You have already submitted a quote for this RFQ. Reply 1 to View my quote, 2 to Revise quote, or \"menu\"."
          : "You have already submitted a quote for this RFQ and it is with SML. Reply 1 to View my quote, or \"menu\".",
      }).catch(() => null);
    });
    return;
  }

  const built = await buildQuoteFlowCraneList({ vendorId, phone: to, rfqId: id });
  if (!built) {
    await metaWhatsApp().sendText({ to, body: 'That RFQ is no longer open for quotations. Reply "menu" for options.' }).catch(() => null);
    await setConversation(to, { state: 'IDLE', context: null, lastInboundAt: new Date() });
    return;
  }
  const { token, craneList, eligibleOptions, suggestedOption, rfq } = built;
  await startQuoteTask({
    to,
    vendorId,
    name,
    rfqId: id,
    rfqNumber: rfq.rfqNumber ?? undefined,
    token,
    craneList,
    eligibleOptions,
    suggestedOption,
  });
}

/** Sends a paged list of states or cities for location picking. */
async function sendLocationPickerList(
  to: string,
  vendorId: string,
  craneId: string,
  mode: "state" | "city",
  page: number,
  stateCode?: string,
): Promise<void> {
  const PAGE_SIZE = 9; // leave 1 row for More/Back
  let items: Array<{ id: string; title: string; description?: string }> = [];
  let total = 0;
  let bodyText = "";
  let sectionTitle = "";

  if (mode === "state") {
    const states = await prisma.state.findMany({
      where: { isUnionTerritory: false },
      select: { code: true, name: true },
      orderBy: { name: "asc" },
    });
    total = states.length;
    const start = page * PAGE_SIZE;
    const visible = states.slice(start, start + PAGE_SIZE);
    items = visible.map((s) => ({
      id: `location_state:${craneId}:${s.code}`,
      title: s.name.slice(0, 24),
      description: "Select state, then city",
    }));
    bodyText = `Select the state for this crane's location.\n(Or paste a Google Maps link / place name instead.)`;
    sectionTitle = `States (${start + 1}-${start + visible.length} of ${total})`;
  } else {
    if (!stateCode) return;
    const state = await prisma.state.findUnique({ where: { code: stateCode } });
    if (!state) return;
    const { INDIAN_CITIES } = await import("../lib/indianCities");
    const cities = INDIAN_CITIES.filter((c) => c[0] === stateCode).map((c) => c[1]);
    total = cities.length;
    const start = page * PAGE_SIZE;
    const visible = cities.slice(start, start + PAGE_SIZE);
    items = visible.map((city) => ({
      id: `location_city:${craneId}:${stateCode}:${encodeURIComponent(city)}`,
      title: city.slice(0, 24),
      description: "",
    }));
    bodyText = `Select the city in ${state.name}:`;
    sectionTitle = `${state.name} (${start + 1}-${start + visible.length} of ${total})`;
  }

  const start = page * PAGE_SIZE;
  const hasNext = start + PAGE_SIZE < total;
  const hasPrev = page > 0;
  if (hasNext) {
    items.push({
      id: mode === "state"
        ? `location_page:${craneId}:state:${page + 1}`
        : `location_page:${craneId}:city:${stateCode}:${page + 1}`,
      title: "More…",
      description: `Showing ${start + 1}-${start + PAGE_SIZE} of ${total}`,
    });
  } else if (hasPrev) {
    items.push({
      id: mode === "state"
        ? `location_page:${craneId}:state:${page - 1}`
        : `location_page:${craneId}:city:${stateCode}:${page - 1}`,
      title: "← Back",
      description: `Showing ${start + 1}-${total} of ${total}`,
    });
  }

  await setConversation(to, {
    state: TASK_STATE.CRANE_LOCATION,
    context: makeStateContext("location_picker", { craneId, mode, stateCode, page }),
    vendorId,
    lastInboundAt: new Date(),
  });

  await metaWhatsApp().sendList({
    to,
    bodyText,
    buttonText: mode === "state" ? "Select state" : "Select city",
    sections: [{ title: sectionTitle.slice(0, 24), rows: items }],
  }).catch(async () => {
    await metaWhatsApp().sendText({
      to,
      body: `The list could not be shown. Please update the crane location in the SML portal: ${env.appUrl}`,
    }).catch(() => null);
  });
}

/** Handles a status picked from the selection list. Asks for the date if needed. */
async function handleStatusPick(to: string, vendorId: string, craneId: string, status: string): Promise<void> {
  if (!VENDOR_SELECTABLE_STATUSES.includes(status as any)) {
    await metaWhatsApp().sendText({ to, body: "That status is not valid. Please start again from the main menu." }).catch(() => null);
    await setConversation(to, { state: "IDLE", context: null, lastInboundAt: new Date() });
    return;
  }
  try {
    const crane = await prisma.crane.findFirst({ where: { id: craneId, vendorId } as any });
    if (!crane) throw new Error("Crane not found in your fleet");
    if (needsAvailableFrom(status as any)) {
      // Ask for the available-from date (mandatory for all statuses except AVAILABLE).
      await setConversation(to, {
        state: TASK_STATE.CRANE_STATUS_DATE,
        context: makeStateContext("crane_edit", { craneId, status }),
        vendorId,
        lastInboundAt: new Date(),
      });
      await metaWhatsApp().sendText({
        to,
        body: `Reply with the date (YYYY-MM-DD) this crane becomes available as ${CRANE_STATUS_LABELS[status as keyof typeof CRANE_STATUS_LABELS]}. Or "menu".`,
      }).catch(() => null);
      return;
    }
    // AVAILABLE: date is auto-set to today by the server.
    const actor: WhatsAppActor = { id: "whatsapp", email: "whatsapp@system", role: "vendor_user", vendorId };
    await updateCraneFromWhatsApp(crane, actor, { currentStatus: status });
    await metaWhatsApp().sendText({
      to,
      body: `Crane status updated to ${CRANE_STATUS_LABELS[status as keyof typeof CRANE_STATUS_LABELS]}. Reply "menu" for options.`,
    }).catch(() => null);
  } catch (e: any) {
    await metaWhatsApp().sendText({ to, body: `Could not update status: ${e?.message ?? "error"}. Reply "menu" for options.` }).catch(() => null);
  }
  await setConversation(to, { state: "IDLE", context: null, lastInboundAt: new Date() });
}

/** Handles a state picked from the location state list; shows cities for that state. */
async function handleLocationStatePick(to: string, vendorId: string, craneId: string, stateCode: string): Promise<void> {
  const state = await prisma.state.findUnique({ where: { code: stateCode } });
  if (!state) {
    await metaWhatsApp().sendText({ to, body: "State not found. Reply \"menu\"." }).catch(() => null);
    await setConversation(to, { state: "IDLE", context: null, lastInboundAt: new Date() });
    return;
  }
  const { INDIAN_CITIES } = await import("../lib/indianCities");
  const cities = INDIAN_CITIES.filter((c) => c[0] === stateCode).map((c) => c[1]);
  if (cities.length === 0) {
    await metaWhatsApp().sendText({ to, body: `No listed cities for ${state.name}. Please use the portal to update the location.` }).catch(() => null);
    await setConversation(to, { state: "IDLE", context: null, lastInboundAt: new Date() });
    return;
  }
  await sendLocationPickerList(to, vendorId, craneId, "city", 0, stateCode);
}

/** Handles a city picked from the location city list; updates the crane location. */
async function handleLocationCityPick(to: string, vendorId: string, craneId: string, stateCode: string, city: string): Promise<void> {
  try {
    const crane = await prisma.crane.findFirst({ where: { id: craneId, vendorId } as any });
    if (!crane) throw new Error("Crane not found in your fleet");
    const state = await prisma.state.findUnique({ where: { code: stateCode } });
    if (!state) throw new Error("State not found");
    const actor: WhatsAppActor = { id: "whatsapp", email: "whatsapp@system", role: "vendor_user", vendorId };
    await updateCraneFromWhatsApp(crane, actor, {
      currentLocation: city,
      stateCode,
    });
    await metaWhatsApp().sendText({
      to,
      body: `Location updated to ${city}, ${state.name}. Reply "menu" for options.`,
    }).catch(() => null);
  } catch (e: any) {
    await metaWhatsApp().sendText({ to, body: `Could not update location: ${e?.message ?? "error"}. Reply "menu" for options.` }).catch(() => null);
  }
  await setConversation(to, { state: "IDLE", context: null, lastInboundAt: new Date() });
}

/** Asks the user to paste a Google Maps link or place name for the location. */
async function handleLocationLink(to: string, vendorId: string, craneId: string): Promise<void> {
  await setConversation(to, {
    state: TASK_STATE.CRANE_LOCATION,
    context: makeStateContext("crane_edit", { craneId, awaitingLink: true }),
    vendorId,
    lastInboundAt: new Date(),
  });
  await metaWhatsApp().sendText({
    to,
    body: `Paste a Google Maps share link or a place name for this crane's location. Or reply "menu".`,
  }).catch(() => null);
}

/** Shows a single quote's full details (called from the quote picker list). */
async function handleViewQuotePick(to: string, vendorId: string, quotationId: string): Promise<void> {
  const quote = await prisma.quotation.findFirst({
    where: { id: quotationId, vendorId },
    include: {
      crane: {
        select: {
          craneCode: true, make: true, model: true, capacityT: true,
          typeOfCrane: { select: { name: true } },
          loadChartFileRef: true, loadChartFileName: true,
        },
      },
      rfq: { select: { rfqNumber: true } },
      thread: { select: { status: true, closedReason: true } },
    },
  });
  if (!quote) {
    await metaWhatsApp().sendText({ to, body: "That quote was not found. Reply \"menu\" for options." }).catch(() => null);
    return;
  }
  const view = formatQuotationView({
    rfqNumber: quote.rfq.rfqNumber,
    crane: {
      craneCode: quote.crane.craneCode,
      make: quote.crane.make,
      model: quote.crane.model,
      capacityT: quote.crane.capacityT,
      typeOfCrane: quote.crane.typeOfCrane,
    },
    rentalRate: quote.rentalRate,
    rateBasis: quote.rateBasis,
    mobilisationCharges: quote.mobilisationCharges,
    demobilisationCharges: quote.demobilisationCharges,
    taxBasis: quote.taxBasis,
    totalQuotedValue: quote.totalQuotedValue,
    calculationNote: quote.calculationNote,
    availabilityConfirmed: quote.availabilityConfirmed,
    availableFrom: quote.availableFrom,
    acceptsCommercialTerms: quote.acceptsCommercialTerms,
    deviationText: quote.deviationText,
    message: quote.message ?? quote.remarks,
    offeredBy: quote.offeredBy,
    status: quote.status,
    submittedAt: quote.submittedAt,
    threadStatus: quote.thread?.status,
    threadClosedReason: quote.thread?.closedReason,
    loadChartAttached: Boolean(quote.crane.loadChartFileRef || quote.crane.loadChartFileName),
  } as FormattableQuotation);
  await metaWhatsApp().sendText({ to, body: `${view}\n\nReply "menu" for options.` }).catch(() => null);
  await setConversation(to, { state: "IDLE", context: null, lastInboundAt: new Date() });
}

/** Starts the revise chat for a specific quote (called from the quote picker list). */
async function handleReviseQuotePick(to: string, vendorId: string, contactName: string, quotationId: string, actor: WhatsAppActor): Promise<void> {
  const q = await prisma.quotation.findFirst({
    where: { id: quotationId, vendorId },
    select: { id: true, threadId: true },
  });
  if (!q) {
    await metaWhatsApp().sendText({ to, body: 'That quote was not found for your vendor account. Reply "menu" for options.' }).catch(() => null);
    await setConversation(to, { state: "IDLE", context: Prisma.DbNull, lastInboundAt: new Date() });
    return;
  }
  await startReviseQuoteChat({ to, vendorId, contactName, quotationId: q.id, user: actor });
}

async function handleCounterPick(to: string, vendorId: string, _contactName: string, threadId: string, quotationId?: string): Promise<void> {
  await openValidatedCounterCard(to, vendorId, threadId, quotationId);
}

/** Shows a counter picker list (`counter_pick:<threadId>` rows work in any state). */
async function sendCounterPickerList(to: string, threadIds: string[]): Promise<void> {
  await setConversation(to, { state: "IDLE", context: Prisma.DbNull, lastInboundAt: new Date() });
  const rowsRaw = await prisma.quoteThread.findMany({
    where: { id: { in: threadIds.slice(0, 10) } },
    include: {
      quotations: { orderBy: { version: "desc" }, take: 1 },
      crane: { select: { craneCode: true, make: true, model: true, capacityT: true } },
    },
  });
  const byId = new Map(rowsRaw.map((t) => [t.id, t]));
  const ordered = threadIds.map((id) => byId.get(id)).filter((t): t is NonNullable<typeof t> => Boolean(t));
  const rows = ordered.map((t) => {
    const q = t.quotations[0];
    const basis = q?.rateBasis === "PER_DAY" ? "day" : "month";
    return {
      id: `counter_pick:${t.id}`,
      title: (t.crane.craneCode || `${t.crane.make} ${t.crane.model}`).slice(0, 24),
      description: `${t.crane.make} ${t.crane.model} · ₹${Number(q?.totalQuotedValue ?? 0).toLocaleString("en-IN")}/${basis}`.slice(0, 72),
    };
  });
  await metaWhatsApp().sendList({
    to,
    bodyText: `${ordered.length} quotes have counters from SML. Which crane?`,
    buttonText: "Select crane",
    sections: [{ title: "Countered cranes", rows }],
  }).catch(async () => {
    const lines = ordered.map((t, i) => `${i + 1}. ${fullCraneLabel(t.crane)} — ₹${Number(t.quotations[0]?.totalQuotedValue ?? 0).toLocaleString("en-IN")}`).join("\n");
    await metaWhatsApp().sendText({
      to,
      body: `Countered cranes:\n${lines}\n\nOpen this list in WhatsApp and tap a crane, or reply "menu" for options.`,
    }).catch(() => null);
  });
}

/**
 * Counter actions are two-step and DB-validated:
 * - `start` (Accept / Revise / Decline button, typed 1/2/3, legacy `rfq_*` action):
 *   validates against the DB and asks "Accept counter of ₹X?" with Confirm / Back.
 * - `confirm` (`counter_confirm:<action>:<threadId>:<quotationId>`): validates the
 *   exact counter quotationId against the DB again, then saves with real actor.
 */
async function handleCounterAction(
  to: string,
  vendorId: string,
  contactName: string,
  action: "accept" | "revise" | "decline",
  threadId: string,
  quotationId: string | undefined,
  step: "start" | "confirm",
  actor: WhatsAppActor,
): Promise<void> {
  const check = await validateVendorCounter(threadId, vendorId, quotationId);
  if (!check.ok) {
    await openValidatedCounterCard(
      to,
      vendorId,
      threadId,
      quotationId,
      step === "confirm" ? "Nothing was saved." : undefined,
    );
    return;
  }

  const { thread, quote, craneLabel } = check;
  const rfqNumber = thread.rfq.rfqNumber ?? "this RFQ";
  const total = formatInr(Number(quote.totalQuotedValue), 2);
  const basis = quote.rateBasis === "PER_DAY" ? "per day" : "per month";
  const summaryLines = [
    `Rate: ${formatInr(Number(quote.rentalRate), 2)} ${basis} (${quote.taxBasis === "INCLUSIVE_OF_GST" ? "GST included" : "GST extra"})`,
    `Mob/Demob: ${formatInr(Number(quote.mobilisationCharges ?? 0), 2)} / ${formatInr(Number(quote.demobilisationCharges ?? 0), 2)}`,
    `Total: ${total}`,
    `Crane: ${craneLabel}`,
    `RFQ: ${rfqNumber}`,
  ].join("\n");

  if (step === "start") {
    const bodyText =
      action === "accept"
        ? `Accept counter of ${total}?\n\n${summaryLines}\n\nSML will make the final award decision after you accept.`
        : action === "revise"
          ? `Revise quote on counter of ${total}?\n\n${summaryLines}\n\nSend a revised offer back to SML?`
          : `Decline counter of ${total}?\n\n${summaryLines}\n\nSML will only be notified after you confirm and give a reason.`;
    await setConversation(to, { state: "IDLE", context: Prisma.DbNull, vendorId, lastInboundAt: new Date() });
    await metaWhatsApp().sendButtons({
      to,
      bodyText,
      buttons: [
        { id: `counter_confirm:${action}:${thread.id}:${quote.id}`, title: "Confirm" },
        { id: `counter_back:${thread.id}:${quote.id}`, title: "Back" },
      ],
    }).catch(async () => {
      await metaWhatsApp().sendText({
        to,
        body: `${bodyText}\n\nUse the Confirm / Back buttons above, or reply "menu" to cancel.`,
      }).catch(() => null);
    });
    return;
  }

  if (action === "accept") {
    try {
      const { acceptCounter } = await import("./thread.service");
      await acceptCounter(thread.id, actor as any, { expectedVersion: thread.version });
      await setConversation(to, { state: "IDLE", context: Prisma.DbNull, vendorId, lastInboundAt: new Date() });
      await metaWhatsApp().sendText({
        to,
        body: `Counter accepted for ${rfqNumber} (${craneLabel}) at ${total}. SML will now make the award decision. Reply "menu" for options.`,
      }).catch(() => null);
    } catch (e: any) {
      await openValidatedCounterCard(to, vendorId, thread.id, undefined, undefined, e);
    }
    return;
  }

  if (action === "decline") {
    await setConversation(to, {
      state: TASK_STATE.COUNTER_DECLINE_REASON,
      context: {
        contextKind: "counter_decline",
        threadId: thread.id,
        quotationId: quote.id,
        rfqId: thread.rfqId,
        expiresAt: Number.MAX_SAFE_INTEGER,
      },
      vendorId,
      lastInboundAt: new Date(),
    });
    await metaWhatsApp().sendText({
      to,
      body: `Why are you declining SML's counter of ${total} for ${craneLabel}? Reply with a reason (e.g. "Rates too high", "Found own crane"). Reply "menu" or "cancel" to stop without declining.`,
    }).catch(() => null);
    return;
  }

  // action === "revise" — DB already checked above; start the counter revise summary.
  await startCounterReviseChat({
    to,
    vendorId,
    contactName,
    threadId: thread.id,
    quotationId: quote.id,
    user: actor,
  });
}

export async function handleInboundMessage(message: ParsedWhatsAppMessage): Promise<void> {
  const from = normaliseWhatsAppNumber(message.from) ?? digits(message.from);
  const text = (message.text || message.interactiveTitle || "").trim();
  const interactiveId = message.interactiveId ?? "";

  // Atomic dedupe: the unique (providerMessageId, kind) rejects duplicate
  // webhook deliveries before any message is sent or any save is attempted.
  const eventKey = { providerMessageId: message.providerMessageId, kind: message.kind };
  try {
    await prisma.whatsAppWebhookEvent.create({ data: { providerMessageId: message.providerMessageId, kind: message.kind, phone: from, payload: message as any } });
  } catch (err: any) {
    if (err?.code === "P2002") return;
    throw err;
  }

  // Record the contact's real last inbound message time on every genuine
  // inbound webhook (text, media, interactive tap, template quick-reply button
  // reply, location). Notification sends use this to decide session vs template.
  await prisma.whatsAppConversation.upsert({
    where: { phone: from },
    update: { lastInboundAt: message.timestamp },
    create: { phone: from, state: "IDLE", lastInboundAt: message.timestamp },
  });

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
  const actor: WhatsAppActor = { id: user.id, email: user.email, role: user.role, vendorId: vendor.id };

  // menu/cancel/reset works at every step. A template quick-reply button tap
  // carries its routing payload in interactiveId and is routed by payload,
  // never mistaken for the word "menu"/"start" if that is its button label.
  if (isMenu(text) && !(message.kind === "button" && interactiveId)) {
    await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
    if (convo.state === "IDLE" && env.whatsapp.flowMessageMode === "draft" && /^(hi|hello|hey|start)$/i.test(text)) {
      // Draft Flow testing: greeting starts Add crane in the configured mode.
      await startAddCraneTask(from, vendor.id, contact.name);
    } else {
      await sendMenu(from, contact.name, await countOpenRfqs(vendor.id), text.toLowerCase() === "cancel" ? "Cancelled." : undefined, vendor.id);
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  const now = Date.now();
  const decision = decideInboundAction({ state: convo.state, context: convo.context, interactiveId, text, now });
  // IDs that carry their own target record (row, counter offer, RFQ action,
  // confirm/back). Each handler re-checks the database, so they always win over
  // an in-progress wizard or stale session state.
  const isUniqueRowTap = /^(crane|rfq|counter):|^counter_|^rfq_action:|^(view_quote|revise_quote):/.test(interactiveId.trim());
  const chatCtx = convo.context as { contextKind?: string; counterThreadId?: string } | null;

  // Exclusive chat wizard: every field in chat, no Flow during this task.
  // Unique row / counter / RFQ button taps still win regardless of state.
  if (convo.state === CHAT_STATE && !isUniqueRowTap) {
    const counterChat = chatCtx?.contextKind === "chat" && Boolean(chatCtx.counterThreadId);
    if (!counterChat && !activeStateContext(convo.context, now, "chat")) {
      await sendExpiredMenu(from, contact.name, vendor.id, "That question has expired. Please start again from the main menu.");
    } else {
      await handleChatFlowReply({
        to: from,
        message,
        context: (convo.context ?? {}) as unknown as ChatContext,
        vendorId: vendor.id,
        contactName: contact.name,
        user: actor,
        sendMenuWithNote: async (note) => {
          await sendMenu(from, contact.name, await countOpenRfqs(vendor.id), note, vendor.id);
        },
      });
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // A Flow task context also expires; a late Flow completion gets a clear answer.
  if ((convo.state === "ADD_CRANE_FLOW") && !activeStateContext(convo.context, now, "add_crane_flow") && message.kind === "interactive_flow") {
    await sendExpiredMenu(from, contact.name, vendor.id, "That form session has expired. Please start again from the main menu.");
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // Typed main-menu numbers (1/2/3) only apply while the menu is live.
  if (
    convo.state === "IDLE"
    && decision.kind === "menu_action"
    && ["1", "2", "3"].includes(decision.action)
    && !activeStateContext(convo.context, now, "menu")
  ) {
    await sendExpiredMenu(from, contact.name, vendor.id, "That menu has expired. Please start again from the main menu.");
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  if (decision.kind === "expired") {
    await sendExpiredMenu(from, contact.name, vendor.id);
  } else if (decision.kind === "stale_button") {
    const savedCode = (convo.context as { craneCode?: string } | null | undefined)?.craneCode;
    if (convo.state === TASK_STATE.CRANE_SAVED && savedCode && /^chat_|^quote:/.test(interactiveId)) {
      await metaWhatsApp().sendText({ to: from, body: `${savedCode} is already saved. To change it, open My cranes.` }).catch(() => null);
    } else {
      await sendMenu(from, contact.name, await countOpenRfqs(vendor.id), decision.reason, vendor.id);
    }
  } else if (decision.kind === "list_select") {
    if (decision.list === "crane") {
      await selectCraneRow({ to: from, vendorId: vendor.id, name: contact.name, craneId: decision.id, now });
    } else {
      await selectRfqRow({ to: from, vendorId: vendor.id, name: contact.name, rfqId: decision.id, now });
    }
  } else if (decision.kind === "status_pick") {
    await handleStatusPick(from, vendor.id, decision.craneId, decision.status);
  } else if (decision.kind === "location_state_pick") {
    await handleLocationStatePick(from, vendor.id, decision.craneId, decision.stateCode);
  } else if (decision.kind === "location_city_pick") {
    await handleLocationCityPick(from, vendor.id, decision.craneId, decision.stateCode, decision.city);
  } else if (decision.kind === "location_link") {
    await handleLocationLink(from, vendor.id, decision.craneId);
  } else if (decision.kind === "location_page") {
    await sendLocationPickerList(from, vendor.id, decision.craneId, decision.mode, decision.page, decision.stateCode);
  } else if (decision.kind === "view_quote_pick") {
    await handleViewQuotePick(from, vendor.id, decision.quotationId);
  } else if (decision.kind === "revise_quote_pick") {
    await handleReviseQuotePick(from, vendor.id, contact.name, decision.quotationId, actor);
  } else if (decision.kind === "counter_action") {
    await handleCounterAction(
      from,
      vendor.id,
      contact.name,
      decision.action,
      decision.threadId,
      decision.quotationId,
      decision.step ?? "start",
      actor,
    );
  } else if (decision.kind === "counter_pick") {
    await handleCounterPick(from, vendor.id, contact.name, decision.threadId, decision.quotationId);
  } else if (decision.kind === "list_page") {
    const listId = (convo.context as { listId?: string } | null | undefined)?.listId;
    if (decision.list === "crane") await sendCraneList(from, vendor.id, decision.page, now, listId);
    else await sendRfqList(from, vendor.id, decision.page, now, listId);
  } else if (decision.kind === "list_invalid") {
    const prompt = decision.list === "crane"
      ? `Reply with a crane number (1-${decision.visibleCount}) or "menu".`
      : `Reply with an RFQ number (1-${decision.visibleCount}) or "menu".`;
    await metaWhatsApp().sendText({ to: from, body: prompt }).catch(() => null);
  } else if (decision.kind === "numbered_action") {
    const ctx = (convo.context ?? {}) as { craneId?: string; rfqId?: string; id?: string };
    await handleNumberedAction({
      to: from,
      vendorId: vendor.id,
      name: contact.name,
      action: decision.action,
      id: decision.id ?? String(ctx.craneId ?? ctx.rfqId ?? ctx.id ?? ""),
      actor,
    });
  } else if (decision.kind === "step_invalid") {
    const isCrane = decision.state === ACTION_STATE.CRANE;
    const choices = isCrane ? "1 Update status, 2 Update location" : "Tap a button above, or reply \"menu\".";
    await metaWhatsApp().sendText({ to: from, body: `Please choose one of: ${choices}` }).catch(() => null);
  } else if (decision.kind === "menu_action") {
    await handleMenuAction(from, decision.action, vendor.id, contact.name);
  }
  if (decision.kind !== "other") {
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  if (
    convo.state === TASK_STATE.CRANE_STATUS
    || convo.state === TASK_STATE.CRANE_STATUS_DATE
    || convo.state === TASK_STATE.CRANE_LOCATION
  ) {
    if (!activeStateContext(convo.context, now, "crane_edit")) {
      await sendExpiredMenu(from, contact.name, vendor.id, "That question has expired. Please start again from the main menu.");
      await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
      return;
    }
  }

  if (convo.state === TASK_STATE.COUNTER_DECLINE_REASON) {
    const dctx = convo.context as { contextKind?: string; threadId?: string } | null;
    if (dctx?.contextKind !== "counter_decline" || !dctx.threadId) {
      await setConversation(from, { state: "IDLE", context: Prisma.DbNull, vendorId: vendor.id, lastInboundAt: new Date() });
      await metaWhatsApp().sendText({ to: from, body: "That decline prompt is no longer active. Reply \"menu\" for options." }).catch(() => null);
      await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
      return;
    }
  }

  if (convo.state === TASK_STATE.CRANE_STATUS) {
    const craneId = String((convo.context as any)?.craneId ?? "");
    const { status, dateRaw } = parseStatusReply(text);
    if (!status || !VENDOR_SELECTABLE_STATUSES.includes(status as any)) {
      await metaWhatsApp().sendText({ to: from, body: statusPromptText() }).catch(() => null);
    } else {
      try {
        const crane = await prisma.crane.findFirst({ where: { id: craneId, vendorId: vendor.id } as any });
        if (!crane) throw new Error("Crane not found in your fleet");
        if (needsAvailableFrom(status as any)) {
          if (!dateRaw || !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
            await setConversation(from, { state: TASK_STATE.CRANE_STATUS_DATE, context: makeStateContext("crane_edit", { craneId, status }), vendorId: vendor.id, lastInboundAt: new Date() });
            await metaWhatsApp().sendText({ to: from, body: `Reply with the date (YYYY-MM-DD) this crane becomes available as ${CRANE_STATUS_LABELS[status as keyof typeof CRANE_STATUS_LABELS]}. Or "menu".` }).catch(() => null);
            await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
            return;
          }
          await updateCraneFromWhatsApp(crane, actor, { currentStatus: status, availableFrom: dateRaw });
        } else {
          await updateCraneFromWhatsApp(crane, actor, { currentStatus: status });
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
  if (convo.state === TASK_STATE.CRANE_STATUS_DATE) {
    const { craneId, status } = (convo.context ?? {}) as { craneId?: string; status?: string };
    try {
      const crane = await prisma.crane.findFirst({ where: { id: craneId, vendorId: vendor.id } as any });
      if (!crane) throw new Error("Crane not found in your fleet");
      await updateCraneFromWhatsApp(crane, actor, { currentStatus: status, availableFrom: text.trim() });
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

  // Counter decline reason input. Never expires by clock TTL; re-validates the
  // counter against the database right before closing so a newer counter or
  // parallel close is never overwritten.
  if (convo.state === TASK_STATE.COUNTER_DECLINE_REASON && interactiveId === "" && text.length > 0) {
    const ctx = convo.context as { threadId?: string; quotationId?: string; contextKind?: string } | null;
    const threadId = ctx?.contextKind === "counter_decline" ? ctx.threadId : undefined;
    if (!threadId) {
      await setConversation(from, { state: "IDLE", context: Prisma.DbNull, vendorId: vendor.id, lastInboundAt: new Date() });
      await metaWhatsApp().sendText({ to: from, body: "That decline prompt is no longer active. Reply \"menu\" for options." }).catch(() => null);
      await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
      return;
    }
    const check = await validateVendorCounter(threadId, vendor.id, ctx?.quotationId);
    if (!check.ok) {
      await openValidatedCounterCard(from, vendor.id, threadId, ctx?.quotationId, "The counter was not declined.");
      await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
      return;
    }
    try {
      const { closeThread } = await import("./thread.service");
      await closeThread(check.thread.id, actor as any, "decline", {
        expectedVersion: check.thread.version,
        reason: text,
      });
      await setConversation(from, { state: "IDLE", context: Prisma.DbNull, vendorId: vendor.id, lastInboundAt: new Date() });
      await metaWhatsApp().sendText({
        to: from,
        body: `Counter declined for ${check.thread.rfq.rfqNumber}. SML has been notified. Reply "menu" for options.`,
      }).catch(() => null);
    } catch (e: any) {
      const code = String(e?.code ?? "");
      if (code === "REASON_REQUIRED" || e?.name === "ZodError" || (e?.statusCode === 400 && /reason/i.test(String(e?.message ?? "")))) {
        await metaWhatsApp().sendText({
          to: from,
          body: "Please reply with a short reason for declining (a few words is fine), or reply \"menu\" to cancel.",
        }).catch(() => null);
      } else {
        const after = await validateVendorCounter(threadId, vendor.id);
        if (!after.ok) {
          await openValidatedCounterCard(from, vendor.id, threadId, undefined, "The counter was not declined.");
        } else {
          await setConversation(from, {
            state: TASK_STATE.COUNTER_DECLINE_REASON,
            context: {
              contextKind: "counter_decline",
              threadId: after.thread.id,
              quotationId: after.quote.id,
              rfqId: after.thread.rfqId,
              expiresAt: Number.MAX_SAFE_INTEGER,
            },
            vendorId: vendor.id,
            lastInboundAt: new Date(),
          });
          await metaWhatsApp().sendText({
            to: from,
            body: `Could not decline counter yet: ${friendlyError(e, "please try again")}. Reply with a reason to try again, or "menu" to cancel.`,
          }).catch(() => null);
        }
      }
    }
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // Location link text input (user pasted a Google Maps link or place name
  // while in the location update state).
  if (convo.state === TASK_STATE.CRANE_LOCATION && message.kind === "text" && text.length > 0) {
    const craneId = String((convo.context as any)?.craneId ?? "");
    try {
      const { previewCraneLocation } = await import("./locationPreview.service");
      const suggestion = await previewCraneLocation(text);
      if (!suggestion.latitude || !suggestion.longitude) {
        await metaWhatsApp().sendText({
          to: from,
          body: suggestion.note ?? "That link or place could not be resolved. Send a WhatsApp location pin, paste a Google Maps share link, or reply \"menu\".",
        }).catch(() => null);
        return;
      }
      const crane = await prisma.crane.findFirst({ where: { id: craneId, vendorId: vendor.id } as any });
      if (!crane) throw new Error("Crane not found in your fleet");
      const patch: { latitude: number; longitude: number; currentLocation?: string; stateCode?: string; pincode?: string | null } = {
        latitude: suggestion.latitude,
        longitude: suggestion.longitude,
      };
      if (suggestion.currentLocation) patch.currentLocation = suggestion.currentLocation;
      if (suggestion.stateCode) patch.stateCode = suggestion.stateCode;
      if (suggestion.pincode) patch.pincode = suggestion.pincode;
      await updateCraneFromWhatsApp(crane, actor, patch);
      const placeParts = [suggestion.currentLocation, suggestion.stateName].filter(Boolean).join(", ");
      await metaWhatsApp().sendText({
        to: from,
        body: `Location updated${placeParts ? ` to ${placeParts}` : ""}. Reply "menu" for options.`,
      }).catch(() => null);
    } catch (e: any) {
      await metaWhatsApp().sendText({ to: from, body: `Could not update location: ${e?.message ?? "error"}. Reply "menu".` }).catch(() => null);
    }
    await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  if (convo.state === TASK_STATE.CRANE_LOCATION && message.kind === "location") {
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
      await updateCraneFromWhatsApp(crane, actor, patch);
      await metaWhatsApp().sendText({ to: from, body: "Crane location updated. Reply \"menu\" for options." }).catch(() => null);
    } catch (e: any) {
      await metaWhatsApp().sendText({ to: from, body: `Could not update location: ${e?.message ?? "error"}` }).catch(() => null);
    }
    await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
    await prisma.whatsAppWebhookEvent.update({ where: { providerMessageId_kind: eventKey }, data: { processedAt: new Date() } }).catch(() => null);
    return;
  }

  // Flow replies (Add crane / Quote): the whole task completes here, final confirmation only.
  if (message.kind === "interactive_flow") {
    await handleFlowReply({
      from,
      flow: (message.flowResponse ?? {}) as Record<string, any>,
      convoContext: convo.context,
      vendorId: vendor.id,
      user: actor,
      eventKey,
    });
    return;
  }

  if (message.kind === "location") {
    // A location shared outside the update flow: store the pin and ask which
    // crane to update with it.
    const lat = Number(message.location?.latitude);
    const lng = Number(message.location?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      const cranes = await prisma.crane.findMany({
        where: { vendorId: vendor.id, isActive: true },
        select: { id: true, craneCode: true, make: true, model: true, capacityT: true, currentStatus: true },
        orderBy: { craneCode: "asc" },
        take: 100,
      });
      if (cranes.length === 0) {
        await metaWhatsApp().sendText({ to: from, body: "Location received, but you have no cranes in your fleet. Add a crane first." }).catch(() => null);
        await setConversation(from, { state: "IDLE", context: null, lastInboundAt: new Date() });
      } else {
        // Use a proper ListContext so row taps resolve, with the pending pin embedded.
        const listCtx = makeListContext("crane", cranes.map((c) => c.id), 0, Date.now());
        const context = { ...listCtx, pendingLocation: { latitude: lat, longitude: lng } };
        await setConversation(from, { state: LIST_STATE.CRANES, context: context as any, vendorId: vendor.id, lastInboundAt: new Date() });
        const rows = cranes.slice(0, 10).map((c) => ({
          id: listRowId("crane", c.id),
          title: (c.craneCode || `${c.make} ${c.model}`).slice(0, 24),
          description: `${c.make} ${c.model} · ${Number(c.capacityT)}T`.slice(0, 72),
        }));
        await metaWhatsApp().sendList({
          to: from,
          bodyText: `Location received! Select which crane to update with this location:`,
          buttonText: "Select crane",
          sections: [{ title: "Your cranes", rows }],
        }).catch(async () => {
          const lines = cranes.slice(0, 10).map((c, i) => `${i + 1}. ${c.craneCode || `${c.make} ${c.model}`}`).join("\n");
          await metaWhatsApp().sendText({ to: from, body: `Location received! Reply with a crane number:\n${lines}` }).catch(() => null);
        });
      }
    }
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
  const updated = await prisma.whatsAppMessageDelivery.update({
    where: { messageId: status.id },
    data: { status: status.status, error, toPhone: status.recipientId ?? undefined },
  }).catch(() => null);
  if (updated && status.status === "failed") {
    console.error(`[whatsapp] delivery failed (${updated.kind}) message=${status.id} error=${error ?? "unknown"}`);
    await recordAudit({
      entity: updated.threadId ? "quote_thread" : "rfq",
      entityId: updated.threadId ?? updated.rfqId ?? updated.id,
      action: "whatsapp.delivery_failed",
      newValue: { kind: updated.kind, messageId: status.id, error, toPhone: updated.toPhone },
    }).catch(() => null);
  }
}
