import { prisma } from "../lib/database";
import { recordAudit } from "./audit.service";
import { metaWhatsApp } from "../lib/metaWhatsApp";
import {
  VENDOR_SELECTABLE_STATUSES,
  CRANE_STATUS_LABELS,
  needsAvailableFrom,
  keepsAvailableFrom,
} from "../lib/craneStatus";
import { parseDateInput, startOfUtcDay, todayUtcMidnight } from "../lib/dates";
import { createCrane } from "./crane.service";
import { ensureThreadForCrane, previewOffer, appendOffer } from "./thread.service";
import {
  capacityField,
  yomField,
  serialRegistrationField,
  pincodeField,
  createCraneSchema,
} from "../validation/craneFields";
import { previewOfferSchema } from "../validation/threadFields";
import type { ParsedWhatsAppMessage } from "./whatsapp.service";

/**
 * Chat fallback when Meta refuses a Flow message (e.g. error 139000 before
 * business verification or for a number that is not a Flow tester).
 *
 * The Flow remains the first choice: callers only start this wizard after
 * `sendWhatsAppFlow` returns `sent: false`. Every field matches the Flow JSON,
 * every fixed choice is sent as buttons or a list, and saving goes through the
 * exact same portal services (`createCrane`, `previewOffer`, `appendOffer`) and
 * validations as a Flow submission.
 */

export const CHAT_STATE = "CHAT_FLOW";

export const MENU_ID = {
  RFQS: "menu_my_rfqs",
  CRANES: "menu_my_cranes",
  ADD_CRANE: "menu_add_crane",
  ADD_ANOTHER: "add_another_crane",
  MAIN_MENU: "main_menu",
  SKIP_PIN: "skip_pin",
  SKIP_CHART: "skip_chart",
} as const;

export type ChatKind = "add_crane" | "quote";

export const ADD_CRANE_STEPS = [
  "typeOfCraneCode",
  "make",
  "model",
  "capacityT",
  "mainBoomM",
  "yom",
  "serialRegistrationNo",
  "currentStatus",
  "availableFrom",
  "currentLocation",
  "stateCode",
  "pincode",
] as const;

export const QUOTE_STEPS = [
  "craneId",
  "rentalRate",
  "rateBasis",
  "mobilisationCharges",
  "demobilisationCharges",
  "taxBasis",
  "availabilityConfirmed",
  "availableFrom",
  "deviationText",
  "message",
] as const;

export interface ChatContext {
  kind: ChatKind;
  step: string;
  values: Record<string, string>;
  page?: number;
  returnToSummary?: boolean;
  rfqId?: string;
  rfqNumber?: string;
  startDateTbc?: boolean;
  craneOptions?: Array<{ id: string; title: string; description?: string }>;
  craneLabel?: string;
  craneStatus?: string;
  error?: string;
}

export interface ChatActor {
  id: string;
  email?: string | null;
  role: string;
  vendorId?: string | null;
}

export interface ChatReplyInput {
  to: string;
  message: ParsedWhatsAppMessage;
  context: ChatContext;
  vendorId: string;
  contactName: string;
  user: ChatActor;
}

type Choice = { id: string; title: string; description?: string };
type ValidationResult = { ok: true; value: string } | { ok: false; error: string };

const CANCEL_HINT = 'Reply "cancel" or "menu" at any time.';
const LIST_PAGE_SIZE = 9; // Meta allows 10 list rows; reserve one for "More".

export async function saveChatState(
  phone: string,
  state: string,
  context: ChatContext | null,
  vendorId: string,
): Promise<void> {
  await prisma.whatsAppConversation.upsert({
    where: { phone },
    create: { phone, state, vendorId, context: (context as any) ?? undefined, lastInboundAt: new Date() },
    update: { state, vendorId, context: (context as any) ?? undefined, lastInboundAt: new Date() },
  });
}

export async function resetChatState(phone: string): Promise<void> {
  await prisma.whatsAppConversation.update({
    where: { phone },
    data: { state: "IDLE", context: undefined, lastInboundAt: new Date() },
  }).catch(() => null);
}

export async function promptAfterCraneSaved(to: string, vendorId: string, crane: any, context: any) {
  await saveChatState(to, "ADD_CRANE_PIN", { ...context, craneId: crane.id, craneCode: crane.craneCode } as any, vendorId);
  const msg = `Crane saved: ${crane.craneCode ?? crane.id} (${crane.make} ${crane.model}, ${crane.capacityT}T).`;
  await metaWhatsApp().sendButtons({
    to,
    bodyText: `${msg}\n\nSend your crane location pin now (optional), or skip.`,
    buttons: [
      { id: MENU_ID.SKIP_PIN, title: "Skip location" },
      { id: MENU_ID.ADD_ANOTHER, title: "Add another" },
      { id: MENU_ID.MAIN_MENU, title: "Main menu" },
    ],
  }).catch(async () => {
    await metaWhatsApp().sendText({ to, body: `${msg}\n\nSend location pin now (optional) or reply "skip". Reply "menu" for options.` }).catch(() => null);
  });
}

export async function promptForLoadChart(to: string, vendorId: string, context: any) {
  await saveChatState(to, "ADD_CRANE_CHART", context as any, vendorId);
  await metaWhatsApp().sendButtons({
    to,
    bodyText: "Upload load chart as PDF/JPG/PNG now (optional). You can skip and upload later in portal.",
    buttons: [
      { id: MENU_ID.SKIP_CHART, title: "Skip chart" },
      { id: MENU_ID.ADD_ANOTHER, title: "Add another" },
      { id: MENU_ID.MAIN_MENU, title: "Main menu" },
    ],
  }).catch(async () => {
    await metaWhatsApp().sendText({ to, body: "Upload load chart as PDF/JPG/PNG now (optional), or reply \"skip\". Reply \"menu\" for options." }).catch(() => null);
  });
}

/** Returns the next step, skipping conditional fields that do not apply. */
export function nextChatStep(ctx: ChatContext, after: string): string | null {
  const steps = ctx.kind === "add_crane" ? ADD_CRANE_STEPS : QUOTE_STEPS;
  const index = steps.indexOf(after as any);
  for (let i = index + 1; i < steps.length; i++) {
    const step = steps[i];
    if (step === "availableFrom" && ctx.kind === "add_crane") {
      if (!keepsAvailableFrom(ctx.values.currentStatus)) continue;
    }
    if (step === "availableFrom" && ctx.kind === "quote") {
      const optional = ctx.values.availabilityConfirmed === "false" || ctx.craneStatus === "RESERVED";
      if (!optional) continue;
    }
    return step;
  }
  return null;
}

async function sendChoice(
  to: string,
  prompt: string,
  choices: Choice[],
  page: number,
  buttonText: string,
): Promise<number> {
  const start = page * LIST_PAGE_SIZE;
  const visible = choices.slice(start, start + LIST_PAGE_SIZE);
  const hasMore = start + LIST_PAGE_SIZE < choices.length;
  const rows = visible.map((c) => ({
    id: `chat_choice:${c.id}`,
    title: c.title.slice(0, 24),
    ...(c.description ? { description: c.description.slice(0, 72) } : {}),
  }));
  if (hasMore) rows.push({ id: "chat_more", title: "More options", description: `Showing ${start + 1}-${start + visible.length} of ${choices.length}` });

  const body = `${prompt}\n\n${CANCEL_HINT}`;
  if (choices.length <= 3 && !hasMore) {
    await metaWhatsApp().sendButtons({
      to,
      bodyText: body,
      buttons: choices.map((c) => ({ id: `chat_choice:${c.id}`, title: c.title.slice(0, 20) })),
    }).catch(async () => {
      await metaWhatsApp().sendText({ to, body: `${body}\n${choices.map((c, i) => `${i + 1}. ${c.title}`).join("\n")}` }).catch(() => null);
    });
  } else {
    await metaWhatsApp().sendList({
      to,
      bodyText: body,
      buttonText: buttonText.slice(0, 20),
      sections: [{ title: "Choose", rows }],
    }).catch(async () => {
      await metaWhatsApp().sendText({ to, body: `${body}\n${visible.map((c, i) => `${start + i + 1}. ${c.title}`).join("\n")}${hasMore ? "\nReply \"more\" for more options" : ""}` }).catch(() => null);
    });
  }
  return page;
}

async function choicesForStep(ctx: ChatContext): Promise<{ choices: Choice[]; prompt: string; buttonText: string }> {
  const step = ctx.step;
  if (ctx.kind === "add_crane") {
    if (step === "typeOfCraneCode") {
      const types = await prisma.craneType.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } });
      return { choices: types.map((t) => ({ id: t.code, title: t.name })), prompt: "Which crane type?", buttonText: "Crane type" };
    }
    if (step === "currentStatus") {
      return {
        choices: VENDOR_SELECTABLE_STATUSES.map((s) => ({ id: s, title: CRANE_STATUS_LABELS[s] ?? s })),
        prompt: "What is the crane's current status?",
        buttonText: "Status",
      };
    }
    if (step === "stateCode") {
      const states = await prisma.state.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } });
      return { choices: states.map((s) => ({ id: s.code, title: s.name })), prompt: "Which state is the crane in?", buttonText: "State" };
    }
  } else {
    if (step === "craneId") {
      return {
        choices: (ctx.craneOptions ?? []).map((c) => ({ id: c.id, title: c.title, description: c.description })),
        prompt: `Select a crane to quote for ${ctx.rfqNumber ?? "this RFQ"}:`,
        buttonText: "Select crane",
      };
    }
    if (step === "rateBasis") {
      return { choices: [{ id: "PER_MONTH", title: "Per month" }, { id: "PER_DAY", title: "Per day" }], prompt: "Is the rental rate per month or per day?", buttonText: "Rate basis" };
    }
    if (step === "taxBasis") {
      return { choices: [{ id: "EXCLUSIVE_OF_GST", title: "GST extra" }, { id: "INCLUSIVE_OF_GST", title: "GST included" }], prompt: "Is GST included in your rate?", buttonText: "Tax basis" };
    }
    if (step === "availabilityConfirmed") {
      return { choices: [{ id: "true", title: "Yes, available" }, { id: "false", title: "No / tentative" }], prompt: "Is this crane available for the full requirement?", buttonText: "Availability" };
    }
  }
  return { choices: [], prompt: "", buttonText: "Choose" };
}

function textPrompt(ctx: ChatContext): string {
  const step = ctx.step;
  const position = ctx.kind === "add_crane" ? ADD_CRANE_STEPS.indexOf(step as any) + 1 : QUOTE_STEPS.indexOf(step as any) + 1;
  const total = ctx.kind === "add_crane" ? ADD_CRANE_STEPS.length : QUOTE_STEPS.length;
  const prefix = `Step ${position}/${total}: `;
  if (ctx.kind === "add_crane") {
    switch (step) {
      case "make": return `${prefix}Enter the crane make (e.g. Tata, Liebherr).`;
      case "model": return `${prefix}Enter the crane model.`;
      case "capacityT": return `${prefix}Enter the capacity in tonnes (e.g. 80).`;
      case "mainBoomM": return `${prefix}Enter the main boom length in metres (e.g. 60).`;
      case "yom": return `${prefix}Enter the year of manufacture (e.g. 2019).`;
      case "serialRegistrationNo": return `${prefix}Enter the serial or registration number (at least 4 characters).`;
      case "availableFrom": return needsAvailableFrom(ctx.values.currentStatus)
        ? `${prefix}Enter the date (YYYY-MM-DD) this crane becomes available.`
        : `${prefix}Enter the date (YYYY-MM-DD) this crane becomes available, or reply "skip".`;
      case "currentLocation": return `${prefix}Enter the crane's current location (city/area).`;
      case "pincode": return `${prefix}Enter the 6-digit pincode, or reply "skip".`;
    }
  } else {
    switch (step) {
      case "rentalRate": return `${prefix}Enter the rental rate in rupees (e.g. 450000).`;
      case "mobilisationCharges": return `${prefix}Enter mobilisation charges in rupees, or "0".`;
      case "demobilisationCharges": return `${prefix}Enter demobilisation charges in rupees, or "0".`;
      case "availableFrom": return `${prefix}Enter the date (YYYY-MM-DD) this crane becomes available, or reply "skip".`;
      case "deviationText": return `${prefix}Enter any deviation from the commercial/technical terms, or reply "skip".`;
      case "message": return `${prefix}Enter any message for SML, or reply "skip".`;
    }
  }
  return `${prefix}Enter a value.`;
}

/** Pure portal-rule validation for one chat field (reuses the portal's zod schemas). */
export function validateChatValue(ctx: ChatContext, step: string, raw: string): ValidationResult {
  const value = raw.trim();
  const optionalSkip = ["pincode", "deviationText", "message"].includes(step)
    || (step === "availableFrom" && (ctx.kind === "quote" || !needsAvailableFrom(ctx.values.currentStatus)))
    || ((step === "mobilisationCharges" || step === "demobilisationCharges") && value.toLowerCase() === "skip");
  const isSkip = value.toLowerCase() === "skip" || value.toLowerCase() === "none";
  if (isSkip) {
    if (!optionalSkip) return { ok: false, error: "This field is required. Enter a value." };
    return { ok: true, value: "" };
  }

  if (ctx.kind === "add_crane") {
    const fieldSchema = (createCraneSchema.shape as Record<string, any>)[step];
    const validators: Record<string, any> = {
      capacityT: capacityField,
      yom: yomField,
      serialRegistrationNo: serialRegistrationField,
      pincode: pincodeField,
    };
    const schema = validators[step] ?? fieldSchema;
    if (!schema) return { ok: false, error: `Unknown field: ${step}` };
    const parsed = schema.safeParse(value);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid value" };
    if (step === "availableFrom") {
      const date = parseDateInput(value);
      if (!date || Number.isNaN(date.getTime())) return { ok: false, error: "Enter a valid date (YYYY-MM-DD)" };
      if (startOfUtcDay(date) < todayUtcMidnight()) return { ok: false, error: "The available-from date must be today or later" };
    }
    return { ok: true, value };
  }

  const offerSchema = (previewOfferSchema.shape as Record<string, any>)[step];
  if (!offerSchema) return { ok: false, error: `Unknown field: ${step}` };
  const parsed = offerSchema.safeParse(value);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid value" };
  if (step === "availableFrom" && value) {
    const date = parseDateInput(value);
    if (!date || Number.isNaN(date.getTime())) return { ok: false, error: "Enter a valid date (YYYY-MM-DD)" };
    if (startOfUtcDay(date) < todayUtcMidnight()) return { ok: false, error: "The available-from date must be today or later" };
  }
  return { ok: true, value };
}

/** Sends the prompt for `ctx.step` and returns the updated context (page, error). */
export async function promptChatStep(to: string, ctx: ChatContext): Promise<ChatContext> {
  const { choices, prompt, buttonText } = await choicesForStep(ctx);
  const next: ChatContext = { ...ctx, error: undefined };
  if (choices.length > 0) {
    next.page = await sendChoice(to, prompt, choices, ctx.page ?? 0, buttonText);
  } else {
    const errorLine = ctx.error ? `\n${ctx.error}` : "";
    await metaWhatsApp().sendText({ to, body: `${textPrompt(ctx)}${errorLine}\n\n${CANCEL_HINT}` }).catch(() => null);
  }
  return next;
}

export async function startAddCraneChat(input: {
  to: string;
  vendorId: string;
  contactName: string;
  context?: Record<string, any>;
  flowError?: string;
}): Promise<void> {
  const ctx: ChatContext = {
    kind: "add_crane",
    step: ADD_CRANE_STEPS[0],
    values: {},
    rfqId: input.context?.rfqId ?? null,
  };
  await saveChatState(input.to, CHAT_STATE, ctx, input.vendorId);
  await metaWhatsApp().sendText({
    to: input.to,
    body: `Hi ${input.contactName}, the crane form could not open${input.flowError ? ` (${input.flowError})` : ""}, so let's add the crane step by step in chat.`,
  }).catch(() => null);
  const updated = await promptChatStep(input.to, ctx);
  await saveChatState(input.to, CHAT_STATE, updated, input.vendorId);
}

export async function startQuoteChat(input: {
  to: string;
  vendorId: string;
  contactName: string;
  rfqId: string;
  rfqNumber?: string;
  craneOptions: Array<{ id: string; title: string; description?: string }>;
  flowError?: string;
  startStep?: string;
  values?: Record<string, string>;
  craneId?: string;
  craneLabel?: string;
  craneStatus?: string;
}): Promise<void> {
  const ctx: ChatContext = {
    kind: "quote",
    step: input.startStep ?? QUOTE_STEPS[0],
    values: input.values ?? {},
    rfqId: input.rfqId,
    rfqNumber: input.rfqNumber,
    craneOptions: input.craneOptions,
    craneLabel: input.craneLabel,
    craneStatus: input.craneStatus,
  };
  await saveChatState(input.to, CHAT_STATE, ctx, input.vendorId);
  if (input.flowError) {
    await metaWhatsApp().sendText({
      to: input.to,
      body: `Hi ${input.contactName}, the quote form could not open (${input.flowError}), so let's submit the quote step by step in chat.`,
    }).catch(() => null);
  }
  const updated = await promptChatStep(input.to, ctx);
  await saveChatState(input.to, CHAT_STATE, updated, input.vendorId);
}

function addCranePayload(ctx: ChatContext, vendorId: string) {
  const v = ctx.values;
  return {
    typeOfCraneCode: v.typeOfCraneCode ?? "",
    make: v.make ?? "",
    model: v.model ?? "",
    capacityT: v.capacityT,
    mainBoomM: v.mainBoomM,
    yom: v.yom,
    serialRegistrationNo: v.serialRegistrationNo ?? "",
    currentStatus: v.currentStatus ?? "",
    availableFrom: v.availableFrom || null,
    currentLocation: v.currentLocation ?? "",
    stateCode: (v.stateCode ?? "").toUpperCase(),
    pincode: v.pincode || null,
    vendorId,
  };
}

async function sendSummary(to: string, vendorId: string, ctx: ChatContext, user: ChatActor): Promise<void> {
  let body: string;
  let buttons: Array<{ id: string; title: string }>;
  if (ctx.kind === "add_crane") {
    const v = ctx.values;
    body = [
      "Add crane summary — please confirm:",
      `Type: ${v.typeOfCraneCode}`,
      `Make / Model: ${v.make} ${v.model}`,
      `Capacity: ${v.capacityT}T · Main boom: ${v.mainBoomM}m`,
      `YOM: ${v.yom} · Serial: ${v.serialRegistrationNo}`,
      `Status: ${CRANE_STATUS_LABELS[v.currentStatus as keyof typeof CRANE_STATUS_LABELS] ?? v.currentStatus}${v.availableFrom ? ` (from ${v.availableFrom})` : ""}`,
      `Location: ${v.currentLocation}, ${v.stateCode}${v.pincode ? ` · ${v.pincode}` : ""}`,
      `\n${CANCEL_HINT}`,
    ].join("\n");
    buttons = [
      { id: "chat_crane_save", title: "Save crane" },
      { id: "chat_edit", title: "Edit details" },
      { id: MENU_ID.MAIN_MENU, title: "Main menu" },
    ];
  } else {
    const v = ctx.values;
    let totalLine = "Total: see portal";
    let warnings = "";
    try {
      const rfq = await prisma.rfq.findUnique({ where: { id: ctx.rfqId }, select: { id: true } });
      if (rfq) {
        await ensureThreadForCrane(ctx.rfqId!, vendorId, v.craneId);
        const thread = await prisma.quoteThread.findUnique({
          where: { rfqId_vendorId_craneId: { rfqId: ctx.rfqId!, vendorId, craneId: v.craneId } },
          select: { id: true, version: true, status: true, quotations: { orderBy: { version: "desc" }, take: 1, select: { offeredBy: true } } },
        });
        if (thread) {
          const offer = {
            rentalRate: Number(v.rentalRate),
            rateBasis: v.rateBasis,
            mobilisationCharges: Number(v.mobilisationCharges || 0),
            demobilisationCharges: Number(v.demobilisationCharges || 0),
            taxBasis: v.taxBasis,
            availabilityConfirmed: v.availabilityConfirmed === "true",
            availableFrom: v.availableFrom || null,
            deviationText: v.deviationText || null,
            message: v.message || null,
            onBehalfOfVendor: false,
          };
          const preview = await previewOffer(thread.id, user as any, offer);
          const total = (preview as any)?.result?.totalQuotedValue ?? (preview as any)?.totalQuotedValue;
          if (total !== undefined) totalLine = `Total: ${total}`;
          warnings = ((preview as any)?.result?.warnings ?? (preview as any)?.warnings ?? []).map((w: any) => `- ${w.message}`).join("\n");
        }
      }
    } catch (err: any) {
      totalLine = `Total: could not preview (${err?.message ?? "error"})`;
    }
    body = [
      `Quote summary for ${ctx.rfqNumber ?? "this RFQ"} — please confirm:`,
      `Crane: ${ctx.craneLabel ?? v.craneId}`,
      `Rate: ${v.rentalRate} ${v.rateBasis === "PER_DAY" ? "per day" : "per month"}`,
      `Mob: ${v.mobilisationCharges || 0} · Demob: ${v.demobilisationCharges || 0}`,
      `Tax: ${v.taxBasis === "INCLUSIVE_OF_GST" ? "GST included" : "GST extra"}`,
      `Available: ${v.availabilityConfirmed === "true" ? "yes" : "no / tentative"}${v.availableFrom ? ` (from ${v.availableFrom})` : ""}`,
      v.deviationText ? `Deviations: ${v.deviationText}` : "",
      v.message ? `Message: ${v.message}` : "",
      totalLine,
      warnings ? `\nWarnings:\n${warnings}` : "",
      `\nSend this quote? ${CANCEL_HINT}`,
    ].filter(Boolean).join("\n");
    buttons = [
      { id: "chat_quote_send", title: "Send quote" },
      { id: "chat_quote_edit", title: "Edit" },
      { id: MENU_ID.MAIN_MENU, title: "Main menu" },
    ];
  }
  await saveChatState(to, CHAT_STATE, { ...ctx, step: "summary", error: undefined }, vendorId);
  await metaWhatsApp().sendButtons({ to, bodyText: body.slice(0, 4000), buttons }).catch(async () => {
    await metaWhatsApp().sendText({ to, body: `${body.slice(0, 4000)}\nReply SEND to confirm, EDIT to change a field, or "menu".` }).catch(() => null);
  });
}

async function sendEditChoices(to: string, vendorId: string, ctx: ChatContext): Promise<void> {
  const labels: Record<string, string> = {
    typeOfCraneCode: "Crane type",
    make: "Make",
    model: "Model",
    capacityT: "Capacity (T)",
    mainBoomM: "Main boom (m)",
    yom: "Year of manufacture",
    serialRegistrationNo: "Serial / registration",
    currentStatus: "Status",
    availableFrom: "Available from",
    currentLocation: "Location",
    stateCode: "State",
    pincode: "Pincode",
    craneId: "Crane",
    rentalRate: "Rental rate",
    rateBasis: "Rate basis",
    mobilisationCharges: "Mobilisation",
    demobilisationCharges: "Demobilisation",
    taxBasis: "Tax basis",
    availabilityConfirmed: "Availability",
    deviationText: "Deviations",
    message: "Message",
  };
  const steps = ctx.kind === "add_crane" ? ADD_CRANE_STEPS : QUOTE_STEPS;
  const fields = steps.filter((s) => s !== "craneId" || ctx.kind === "quote");
  const rows = fields.map((s) => ({ id: `chat_edit:${s}`, title: labels[s] ?? s }));
  await metaWhatsApp().sendList({
    to,
    bodyText: `Which field do you want to change?\n\n${CANCEL_HINT}`,
    buttonText: "Choose field",
    sections: [{ title: "Edit", rows: rows.slice(0, 10) }],
  }).catch(async () => {
    await metaWhatsApp().sendText({
      to,
      body: `Reply with the field name to edit: ${fields.join(", ")}. Or "menu".`,
    }).catch(() => null);
  });
  await saveChatState(to, CHAT_STATE, ctx, vendorId);
}

async function saveCraneFromChat(input: ChatReplyInput): Promise<void> {
  const { to, vendorId, user, context } = input;
  try {
    const crane = await createCrane(addCranePayload(context, vendorId), user as any);
    await recordAudit({
      action: "whatsapp.crane_created",
      entity: "crane",
      entityId: crane.id,
      actor: user as any,
      newValue: { source: "whatsapp_chat", phone: to },
    }).catch(() => null);
    await promptAfterCraneSaved(to, vendorId, crane, { rfqId: context.rfqId ?? null });
  } catch (err: any) {
    const fieldPath = String(err?.details?.[0]?.path ?? "");
    const field = fieldPath.split(".")[0];
    const message = err?.details?.[0]?.message || err?.message || "Could not save crane.";
    if (field && (ADD_CRANE_STEPS as readonly string[]).includes(field)) {
      const next: ChatContext = { ...context, step: field, values: { ...context.values }, error: message, returnToSummary: true };
      const updated = await promptChatStep(to, next);
      await saveChatState(to, CHAT_STATE, updated, vendorId);
    } else {
      await metaWhatsApp().sendText({ to, body: `Could not add crane: ${message}. Tap Edit details to change a value, or reply "menu".` }).catch(() => null);
      await saveChatState(to, CHAT_STATE, context, vendorId);
    }
  }
}

async function submitQuoteFromChat(input: ChatReplyInput): Promise<void> {
  const { to, vendorId, user, context } = input;
  const v = context.values;
  const rfqId = context.rfqId ?? "";
  try {
    await ensureThreadForCrane(rfqId, vendorId, v.craneId);
    const thread = await prisma.quoteThread.findUnique({
      where: { rfqId_vendorId_craneId: { rfqId, vendorId, craneId: v.craneId } },
      select: { id: true, status: true, version: true, quotations: { orderBy: { version: "desc" }, take: 1, select: { offeredBy: true } } },
    });
    if (!thread) throw new Error("Quote thread not found");
    const action = thread.quotations[0]?.offeredBy === "VENDOR" ? "update_offer" : "send_quote";
    const offer = {
      rentalRate: Number(v.rentalRate),
      rateBasis: v.rateBasis,
      mobilisationCharges: Number(v.mobilisationCharges || 0),
      demobilisationCharges: Number(v.demobilisationCharges || 0),
      taxBasis: v.taxBasis,
      availabilityConfirmed: v.availabilityConfirmed === "true",
      availableFrom: v.availableFrom || null,
      deviationText: v.deviationText || null,
      message: v.message || null,
      onBehalfOfVendor: false,
    };
    await appendOffer(thread.id, user as any, action as any, {
      ...offer,
      source: "WHATSAPP",
      expectedVersion: thread.version,
      acknowledgeWarnings: true,
    });
    await resetChatState(to);
    await metaWhatsApp().sendText({
      to,
      body: `Quote submitted for ${context.rfqNumber ?? "this RFQ"} (${context.craneLabel ?? "crane"}). Reply "menu" for options.`,
    }).catch(() => null);
  } catch (err: any) {
    const fieldPath = String(err?.details?.[0]?.path ?? "");
    const field = fieldPath.split(".")[0];
    const message = err?.details?.[0]?.message || err?.message || "Could not submit quote.";
    if (field && (QUOTE_STEPS as readonly string[]).includes(field)) {
      const next: ChatContext = { ...context, step: field, error: message, returnToSummary: true };
      const updated = await promptChatStep(to, next);
      await saveChatState(to, CHAT_STATE, updated, vendorId);
    } else {
      await metaWhatsApp().sendText({ to, body: `Could not submit quote: ${message}. Tap Edit to change a value, or reply "menu".` }).catch(() => null);
      await saveChatState(to, CHAT_STATE, context, vendorId);
    }
  }
}

async function recordNotAvailableFromChat(input: ChatReplyInput): Promise<void> {
  const { to, vendorId, user, context } = input;
  const rfqId = context.rfqId ?? "";
  await prisma.rfqVendorResponse.upsert({
    where: { rfqId_vendorId_status: { rfqId, vendorId, status: "NOT_AVAILABLE" } },
    create: { rfqId, vendorId, status: "NOT_AVAILABLE", reason: "Not available via WhatsApp chat", channel: "WHATSAPP", createdById: user.id },
    update: { createdById: user.id },
  } as any).catch(async () => {
    await prisma.rfqVendorResponse.create({
      data: { rfqId, vendorId, status: "NOT_AVAILABLE", reason: "Not available via WhatsApp chat", channel: "WHATSAPP", createdById: user.id },
    } as any).catch(() => null);
  });
  await recordAudit({
    action: "whatsapp.rfq_not_available",
    entity: "rfq",
    entityId: rfqId,
    actor: user as any,
    newValue: { vendorId, reason: "Not available via WhatsApp chat", channel: "WHATSAPP_CHAT" },
  }).catch(() => null);
  await resetChatState(to);
  await metaWhatsApp().sendText({ to, body: 'Thanks. We recorded that you are not available for this RFQ. Reply "menu" for options.' }).catch(() => null);
}

/**
 * Handles one inbound reply while the vendor is in the chat fallback wizard.
 * `cancel` / `menu` are handled before this by the bot's global guard.
 */
export async function handleChatFlowReply(input: ChatReplyInput): Promise<void> {
  const { to, message, vendorId, user } = input;
  let ctx = input.context;
  const interactiveId = message.interactiveId ?? "";
  const text = (message.text || message.interactiveTitle || "").trim();

  if (interactiveId === "chat_more" || text.toLowerCase() === "more") {
    ctx = { ...ctx, page: (ctx.page ?? 0) + 1, error: undefined };
    const updated = await promptChatStep(to, ctx);
    await saveChatState(to, CHAT_STATE, updated, vendorId);
    return;
  }
  if (interactiveId === MENU_ID.MAIN_MENU) {
    await resetChatState(to);
    return;
  }
  if (interactiveId === "chat_edit" || interactiveId === "chat_quote_edit") {
    await sendEditChoices(to, vendorId, ctx);
    return;
  }
  if (interactiveId.startsWith("chat_edit:")) {
    const field = interactiveId.slice("chat_edit:".length);
    ctx = { ...ctx, step: field, page: 0, error: undefined, returnToSummary: true };
    const updated = await promptChatStep(to, ctx);
    await saveChatState(to, CHAT_STATE, updated, vendorId);
    return;
  }
  if (interactiveId === "chat_crane_save") {
    await saveCraneFromChat(input);
    return;
  }
  if (interactiveId === "chat_quote_send" || (ctx.step === "summary" && /^(send|yes)$/i.test(text))) {
    await submitQuoteFromChat(input);
    return;
  }
  if (ctx.step === "summary" && /^(edit|no)$/i.test(text)) {
    await sendEditChoices(to, vendorId, ctx);
    return;
  }
  if (ctx.step === "summary") {
    await metaWhatsApp().sendText({
      to,
      body: `Reply "${ctx.kind === "add_crane" ? "SAVE" : "SEND"}" to confirm, "EDIT" to change a field, or "cancel"/"menu" to exit.`,
    }).catch(() => null);
    return;
  }

  // Resolve a choice (button/list id, exact title, or 1-based number in fallback text).
  let raw = text;
  if (interactiveId.startsWith("chat_choice:")) {
    raw = interactiveId.slice("chat_choice:".length);
  } else if (ctx.step === "craneId" || (ctx.kind === "add_crane" && ["typeOfCraneCode", "currentStatus", "stateCode"].includes(ctx.step)) || (ctx.kind === "quote" && ["rateBasis", "taxBasis", "availabilityConfirmed"].includes(ctx.step))) {
    const { choices } = await choicesForStep(ctx);
    const start = (ctx.page ?? 0) * LIST_PAGE_SIZE;
    const visible = choices.slice(start, start + LIST_PAGE_SIZE);
    const index = Number(text) - 1;
    const byNumber = Number.isInteger(index) && index >= 0 && index < visible.length ? visible[index] : undefined;
    const byTitle = choices.find((c) => c.title.toLowerCase() === text.toLowerCase() || c.id.toLowerCase() === text.toLowerCase());
    const matched = byTitle ?? byNumber;
    if (matched) raw = matched.id;
  }

  if (ctx.step === "craneId" && raw === "not_available") {
    await recordNotAvailableFromChat(input);
    return;
  }

  const check = validateChatValue(ctx, ctx.step, raw);
  if (!check.ok) {
    const next: ChatContext = { ...ctx, error: check.error };
    const updated = await promptChatStep(to, next);
    await saveChatState(to, CHAT_STATE, updated, vendorId);
    return;
  }

  const values = { ...ctx.values, [ctx.step]: check.value };
  const next: ChatContext = { ...ctx, values, page: 0, error: undefined };
  if (ctx.step === "craneId") {
    const option = (ctx.craneOptions ?? []).find((c) => c.id === raw);
    next.craneLabel = option?.title ?? raw;
    const crane = await prisma.crane.findFirst({ where: { id: raw, vendorId }, select: { currentStatus: true, loadChartFileRef: true, loadChartFileName: true } });
    if (!crane) {
      const updated = await promptChatStep(to, { ...next, error: "Crane not found in your fleet." });
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
    next.craneStatus = crane.currentStatus;
    if (!crane.loadChartFileRef && !crane.loadChartFileName) {
      await saveChatState(to, "QUOTE_WAIT_CHART", {
        rfqId: ctx.rfqId,
        craneId: raw,
        craneLabel: next.craneLabel,
        chatResume: { kind: "quote", rfqId: ctx.rfqId, rfqNumber: ctx.rfqNumber, craneOptions: ctx.craneOptions, step: "rentalRate", values, craneId: raw, craneLabel: next.craneLabel, craneStatus: crane.currentStatus },
      } as any, vendorId);
      await metaWhatsApp().sendText({
        to,
        body: `Load chart is required before quoting for ${next.craneLabel ?? "this crane"}. Please upload PDF/JPG/PNG now. Reply "cancel" or "menu" at any time.`,
      }).catch(() => null);
      return;
    }
  }
  if (ctx.step === "availabilityConfirmed" && check.value === "false" && !ctx.startDateTbc) {
    const rfq = await prisma.rfq.findUnique({ where: { id: ctx.rfqId }, select: { startDateTbc: true } });
    if (!rfq?.startDateTbc) {
      const updated = await promptChatStep(to, { ...next, error: "This RFQ has a fixed start date. Please confirm the crane is available, or choose Not available." });
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
  }
  if (ctx.step === "currentStatus" && needsAvailableFrom(check.value) && !values.availableFrom) {
    next.returnToSummary = false;
  }

  if (ctx.returnToSummary) {
    await sendSummary(to, vendorId, next, user);
    return;
  }
  const after = nextChatStep(next, ctx.step);
  if (!after) {
    await sendSummary(to, vendorId, next, user);
    return;
  }
  const updated = await promptChatStep(to, { ...next, step: after });
  await saveChatState(to, CHAT_STATE, updated, vendorId);
}
