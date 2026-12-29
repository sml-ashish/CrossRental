import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/database";
import { metaWhatsApp } from "../lib/metaWhatsApp";
import {
  VENDOR_SELECTABLE_STATUSES,
  CRANE_STATUS_LABELS,
  needsAvailableFrom,
} from "../lib/craneStatus";
import { parseDateInput, startOfUtcDay, todayUtcMidnight } from "../lib/dates";
import {
  capacityField,
  yomField,
  serialRegistrationField,
  pincodeField,
  createCraneSchema,
} from "../validation/craneFields";
import { previewOfferSchema, startThreadSchema } from "../validation/threadFields";
import { previewOffer } from "./thread.service";
import type { ParsedWhatsAppMessage } from "./whatsapp.service";
import {
  friendlyError,
  recordRfqNotAvailable,
  saveCraneFromWhatsApp,
  submitQuoteFromWhatsApp,
  type WhatsAppActor,
  type WhatsAppFileRef,
} from "./whatsappSave.service";
import { LIST_PAGE_SIZE, MENU_ID } from "./whatsappNav.service";

/**
 * Exclusive chat mode for add-crane and quote tasks: every field is asked one at
 * a time in chat, followed by a summary with Confirm / Edit / Cancel. No Flow
 * message is ever sent during a chat task.
 *
 * The required fields, order, validation and save services match Flow mode:
 * `createCrane` and `previewOffer` / `appendOffer` via whatsappSave.service.ts.
 */

export const CHAT_STATE = "CHAT_FLOW";

export { MENU_ID } from "./whatsappNav.service";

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
  "stateCode",
  "currentLocation",
  "pincode",
  "loadChart",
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
  "loadChart",
] as const;

export interface ChatContext {
  kind: "add_crane" | "quote";
  step: string;
  values: Record<string, string>;
  page?: number;
  editPage?: number;
  returnToSummary?: boolean;
  rfqId?: string;
  rfqNumber?: string;
  /** Full portal-eligible crane list for this RFQ (not Flow's 29-row cap). */
  craneOptions?: Array<{ id: string; title: string; description?: string }>;
  /** Suggested/tagged crane shown as the first of the three quote choices. */
  suggestedOption?: { id: string; title: string; description?: string } | null;
  /** "main" = suggested / choose another / not available; "all" = eligible crane list. */
  cranePicker?: "main" | "all";
  craneLabel?: string;
  craneStatus?: string;
  loadChartRequired?: boolean;
  loadChartMediaId?: string;
  loadChartFileName?: string;
  error?: string;
}

export type ChatActor = WhatsAppActor;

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
const CHOOSE_ANOTHER = "choose_another";
const CHAT_BACK = "chat_back";
const EDIT_PAGE_SIZE = 9;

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
    data: { state: "IDLE", context: Prisma.DbNull, lastInboundAt: new Date() },
  }).catch(() => null);
}

/** Returns the next step, skipping conditional fields that do not apply. */
export function nextChatStep(ctx: ChatContext, after: string): string | null {
  const steps = ctx.kind === "add_crane" ? ADD_CRANE_STEPS : QUOTE_STEPS;
  const index = steps.indexOf(after as any);
  for (let i = index + 1; i < steps.length; i++) {
    const step = steps[i];
    if (step === "availableFrom" && ctx.kind === "add_crane") {
      if (!needsAvailableFrom(ctx.values.currentStatus)) continue;
    }
    if (step === "availableFrom" && ctx.kind === "quote") {
      const optional = ctx.values.availabilityConfirmed === "false" || ctx.craneStatus === "RESERVED";
      if (!optional) continue;
    }
    return step;
  }
  return null;
}

export function chatChoicePageCount(choices: number): number {
  return Math.max(0, Math.ceil(choices / LIST_PAGE_SIZE) - 1);
}

async function sendChoice(
  to: string,
  prompt: string,
  choices: Choice[],
  page: number,
  buttonText: string,
  opts: { allowBack?: boolean } = {},
): Promise<number> {
  const p = Math.min(Math.max(0, Math.trunc(page) || 0), chatChoicePageCount(choices.length));
  const start = p * LIST_PAGE_SIZE;
  const visible = choices.slice(start, start + LIST_PAGE_SIZE);
  const hasMore = start + LIST_PAGE_SIZE < choices.length;
  const rows = visible.map((c) => ({
    id: `chat_choice:${c.id}`,
    title: c.title.slice(0, 24),
    ...(c.description ? { description: c.description.slice(0, 72) } : {}),
  }));
  const pageNote = choices.length > LIST_PAGE_SIZE
    ? `\n(Showing ${start + 1}-${start + visible.length} of ${choices.length}${hasMore ? ' — reply "more" for the next page' : ""}${opts.allowBack ? ', "back" for suggestions' : ""})`
    : "";
  if (hasMore) rows.push({ id: "chat_more", title: "More options", description: `Showing ${start + 1}-${start + visible.length} of ${choices.length}` });
  else if (opts.allowBack && rows.length < 10) rows.push({ id: CHAT_BACK, title: "Back to suggestions" });

  const body = `${prompt}${pageNote}\n\n${CANCEL_HINT}`;
  // WhatsApp button titles cap at 20 chars; list rows allow 24.
  if (choices.length <= 3 && !hasMore && choices.every((c) => c.title.length <= 20)) {
    await metaWhatsApp().sendButtons({
      to,
      bodyText: body,
      buttons: choices.map((c) => ({ id: `chat_choice:${c.id}`, title: c.title.slice(0, 20) })),
    }).catch(async () => {
      await metaWhatsApp().sendText({ to, body: `${body}\n${choices.map((c, i) => `${start + i + 1}. ${c.title}`).join("\n")}` }).catch(() => null);
    });
  } else {
    await metaWhatsApp().sendList({
      to,
      bodyText: body,
      buttonText: buttonText.slice(0, 20),
      sections: [{ title: "Choose", rows }],
    }).catch(async () => {
      await metaWhatsApp().sendText({ to, body: `${body}\n${visible.map((c, i) => `${start + i + 1}. ${c.title}`).join("\n")}${hasMore ? '\nReply "more" for more options' : ""}${opts.allowBack ? '\nReply "back" for suggestions' : ""}` }).catch(() => null);
    });
  }
  return p;
}

/** Pure quote crane picker: three choices first, then the full eligible list with paging. */
export function quoteCraneChoices(ctx: ChatContext): {
  choices: Choice[];
  prompt: string;
  buttonText: string;
  allowBack: boolean;
} {
  const eligible = ctx.craneOptions ?? [];
  if (eligible.length === 0) {
    return {
      choices: [{ id: "not_available", title: "Not available", description: "I cannot quote this RFQ" }],
      prompt: "No eligible cranes are available for this RFQ. Are you not available to quote?",
      buttonText: "Select crane",
      allowBack: false,
    };
  }
  if (ctx.cranePicker === "all") {
    return {
      choices: eligible.map((c) => ({ id: c.id, title: c.title, description: c.description })),
      prompt: `Choose another crane to quote for ${ctx.rfqNumber ?? "this RFQ"}:`,
      buttonText: "Select crane",
      allowBack: true,
    };
  }
  const suggested = ctx.suggestedOption ?? eligible[0];
  return {
    choices: [
      {
        id: suggested.id,
        title: `Suggested: ${suggested.title.replace(/^★\s*/, "")}`.slice(0, 24),
        description: suggested.description,
      },
      { id: CHOOSE_ANOTHER, title: "Choose another crane" },
      { id: "not_available", title: "Not available", description: "I cannot quote this RFQ" },
    ],
    prompt: `Select a crane to quote for ${ctx.rfqNumber ?? "this RFQ"}:`,
    buttonText: "Select crane",
    allowBack: false,
  };
}

/** Every step that sends button/list choices in chat mode. */
export function isChatChoiceStep(ctx: ChatContext): boolean {
  if (ctx.kind === "add_crane") return ["typeOfCraneCode", "currentStatus", "stateCode"].includes(ctx.step);
  return ["craneId", "rateBasis", "taxBasis", "availabilityConfirmed"].includes(ctx.step);
}

async function choicesForStep(ctx: ChatContext): Promise<{
  choices: Choice[];
  prompt: string;
  buttonText: string;
  allowBack: boolean;
}> {
  const step = ctx.step;
  if (ctx.kind === "add_crane") {
    if (step === "typeOfCraneCode") {
      const types = await prisma.craneType.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } });
      return { choices: types.map((t) => ({ id: t.code, title: t.name })), prompt: "Which crane type?", buttonText: "Crane type", allowBack: false };
    }
    if (step === "currentStatus") {
      return {
        choices: VENDOR_SELECTABLE_STATUSES.map((s) => ({ id: s, title: CRANE_STATUS_LABELS[s] ?? s })),
        prompt: "What is the crane's current status?",
        buttonText: "Status",
        allowBack: false,
      };
    }
    if (step === "stateCode") {
      const states = await prisma.state.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } });
      return { choices: states.map((s) => ({ id: s.code, title: s.name })), prompt: "Which state is the crane in?", buttonText: "State", allowBack: false };
    }
  } else {
    if (step === "craneId") return quoteCraneChoices(ctx);
    if (step === "rateBasis") {
      return { choices: [{ id: "PER_MONTH", title: "Per month" }, { id: "PER_DAY", title: "Per day" }], prompt: "Is the rental rate per month or per day?", buttonText: "Rate basis", allowBack: false };
    }
    if (step === "taxBasis") {
      return { choices: [{ id: "EXCLUSIVE_OF_GST", title: "GST extra" }, { id: "INCLUSIVE_OF_GST", title: "GST included" }], prompt: "Is GST included in your rate?", buttonText: "Tax basis", allowBack: false };
    }
    if (step === "availabilityConfirmed") {
      return { choices: [{ id: "true", title: "Yes, available" }, { id: "false", title: "No / tentative" }], prompt: "Is this crane available for the full requirement?", buttonText: "Availability", allowBack: false };
    }
  }
  return { choices: [], prompt: "", buttonText: "Choose", allowBack: false };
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
      case "currentLocation": return `${prefix}Enter the crane's city / area.`;
      case "pincode": return `${prefix}Enter the 6-digit pincode, or reply "skip".`;
      case "loadChart": return ctx.loadChartRequired
        ? `${prefix}Upload the load chart as PDF/JPG/PNG.`
        : `${prefix}Upload the load chart as PDF/JPG/PNG, or reply "skip".`;
    }
  } else {
    switch (step) {
      case "rentalRate": return `${prefix}Enter the rental rate in rupees (e.g. 450000).`;
      case "mobilisationCharges": return `${prefix}Enter mobilisation charges in rupees, or "0".`;
      case "demobilisationCharges": return `${prefix}Enter demobilisation charges in rupees, or "0".`;
      case "availableFrom": return `${prefix}Enter the date (YYYY-MM-DD) this crane becomes available, or reply "skip".`;
      case "deviationText": return `${prefix}Enter any deviation from the commercial/technical terms, or reply "skip".`;
      case "message": return `${prefix}Enter any message for SML, or reply "skip".`;
      case "loadChart": return ctx.loadChartRequired
        ? `${prefix}Upload the load chart as PDF/JPG/PNG (required before quoting).`
        : `${prefix}Upload a load chart as PDF/JPG/PNG, or reply "skip".`;
    }
  }
  return `${prefix}Enter a value.`;
}

/** Pure portal-rule validation for one chat field (reuses the portal's zod schemas). */
export function validateChatValue(ctx: ChatContext, step: string, raw: string): ValidationResult {
  const value = raw.trim();
  const optionalSkip = ["pincode", "deviationText", "message"].includes(step)
    || step === "loadChart"
    || (step === "availableFrom" && (ctx.kind === "quote" || !needsAvailableFrom(ctx.values.currentStatus)))
    || ((step === "mobilisationCharges" || step === "demobilisationCharges") && value.toLowerCase() === "skip");
  const isSkip = value.toLowerCase() === "skip" || value.toLowerCase() === "none";
  if (isSkip) {
    if (!optionalSkip || (step === "loadChart" && ctx.loadChartRequired)) {
      return { ok: false, error: "This field is required. Enter a value." };
    }
    return { ok: true, value: "" };
  }
  if (step === "loadChart") return { ok: false, error: "Upload a PDF/JPG/PNG load chart, or reply \"skip\"." };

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

  // `craneId` is the start-thread schema, not an offer field. Looking it up in
  // previewOfferSchema used to fail with "Unknown field: craneId" and re-show
  // "Select a crane to quote for" on every suggested-crane button tap.
  const quoteSchema = step === "craneId"
    ? startThreadSchema.shape.craneId
    : (previewOfferSchema.shape as Record<string, any>)[step];
  if (!quoteSchema) return { ok: false, error: `Unknown field: ${step}` };
  const parsed = quoteSchema.safeParse(value);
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
  const { choices, prompt, buttonText, allowBack } = await choicesForStep(ctx);
  const next: ChatContext = { ...ctx, error: undefined };
  const errorLine = ctx.error ? `${ctx.error}\n\n` : "";
  if (choices.length > 0) {
    next.page = await sendChoice(to, `${errorLine}${prompt}`, choices, ctx.page ?? 0, buttonText, { allowBack });
  } else {
    await metaWhatsApp().sendText({ to, body: `${textPrompt(ctx)}\n${errorLine}${CANCEL_HINT}` }).catch(() => null);
  }
  return next;
}

export async function startAddCraneChat(input: {
  to: string;
  vendorId: string;
  contactName: string;
  context?: Record<string, any>;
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
    body: `Hi ${input.contactName}, let's add the crane step by step in chat.`,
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
  suggestedOption?: { id: string; title: string; description?: string } | null;
}): Promise<void> {
  const ctx: ChatContext = {
    kind: "quote",
    step: QUOTE_STEPS[0],
    values: {},
    rfqId: input.rfqId,
    rfqNumber: input.rfqNumber,
    craneOptions: input.craneOptions,
    suggestedOption: input.suggestedOption,
    cranePicker: "main",
  };
  await saveChatState(input.to, CHAT_STATE, ctx, input.vendorId);
  await metaWhatsApp().sendText({
    to: input.to,
    body: `Hi ${input.contactName}, let's submit the quote step by step in chat.`,
  }).catch(() => null);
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
    currentStatus: v.currentStatus || undefined,
    availableFrom: v.availableFrom || null,
    // Same order as the Flow: state, city, pincode.
    stateCode: (v.stateCode ?? "").toUpperCase(),
    currentLocation: v.currentLocation ?? "",
    pincode: v.pincode || null,
    vendorId,
  };
}

function quoteOfferPayload(ctx: ChatContext) {
  const v = ctx.values;
  return {
    rentalRate: v.rentalRate,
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
}

function loadChartFile(ctx: ChatContext): WhatsAppFileRef | null {
  return ctx.loadChartMediaId
    ? { id: ctx.loadChartMediaId, fileName: ctx.loadChartFileName }
    : null;
}

async function sendSummary(to: string, vendorId: string, ctx: ChatContext, user: ChatActor): Promise<void> {
  let body: string;
  let buttons: Array<{ id: string; title: string }>;
  if (ctx.kind === "add_crane") {
    const v = ctx.values;
    body = [
      "Add crane summary — please confirm:",
      `State: ${v.stateCode}`,
      `City / location: ${v.currentLocation}${v.pincode ? ` · ${v.pincode}` : ""}`,
      `Type: ${v.typeOfCraneCode}`,
      `Make / Model: ${v.make} ${v.model}`,
      `Capacity: ${v.capacityT}T · Main boom: ${v.mainBoomM}m`,
      `YOM: ${v.yom} · Serial: ${v.serialRegistrationNo}`,
      `Status: ${CRANE_STATUS_LABELS[v.currentStatus as keyof typeof CRANE_STATUS_LABELS] ?? v.currentStatus}${v.availableFrom ? ` (from ${v.availableFrom})` : ""}`,
      `Load chart: ${ctx.loadChartMediaId ? (ctx.loadChartFileName ?? "attached") : "not attached"}`,
      `\n${CANCEL_HINT}`,
    ].join("\n");
    buttons = [
      { id: "chat_crane_save", title: "Confirm" },
      { id: "chat_edit", title: "Edit" },
      { id: MENU_ID.CANCEL, title: "Cancel" },
    ];
  } else {
    const v = ctx.values;
    let totalLine = "";
    let warnings = "";
    // Read-only total preview using the portal's own previewOffer (same rules).
    try {
      const thread = await prisma.quoteThread.findUnique({
        where: { rfqId_vendorId_craneId: { rfqId: ctx.rfqId!, vendorId, craneId: v.craneId } },
        select: { id: true },
      });
      if (thread) {
        const preview: any = await previewOffer(thread.id, user as any, quoteOfferPayload(ctx) as any);
        const total = preview?.result?.totalQuotedValue ?? preview?.totalQuotedValue;
        if (total !== undefined) totalLine = `Total: ${total}`;
        const list = (preview?.result?.warnings ?? preview?.warnings ?? []) as Array<{ message: string }>;
        if (list.length) warnings = list.map((w) => `• ${w.message}`).join("\n");
      }
    } catch {
      // Summary preview errors are shown on confirm, not before.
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
      `Load chart: ${ctx.loadChartMediaId ? (ctx.loadChartFileName ?? "attached") : "on file"}`,
      totalLine,
      warnings ? `\nWarnings:\n${warnings}` : "",
      `\nSend this quote? ${CANCEL_HINT}`,
    ].filter(Boolean).join("\n");
    buttons = [
      { id: "chat_quote_send", title: "Confirm" },
      { id: "chat_quote_edit", title: "Edit" },
      { id: MENU_ID.CANCEL, title: "Cancel" },
    ];
  }
  await saveChatState(to, CHAT_STATE, { ...ctx, step: "summary", error: undefined }, vendorId);
  await metaWhatsApp().sendButtons({ to, bodyText: body.slice(0, 4000), buttons }).catch(async () => {
    await metaWhatsApp().sendText({ to, body: `${body.slice(0, 4000)}\nReply CONFIRM, EDIT, or CANCEL.` }).catch(() => null);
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
    stateCode: "State",
    currentLocation: "City / location",
    pincode: "Pincode",
    loadChart: "Load chart",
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
  const page = ctx.editPage ?? 0;
  const start = page * EDIT_PAGE_SIZE;
  const fields = steps.slice(start, start + EDIT_PAGE_SIZE);
  const hasMore = start + EDIT_PAGE_SIZE < steps.length;
  const rows = fields.map((s) => ({ id: `chat_edit:${s}`, title: labels[s] ?? s }));
  if (hasMore) rows.push({ id: MENU_ID.EDIT_MORE, title: "More fields" });
  await metaWhatsApp().sendList({
    to,
    bodyText: `Which field do you want to change?\n\n${CANCEL_HINT}`,
    buttonText: "Choose field",
    sections: [{ title: "Edit", rows }],
  }).catch(async () => {
    await metaWhatsApp().sendText({
      to,
      body: `Reply with the field name to edit: ${fields.join(", ")}.${hasMore ? ' Reply "more" for more fields.' : ""} Or "menu".`,
    }).catch(() => null);
  });
  await saveChatState(to, CHAT_STATE, ctx, vendorId);
}

async function saveCraneFromChat(input: ChatReplyInput): Promise<void> {
  const { to, vendorId, user, context } = input;
  try {
    const { crane, loadChartStored } = await saveCraneFromWhatsApp({
      payload: addCranePayload(context, vendorId),
      loadChart: loadChartFile(context),
      actor: user,
      vendorId,
      phone: to,
      source: "whatsapp_chat",
    });
    await resetChatState(to);
    const chartNote = context.loadChartMediaId
      ? loadChartStored ? " Load chart saved." : " Load chart could not be saved; upload it in the portal."
      : "";
    await metaWhatsApp().sendText({
      to,
      body: `Crane saved: ${crane.craneCode ?? crane.id} (${crane.make} ${crane.model}, ${crane.capacityT}T).${chartNote} Reply "menu" for options.`,
    }).catch(() => null);
  } catch (err: any) {
    const fieldPath = String(err?.details?.[0]?.path ?? "");
    const field = fieldPath.split(".")[0];
    const message = friendlyError(err, "Could not save crane.");
    if (field && (ADD_CRANE_STEPS as readonly string[]).includes(field)) {
      const next: ChatContext = { ...context, step: field, values: { ...context.values }, error: message, returnToSummary: true };
      const updated = await promptChatStep(to, next);
      await saveChatState(to, CHAT_STATE, updated, vendorId);
    } else {
      await metaWhatsApp().sendText({ to, body: `Could not add crane: ${message}. Tap Edit to change a value, or reply "cancel".` }).catch(() => null);
      await saveChatState(to, CHAT_STATE, context, vendorId);
    }
  }
}

async function submitQuoteFromChat(input: ChatReplyInput): Promise<void> {
  const { to, vendorId, user, context } = input;
  const v = context.values;
  try {
    await submitQuoteFromWhatsApp({
      rfqId: context.rfqId ?? "",
      craneId: v.craneId,
      offer: quoteOfferPayload(context),
      loadChart: loadChartFile(context),
      actor: user,
      vendorId,
      source: "whatsapp_chat",
    });
    await resetChatState(to);
    await metaWhatsApp().sendText({
      to,
      body: `Quote submitted for ${context.rfqNumber ?? "this RFQ"} (${context.craneLabel ?? "crane"}). Reply "menu" for options.`,
    }).catch(() => null);
  } catch (err: any) {
    const fieldPath = String(err?.details?.[0]?.path ?? "");
    const field = fieldPath.split(".")[0];
    const message = friendlyError(err, "Could not submit quote.");
    if (field && (QUOTE_STEPS as readonly string[]).includes(field)) {
      const next: ChatContext = { ...context, step: field, error: message, returnToSummary: true };
      const updated = await promptChatStep(to, next);
      await saveChatState(to, CHAT_STATE, updated, vendorId);
    } else {
      await metaWhatsApp().sendText({ to, body: `Could not submit quote: ${message}. Tap Edit to change a value, or reply "cancel".` }).catch(() => null);
      await saveChatState(to, CHAT_STATE, context, vendorId);
    }
  }
}

async function cancelChat(to: string): Promise<void> {
  await resetChatState(to);
  await metaWhatsApp().sendText({ to, body: 'Cancelled. Reply "menu" for options.' }).catch(() => null);
}

/**
 * Handles one inbound reply while the vendor is in the exclusive chat wizard.
 * `menu` and `cancel` are intercepted by the bot before this function.
 */
export async function handleChatFlowReply(input: ChatReplyInput): Promise<void> {
  const { to, message, vendorId, user } = input;
  let ctx = input.context;
  const interactiveId = message.interactiveId ?? "";
  const text = (message.text || message.interactiveTitle || "").trim();

  if (interactiveId === MENU_ID.CANCEL || interactiveId === MENU_ID.MAIN_MENU) {
    await cancelChat(to);
    return;
  }
  const moreRequested = interactiveId === "chat_more" || text.toLowerCase() === "more";
  if (moreRequested) {
    if (isChatChoiceStep(ctx)) {
      const { choices } = await choicesForStep(ctx);
      const maxPage = chatChoicePageCount(choices.length);
      const nextPage = Math.min((ctx.page ?? 0) + 1, maxPage);
      if (nextPage === (ctx.page ?? 0)) {
        await metaWhatsApp().sendText({ to, body: "That is the last page." }).catch(() => null);
      }
      const updated = await promptChatStep(to, { ...ctx, page: nextPage, error: undefined });
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
    if (interactiveId === MENU_ID.EDIT_MORE || ctx.step === "summary") {
      ctx = { ...ctx, editPage: (ctx.editPage ?? 0) + 1 };
      await sendEditChoices(to, vendorId, ctx);
      return;
    }
  }
  if (interactiveId === MENU_ID.EDIT_MORE) {
    ctx = { ...ctx, editPage: (ctx.editPage ?? 0) + 1 };
    await sendEditChoices(to, vendorId, ctx);
    return;
  }
  if (interactiveId === CHAT_BACK || (ctx.step === "craneId" && ctx.cranePicker === "all" && /^(back|previous)$/i.test(text))) {
    if (ctx.step === "craneId") {
      const updated = await promptChatStep(to, { ...ctx, cranePicker: "main", page: 0, error: undefined });
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
  }
  if (
    (ctx.step === "summary" && (interactiveId === "chat_edit" || interactiveId === "chat_quote_edit" || /^(edit|no)$/i.test(text)))
    || (ctx.kind === "add_crane" && interactiveId === "chat_edit")
    || (ctx.kind === "quote" && interactiveId === "chat_quote_edit")
  ) {
    await sendEditChoices(to, vendorId, { ...ctx, editPage: 0 });
    return;
  }
  if (interactiveId.startsWith("chat_edit:")) {
    const field = interactiveId.slice("chat_edit:".length);
    const steps = ctx.kind === "add_crane" ? ADD_CRANE_STEPS : QUOTE_STEPS;
    if (!(steps as readonly string[]).includes(field)) {
      await sendEditChoices(to, vendorId, ctx);
      return;
    }
    ctx = { ...ctx, step: field, page: 0, error: undefined, returnToSummary: true };
    const updated = await promptChatStep(to, ctx);
    await saveChatState(to, CHAT_STATE, updated, vendorId);
    return;
  }
  if ((ctx.kind === "add_crane" && interactiveId === "chat_crane_save") || (ctx.step === "summary" && ctx.kind === "add_crane" && /^(confirm|save|yes)$/i.test(text))) {
    await saveCraneFromChat(input);
    return;
  }
  if ((ctx.kind === "quote" && interactiveId === "chat_quote_send") || (ctx.step === "summary" && ctx.kind === "quote" && /^(confirm|send|yes)$/i.test(text))) {
    await submitQuoteFromChat(input);
    return;
  }
  if (ctx.step === "summary") {
    await metaWhatsApp().sendText({
      to,
      body: `Reply "${ctx.kind === "add_crane" ? "CONFIRM" : "SEND"}" to confirm, "EDIT" to change a field, or "CANCEL" to exit.`,
    }).catch(() => null);
    return;
  }

  // Load chart upload: same stored file as Flow's DocumentPicker.
  if (ctx.step === "loadChart" && (message.kind === "document" || message.kind === "image")) {
    const media = message.media?.[0];
    if (!media) {
      const updated = await promptChatStep(to, { ...ctx, error: "Upload a PDF/JPG/PNG load chart." });
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
    ctx = { ...ctx, loadChartMediaId: media.id, loadChartFileName: media.fileName ?? undefined, error: undefined };
    if (ctx.returnToSummary) {
      await sendSummary(to, vendorId, ctx, user);
    } else {
      const after = nextChatStep(ctx, "loadChart");
      if (!after) await sendSummary(to, vendorId, ctx, user);
      else {
        const updated = await promptChatStep(to, { ...ctx, step: after });
        await saveChatState(to, CHAT_STATE, updated, vendorId);
      }
    }
    return;
  }

  // Resolve a choice (button/list id, exact title, or 1-based number in fallback text).
  let raw = text;
  if (interactiveId.startsWith("chat_choice:")) {
    if (!isChatChoiceStep(ctx)) {
      // A stale choice tap from an earlier step must not be validated as field input.
      if (ctx.step === "summary") {
        await metaWhatsApp().sendText({
          to,
          body: `Reply "${ctx.kind === "add_crane" ? "CONFIRM" : "SEND"}" to confirm, "EDIT" to change a field, or "CANCEL" to exit.`,
        }).catch(() => null);
      } else {
        const updated = await promptChatStep(to, { ...ctx, error: "That option does not apply to this step." });
        await saveChatState(to, CHAT_STATE, updated, vendorId);
      }
      return;
    }
    raw = interactiveId.slice("chat_choice:".length);
  } else if (isChatChoiceStep(ctx)) {
    const { choices } = await choicesForStep(ctx);
    const start = (ctx.page ?? 0) * LIST_PAGE_SIZE;
    const visible = choices.slice(start, start + LIST_PAGE_SIZE);
    const index = Number(text) - 1;
    const byNumber = Number.isInteger(index) && index >= 0 && index < visible.length ? visible[index] : undefined;
    const byTitle = choices.find((c) => c.title.toLowerCase() === text.toLowerCase() || c.id.toLowerCase() === text.toLowerCase());
    const matched = byTitle ?? byNumber;
    if (matched) raw = matched.id;
  }

  if (ctx.step === "craneId") {
    if (raw === CHOOSE_ANOTHER && ctx.cranePicker !== "all") {
      const updated = await promptChatStep(to, { ...ctx, cranePicker: "all", page: 0, error: undefined });
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
    if (raw === "not_available") {
      const reason = await recordRfqNotAvailable({
        rfqId: ctx.rfqId ?? "",
        vendorId,
        reason: "Not available via WhatsApp chat",
        actor: user,
        source: "whatsapp_chat",
      });
      await resetChatState(to);
      await metaWhatsApp().sendText({ to, body: `Thanks. We recorded that you are not available for this RFQ.${reason ? ` Reason: ${reason}` : ""} Reply "menu" for options.` }).catch(() => null);
      return;
    }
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
    const crane = option
      ? await prisma.crane.findFirst({ where: { id: raw, vendorId }, select: { currentStatus: true, loadChartFileRef: true, loadChartFileName: true } })
      : null;
    if (!crane || !option) {
      const updated = await promptChatStep(to, {
        ...next,
        cranePicker: "main",
        page: 0,
        error: "That crane is not eligible for this RFQ. Choose another crane or reply \"not available\".",
      });
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
    next.craneLabel = option.title.replace(/^★\s*/, "");
    next.craneStatus = crane.currentStatus;
    next.loadChartRequired = !crane.loadChartFileRef && !crane.loadChartFileName;
    next.cranePicker = "main";
  }
  if (ctx.step === "availabilityConfirmed" && check.value === "false") {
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
