import crypto from "crypto";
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
import { assertRateLimits, getSettings } from "../utils/settings";
import { ensureThreadForCrane, previewOffer } from "./thread.service";
import { formatInr } from "../lib/emailFormat";
import type { ParsedWhatsAppMessage } from "./whatsapp.service";
import {
  friendlyError,
  recordRfqNotAvailable,
  saveCraneFromWhatsApp,
  storeLoadChartForCrane,
  submitQuoteFromWhatsApp,
  validateVendorCounter,
  type WhatsAppActor,
  type WhatsAppFileRef,
} from "./whatsappSave.service";
import { openValidatedCounterCard } from "./whatsappCounterCard.service";
import {
  CONTEXT_TTL_MS,
  LIST_PAGE_SIZE,
  MENU_ID,
  TASK_STATE,
  makeMenuContext,
  makeStateContext,
  menuButtonId,
} from "./whatsappNav.service";
import { craneTypeLabel } from "./whatsappFormat.service";

/**
 * Exclusive chat mode for add-crane and quote tasks: every field is asked one at
 * a time in chat, followed by a summary with Confirm / Edit / Cancel. No Flow
 * message is ever sent during a chat task.
 *
 * Every button and list row carries the active task's id (`taskId`), step and
 * page, so an old or finished step tap gets a clear answer instead of silently
 * triggering the main menu. Typed answers apply only to the last question shown
 * while its 30-minute context is live.
 *
 * The required fields, order, validation and save services match Flow mode:
 * `createCrane` and `previewOffer` / `appendOffer` via whatsappSave.service.ts.
 */

export const CHAT_STATE = TASK_STATE.CHAT;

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

/** A revision keeps the same fields except the crane, which is fixed by the series. */
export const REVISE_STEPS = QUOTE_STEPS.filter((step) => step !== "craneId");

export interface ChatContext {
  contextKind: "chat";
  /** Unique per task instance: all interactive IDs carry this token. */
  taskId: string;
  /** Refreshed on every prompt; typed replies expire 30 minutes after the prompt. */
  expiresAt: number;
  kind: "add_crane" | "quote" | "revise";
  /** Revision mode fixes the crane series being revised; no crane picker. */
  revisionQuoteId?: string;
  /** Set when revising in response to a specific SML counter on an open thread. */
  counterThreadId?: string;
  counterQuotationId?: string;
  /** Values before the revision, for the old → new summary. */
  previousValues?: Record<string, string>;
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
  /** Sends the main menu with a short note; injected by the bot dispatcher. */
  sendMenuWithNote?: (note: string) => Promise<void>;
}

type Choice = { id: string; title: string; description?: string };
type ValidationResult = { ok: true; value: string } | { ok: false; error: string };

const CANCEL_HINT = 'Reply "cancel" or "menu" at any time.';
export const CHOOSE_ANOTHER = "choose_another";
export const CHAT_NOT_AVAILABLE = "not_available";
const CHAT_BACK = "chat_back";
const CHAT_MORE = "chat_more";
const EDIT_PAGE_SIZE = 9;
const ALLOWED_CHART_MIME = ["application/pdf", "image/jpeg", "image/png"];

export function newChatTaskId(): string {
  return crypto.randomBytes(6).toString("hex");
}

export function makeChatContext(data: Omit<ChatContext, "contextKind" | "taskId" | "expiresAt">, now = Date.now()): ChatContext {
  const ctx = makeStateContext("chat", {
    taskId: newChatTaskId(),
    ...data,
  }, now) as ChatContext;
  // Counter-revise wizards are validated against the DB on every step and on
  // save; they never expire on a 30-minute chat clock.
  if (data.counterThreadId) ctx.expiresAt = Number.MAX_SAFE_INTEGER;
  return ctx;
}

/** Every chat button/list row carries its task, step and page (or edit page). */
export function chatChoiceId(ctx: ChatContext, choiceId: string): string {
  if (ctx.kind === "quote" && ctx.step === "craneId") {
    const part = choiceId === CHOOSE_ANOTHER || choiceId === CHAT_NOT_AVAILABLE
      ? choiceId
      : `crane:${choiceId}`;
    return `quote:${ctx.rfqId ?? ""}:${part}:${ctx.taskId}`;
  }
  return `chat_choice:${ctx.taskId}:${ctx.step}:${ctx.page ?? 0}:${choiceId}`;
}

export function chatNavId(ctx: ChatContext, action: "more" | "back" | "save" | "send" | "edit" | "cancel" | "edit_more" | "edit_field", field?: string): string {
  switch (action) {
    case "edit_field": return `chat_edit:${ctx.taskId}:${field ?? ""}`;
    case "edit_more": return `chat_edit_more:${ctx.taskId}:${ctx.editPage ?? 0}`;
    default: return `chat_${action}:${ctx.taskId}:${ctx.step}:${ctx.page ?? 0}`;
  }
}

export type ParsedChatAction =
  | { kind: "choice"; taskId: string; step: string; page: number; raw: string }
  | { kind: "nav"; taskId: string; action: "more" | "back" | "save" | "send" | "edit" | "cancel" | "edit_more" | "edit_field"; field?: string };

/** Checks the task token (and step/page for choices) before letting a tap act. */
export function parseChatActionId(interactiveId: string): ParsedChatAction | null {
  const quote = /^quote:([^:]+):(.+):([a-f0-9]+)$/.exec(interactiveId);
  if (quote) {
    const part = quote[2]!;
    const raw = part.startsWith("crane:") ? part.slice("crane:".length) : part;
    return { kind: "choice", taskId: quote[3]!, step: "craneId", page: 0, raw };
  }
  const choice = /^chat_choice:([^:]+):([^:]+):(\d+):(.+)$/.exec(interactiveId);
  if (choice) {
    return { kind: "choice", taskId: choice[1]!, step: choice[2]!, page: Number(choice[3]), raw: choice[4]! };
  }
  const editField = /^chat_edit:([^:]+):(.+)$/.exec(interactiveId);
  if (editField) return { kind: "nav", taskId: editField[1]!, action: "edit_field", field: editField[2]! };
  const editMore = /^chat_edit_more:([^:]+):\d+$/.exec(interactiveId);
  if (editMore) return { kind: "nav", taskId: editMore[1]!, action: "edit_more" };
  const nav = /^chat_(more|back|save|send|edit|cancel):([^:]+):([^:]+):\d+$/.exec(interactiveId);
  if (nav) return { kind: "nav", taskId: nav[2]!, action: nav[1] as "more" | "back" | "save" | "send" | "edit" | "cancel" };
  return null;
}

export async function saveChatState(
  phone: string,
  state: string,
  context: ChatContext | null,
  vendorId: string,
): Promise<void> {
  const stamped = context
    ? { ...context, contextKind: "chat" as const, expiresAt: context.counterThreadId ? Number.MAX_SAFE_INTEGER : Date.now() + CONTEXT_TTL_MS }
    : null;
  await prisma.whatsAppConversation.upsert({
    where: { phone },
    create: { phone, state, vendorId, context: (stamped as any) ?? undefined },
    update: { state, vendorId, context: (stamped as any) ?? undefined },
  });
}

export async function resetChatState(phone: string): Promise<void> {
  await prisma.whatsAppConversation.update({
    where: { phone },
    data: { state: "IDLE", context: Prisma.DbNull },
  }).catch(() => null);
}

/** Returns the next step, skipping conditional fields that do not apply. */
export function nextChatStep(ctx: ChatContext, after: string): string | null {
  const steps = ctx.kind === "add_crane" ? ADD_CRANE_STEPS : REVISE_STEPS;
  const index = steps.indexOf(after as any);
  for (let i = index + 1; i < steps.length; i++) {
    const step = steps[i];
    if (step === "availableFrom" && ctx.kind === "add_crane") {
      if (!needsAvailableFrom(ctx.values.currentStatus)) continue;
    }
    if (step === "availableFrom" && (ctx.kind === "quote" || ctx.kind === "revise")) {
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
  ctx: ChatContext,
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
    id: chatChoiceId({ ...ctx, page: p }, c.id),
    title: c.title.slice(0, 24),
    ...(c.description ? { description: c.description.slice(0, 72) } : {}),
  }));
  const pageNote = choices.length > LIST_PAGE_SIZE
    ? `\n(Showing ${start + 1}-${start + visible.length} of ${choices.length}${hasMore ? ' — reply "more" for the next page' : ""}${opts.allowBack ? ', "back" for suggestions' : ""})`
    : "";
  if (hasMore) rows.push({ id: chatNavId({ ...ctx, page: p }, "more"), title: "More options", description: `Showing ${start + 1}-${start + visible.length} of ${choices.length}` });
  else if (opts.allowBack && rows.length < 10) rows.push({ id: chatNavId({ ...ctx, page: p }, "back"), title: "Back to suggestions" });

  const body = `${prompt}${pageNote}\n\n${CANCEL_HINT}`;
  // Up to three choices are reply buttons (titles cap at 20 chars); larger
  // choice sets use an interactive list (rows cap at 24). Choices with
  // descriptions always use a list so the details are visible.
  const hasDescriptions = choices.some((c) => c.description);
  if (choices.length <= 3 && !hasMore && !hasDescriptions) {
    await metaWhatsApp().sendButtons({
      to,
      bodyText: body.slice(0, 4096),
      buttons: choices.map((c) => ({ id: chatChoiceId({ ...ctx, page: p }, c.id), title: c.title.slice(0, 20) })),
    }).catch(async () => {
      await metaWhatsApp().sendText({ to, body: `${body}\n${choices.map((c, i) => `${start + i + 1}. ${c.title}`).join("\n")}` }).catch(() => null);
    });
  } else {
    await metaWhatsApp().sendList({
      to,
      bodyText: body.slice(0, 4096),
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
      choices: [{ id: CHAT_NOT_AVAILABLE, title: "Not available", description: "I cannot quote this RFQ" }],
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
        title: `Suggested: ${suggested.title.replace(/^★\s*/, "")}`.slice(0, 20),
        description: suggested.description,
      },
      { id: CHOOSE_ANOTHER, title: "Choose another crane" },
      { id: CHAT_NOT_AVAILABLE, title: "Not available", description: "I cannot quote this RFQ" },
    ],
    prompt: `Select a crane to quote for ${ctx.rfqNumber ?? "this RFQ"}:`,
    buttonText: "Select crane",
    allowBack: false,
  };
}

/** Every step that sends button/list choices in chat mode. */
export function isChatChoiceStep(ctx: ChatContext): boolean {
  if (ctx.kind === "add_crane") return ["typeOfCraneCode", "currentStatus", "stateCode"].includes(ctx.step);
  if (ctx.step === "notAvailableReason") return false;
  return ["craneId", "rateBasis", "taxBasis", "availabilityConfirmed", "acceptsCommercialTerms"].includes(ctx.step);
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
    if (step === "acceptsCommercialTerms") {
      return { choices: [{ id: "true", title: "Accept terms" }, { id: "false", title: "Have deviations" }], prompt: "Do you accept SML's commercial and technical terms?", buttonText: "Terms", allowBack: false };
    }
  }
  return { choices: [], prompt: "", buttonText: "Choose", allowBack: false };
}

function textPrompt(ctx: ChatContext): string {
  const step = ctx.step;
  const steps = ctx.kind === "add_crane" ? ADD_CRANE_STEPS : REVISE_STEPS;
  const position = steps.indexOf(step as any) + 1;
  const prefix = position > 0 ? `Step ${position}/${steps.length}: ` : "";
  const hint = ctx.returnToSummary ? ' Reply "back to summary" to return without changing this field.' : "";
  if (ctx.kind === "add_crane") {
    switch (step) {
      case "make": return `${prefix}Enter the crane make (e.g. Tata, Liebherr).${hint}`;
      case "model": return `${prefix}Enter the crane model (e.g. 350, Liebherr LTM 1050).${hint}`;
      case "capacityT": return `${prefix}Enter the capacity in tonnes (e.g. 80).${hint}`;
      case "mainBoomM": return `${prefix}Enter the main boom length in metres (e.g. 60).${hint}`;
      case "yom": return `${prefix}Enter the year of manufacture (e.g. 2019).${hint}`;
      case "serialRegistrationNo": return `${prefix}Enter the serial or registration number (at least 4 characters, e.g. MH04AB1234).${hint}`;
      case "availableFrom": return needsAvailableFrom(ctx.values.currentStatus)
        ? `${prefix}Enter the date (YYYY-MM-DD, e.g. 2026-12-31) this crane becomes available.${hint}`
        : `${prefix}Enter the date (YYYY-MM-DD, e.g. 2026-12-31) this crane becomes available, or reply "skip".${hint}`;
      case "currentLocation": return `${prefix}Enter the crane's city / area (e.g. Pune).${hint}`;
      case "pincode": return `${prefix}Enter the 6-digit pincode (e.g. 411001), or reply "skip".${hint}`;
      case "loadChart": return `${prefix}Upload the load chart as PDF/JPG/PNG (e.g. crane_chart.pdf).${hint}`;
    }
  } else {
    switch (step) {
      case "notAvailableReason": return `Why are you not available to quote for ${ctx.rfqNumber ?? "this RFQ"}? (e.g. crane committed to another site)`;
      case "rentalRate": {
        const basis = ctx.values.rateBasis === "PER_DAY" ? "PER_DAY" : "PER_MONTH";
        return `${prefix}Enter the rental rate in rupees per ${basis === "PER_DAY" ? "day" : "month"} (e.g. ${basis === "PER_DAY" ? "45000" : "450000"}).${hint}`;
      }
      case "mobilisationCharges": return `${prefix}Enter mobilisation charges in rupees (e.g. 0), or "skip".${hint}`;
      case "demobilisationCharges": return `${prefix}Enter demobilisation charges in rupees (e.g. 0), or "skip".${hint}`;
      case "availableFrom": return `${prefix}Enter the date (YYYY-MM-DD, e.g. 2026-12-31) this crane becomes available, or reply "skip".${hint}`;
      case "deviationText": return `${prefix}Enter any deviation from the commercial/technical terms, or reply "skip".${hint}`;
      case "message": return `${prefix}Enter any message for SML, or reply "skip".${hint}`;
      case "loadChart": return `${prefix}Upload the load chart as PDF/JPG/PNG (e.g. crane_chart.pdf).${hint}`;
    }
  }
  return `${prefix}Enter a value.${hint}`;
}

/** Pure portal-rule validation for one chat field (reuses the portal's zod schemas). */
export async function validateChatValue(ctx: ChatContext, step: string, raw: string): Promise<ValidationResult> {
  const value = raw.trim();
  const optionalSkip = ["pincode", "deviationText", "message"].includes(step)
    || step === "loadChart"
    || (step === "availableFrom" && (ctx.kind === "quote" || ctx.kind === "revise" || !needsAvailableFrom(ctx.values.currentStatus)))
    || ((step === "mobilisationCharges" || step === "demobilisationCharges") && value.toLowerCase() === "skip");
  const isSkip = value.toLowerCase() === "skip" || value.toLowerCase() === "none";
  if (isSkip) {
    if (!optionalSkip || (step === "loadChart" && ctx.loadChartRequired)) {
      return { ok: false, error: "This field is required. Enter a value." };
    }
    return { ok: true, value: "" };
  }
  if (step === "loadChart") return { ok: false, error: "Upload a PDF/JPG/PNG load chart, or reply \"skip\"." };
  if (step === "notAvailableReason") {
    if (value.length < 3) return { ok: false, error: "Enter a short reason (at least 3 characters, e.g. crane committed to another site)." };
    return { ok: true, value };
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
      if (!date || Number.isNaN(date.getTime())) return { ok: false, error: "Enter a valid date (e.g. 2026-12-31)" };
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
  if (step === "rentalRate") {
    // Every offer write calls assertRateLimits (thread.service.ts); run the same
    // check on entry so a bad rate never reaches the summary or Confirm.
    try {
      const settings = await getSettings();
      assertRateLimits(Number(parsed.data), (ctx.values.rateBasis === "PER_DAY" ? "PER_DAY" : "PER_MONTH") as any, settings);
    } catch (e: any) {
      return { ok: false, error: String(e?.message ?? "Enter a valid rental rate") };
    }
  }
  if (step === "rateBasis" && ctx.values.rentalRate) {
    // Changing per day ↔ per month must re-check the new basis's limits.
    try {
      const settings = await getSettings();
      assertRateLimits(Number(ctx.values.rentalRate), (parsed.data === "PER_DAY" ? "PER_DAY" : "PER_MONTH") as any, settings);
    } catch (e: any) {
      return { ok: false, error: `${String(e?.message ?? "Rate is outside the limits")}. Enter a new rental rate first.` };
    }
  }
  if (step === "availableFrom" && value) {
    const date = parseDateInput(value);
    if (!date || Number.isNaN(date.getTime())) return { ok: false, error: "Enter a valid date (e.g. 2026-12-31)" };
    if (startOfUtcDay(date) < todayUtcMidnight()) return { ok: false, error: "The available-from date must be today or later" };
  }
  if (step === "acceptsCommercialTerms" && parsed.data === false && !ctx.values.deviationText) {
    return { ok: false, error: "Enter the deviation from SML's terms first." };
  }
  return { ok: true, value };
}

/** Sends exactly one prompt for `ctx.step` and returns the updated context. */
export async function promptChatStep(to: string, ctx: ChatContext, prefix = ""): Promise<ChatContext> {
  const { choices, prompt, buttonText, allowBack } = await choicesForStep(ctx);
  const next: ChatContext = { ...ctx, error: undefined, expiresAt: Date.now() + CONTEXT_TTL_MS };
  const errorLine = ctx.error ? `${ctx.error}\n\n` : "";
  const head = `${prefix ? `${prefix}\n\n` : ""}${errorLine}`;
  if (choices.length > 0) {
    next.page = await sendChoice(to, next, `${head}${prompt}`, choices, ctx.page ?? 0, buttonText, { allowBack });
  } else {
    await metaWhatsApp().sendText({ to, body: `${head}${textPrompt(ctx)}\n\n${CANCEL_HINT}` }).catch(() => null);
  }
  return next;
}

/**
 * Re-checks the complete offer with the portal's own rules before showing a
 * summary. Returns null when valid, or the field to fix with its portal error.
 */
export async function validateCompleteQuoteOffer(
  ctx: ChatContext,
  vendorId: string,
  user: ChatActor,
): Promise<{ field: string; error: string } | null> {
  const v = ctx.values;
  const steps = REVISE_STEPS;
  for (const step of steps) {
    // Load chart is a file, not a text field; it is checked on upload and stored
    // on the crane before the offer is written.
    if (step === "loadChart") {
      if (ctx.loadChartRequired && !ctx.loadChartMediaId) {
        return { field: "loadChart", error: "Upload the load chart as a PDF, JPG or PNG before sending your quote." };
      }
      continue;
    }
    if (step === "availableFrom" && !v.availableFrom && (v.availabilityConfirmed === "true" && ctx.craneStatus !== "RESERVED")) continue;
    const check = await validateChatValue(ctx, step, v[step] ?? "");
    if (!check.ok) return { field: step, error: check.error };
  }
  if (ctx.counterThreadId) {
    const counterThread = await prisma.quoteThread.findUnique({
      where: { id: ctx.counterThreadId },
      select: { id: true },
    });
    if (!counterThread) return { field: "rentalRate", error: "That counter is no longer active." };
    try {
      await previewOffer(counterThread.id, user as any, quoteOfferPayload(ctx) as any);
    } catch (err: any) {
      const field = String(err?.details?.[0]?.path ?? "").split(".")[0] || "rentalRate";
      return { field, error: friendlyError(err, "Check your quote details.") };
    }
    return null;
  }
  await ensureThreadForCrane(ctx.rfqId!, vendorId, v.craneId);
  const thread = await prisma.quoteThread.findUnique({
    where: { rfqId_vendorId_craneId: { rfqId: ctx.rfqId!, vendorId, craneId: v.craneId } },
    select: { id: true },
  });
  if (!thread) return { field: "craneId", error: "That crane is not on this RFQ anymore. Choose another crane." };
  try {
    await previewOffer(thread.id, user as any, quoteOfferPayload(ctx) as any);
  } catch (err: any) {
    const field = String(err?.details?.[0]?.path ?? "").split(".")[0] || "rentalRate";
    return { field, error: friendlyError(err, "Check your quote details.") };
  }
  return null;
}

export async function startAddCraneChat(input: {
  to: string;
  vendorId: string;
  contactName: string;
  context?: Record<string, any>;
}): Promise<void> {
  const ctx = makeChatContext({
    kind: "add_crane",
    step: ADD_CRANE_STEPS[0],
    values: {},
    rfqId: input.context?.rfqId ?? null,
  });
  const updated = await promptChatStep(input.to, ctx, `Hi ${input.contactName}, let's add the crane step by step in chat.`);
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
  cranePicker?: "main" | "all";
}): Promise<void> {
  const ctx = makeChatContext({
    kind: "quote",
    step: QUOTE_STEPS[0],
    values: {},
    rfqId: input.rfqId,
    rfqNumber: input.rfqNumber,
    craneOptions: input.craneOptions,
    suggestedOption: input.suggestedOption,
    cranePicker: input.cranePicker ?? "main",
  });
  const updated = await promptChatStep(input.to, ctx, `Hi ${input.contactName}, let's submit the quote step by step in chat.`);
  await saveChatState(input.to, CHAT_STATE, updated, input.vendorId);
}

function isoToInputDate(value: Date | string | null | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

/** Starts a revision from the latest quotation's current values. */
export async function startReviseQuoteChat(input: {
  to: string;
  vendorId: string;
  contactName: string;
  quotationId: string;
  user?: ChatActor;
}): Promise<void> {
  const quote = await prisma.quotation.findFirst({
    where: { id: input.quotationId, vendorId: input.vendorId },
    include: {
      rfq: { select: { rfqNumber: true, status: true } },
      crane: { select: { craneCode: true, make: true, model: true, capacityT: true, currentStatus: true, loadChartFileRef: true, loadChartFileName: true } },
      thread: { select: { status: true } },
    },
  });
  if (!quote || quote.rfq.status !== "OPEN") {
    await metaWhatsApp().sendText({
      to: input.to,
      body: "That RFQ is no longer open for quotations. Reply \"menu\" for options.",
    }).catch(() => null);
    return;
  }
  if (!quote.isLatest || quote.status === "WITHDRAWN" || quote.thread?.status !== "WAITING_FOR_SML") {
    await metaWhatsApp().sendText({
      to: input.to,
      body: "This quote cannot be revised right now. Reply \"menu\" for options.",
    }).catch(() => null);
    return;
  }
  const values: Record<string, string> = {
    craneId: quote.craneId,
    rentalRate: String(Number(quote.rentalRate)),
    rateBasis: quote.rateBasis,
    mobilisationCharges: String(Number(quote.mobilisationCharges)),
    demobilisationCharges: String(Number(quote.demobilisationCharges)),
    taxBasis: quote.taxBasis,
    availabilityConfirmed: quote.availabilityConfirmed ? "true" : "false",
    availableFrom: isoToInputDate(quote.availableFrom),
    acceptsCommercialTerms: quote.acceptsCommercialTerms ? "true" : "false",
    deviationText: quote.deviationText ?? "",
    message: quote.message ?? quote.remarks ?? "",
  };
  const craneLabel = `${quote.crane.craneCode ?? "Crane"} · ${quote.crane.make} ${quote.crane.model} ${Number(quote.crane.capacityT)}T`;
  const ctx = makeChatContext({
    kind: "revise",
    step: "summary",
    values,
    previousValues: { ...values },
    revisionQuoteId: quote.id,
    rfqId: quote.rfqId,
    rfqNumber: quote.rfq.rfqNumber,
    craneLabel,
    craneStatus: quote.crane.currentStatus,
    loadChartRequired: !quote.crane.loadChartFileRef && !quote.crane.loadChartFileName,
  });
  await sendSummary(input.to, input.vendorId, ctx, input.user ?? {
    id: "", email: "", role: "vendor_user", vendorId: input.vendorId,
  } as ChatActor);
}

/**
 * Pre-fills a revise summary to answer SML's counter on `threadId`.
 * Pre-fills from the vendor's own standing offer (so the vendor improves its own
 * terms rather than blindly re-typing SML's counter), falling back to the counter
 * for any missing field. Saving goes through `appendOffer(..., "counter", ...)` so
 * the new version is a VENDOR offer and the thread moves to WAITING_FOR_SML.
 */
export async function startCounterReviseChat(input: {
  to: string;
  vendorId: string;
  contactName?: string;
  threadId: string;
  quotationId: string;
  user: ChatActor;
}): Promise<void> {
  const checked = await validateVendorCounter(input.threadId, input.vendorId, input.quotationId);
  if (!checked.ok) {
    await prisma.whatsAppConversation.updateMany({
      where: { phone: input.to },
      data: { state: "IDLE", context: Prisma.DbNull },
    }).catch(() => null);
    await metaWhatsApp().sendText({ to: input.to, body: checked.reason }).catch(() => null);
    return;
  }
  const { thread, quote, craneLabel } = checked;
  const vendorBase = await prisma.quotation.findFirst({
    where: { threadId: thread.id, offeredBy: "VENDOR" },
    orderBy: { version: "desc" },
  });
  const pick = <T,>(fromVendor: T | null | undefined, fromCounter: T): T =>
    fromVendor === null || fromVendor === undefined ? fromCounter : fromVendor;

  const values: Record<string, string> = {
    craneId: thread.craneId,
    rentalRate: String(Number(pick(vendorBase?.rentalRate, quote.rentalRate))),
    rateBasis: pick(vendorBase?.rateBasis, quote.rateBasis),
    mobilisationCharges: String(Number(pick(vendorBase?.mobilisationCharges, quote.mobilisationCharges) ?? 0)),
    demobilisationCharges: String(Number(pick(vendorBase?.demobilisationCharges, quote.demobilisationCharges) ?? 0)),
    taxBasis: pick(vendorBase?.taxBasis, quote.taxBasis),
    availabilityConfirmed: pick(vendorBase?.availabilityConfirmed, quote.availabilityConfirmed) ? "true" : "false",
    availableFrom: isoToInputDate(pick(vendorBase?.availableFrom, quote.availableFrom)),
    acceptsCommercialTerms: pick(vendorBase?.acceptsCommercialTerms, quote.acceptsCommercialTerms) ? "true" : "false",
    deviationText: pick(vendorBase?.deviationText, quote.deviationText) ?? "",
    message: pick(vendorBase?.message ?? vendorBase?.remarks, quote.message ?? quote.remarks) ?? "",
  };

  const ctx = makeChatContext({
    kind: "revise",
    step: "summary",
    values,
    previousValues: { ...values },
    counterThreadId: thread.id,
    counterQuotationId: quote.id,
    rfqId: thread.rfqId,
    rfqNumber: thread.rfq.rfqNumber,
    craneLabel,
    craneStatus: thread.crane.currentStatus,
    loadChartRequired: !thread.crane.loadChartFileRef && !thread.crane.loadChartFileName,
  });
  await sendSummary(input.to, input.vendorId, ctx, input.user);
}

/** Saves a counter-revise summary as a vendor counter response on the thread. */
export async function submitCounterResponseFromWhatsApp(input: {
  to: string;
  vendorId: string;
  user: ChatActor;
  context: ChatContext;
}): Promise<void> {
  const { to, vendorId, user, context } = input;
  const threadId = context.counterThreadId;
  if (!threadId) return;
  await setSavingState(to, TASK_STATE.QUOTE_SAVING, context);

  const fresh = await validateVendorCounter(threadId, vendorId, context.counterQuotationId);
  if (!fresh.ok) {
    await resetChatState(to);
    await openValidatedCounterCard(to, vendorId, threadId, context.counterQuotationId, "Your revised offer was not sent.");
    return;
  }

  try {
    const chart = loadChartFile(context);
    if (chart) {
      await storeLoadChartForCrane(context.values.craneId, chart, user, "whatsapp_chat");
    }
    const { appendOffer } = await import("./thread.service");
    await appendOffer(threadId, user as any, "counter", {
      ...quoteOfferPayload(context),
      expectedVersion: fresh.thread.version,
      acknowledgeWarnings: true,
    });
    const label = context.craneLabel ?? fresh.craneLabel;
    await setConversationAfterQuote(to, vendorId, {
      rfqId: context.rfqId,
      rfqNumber: context.rfqNumber ?? fresh.thread.rfq.rfqNumber,
      craneLabel: label,
      taskId: context.taskId,
      saved: true,
      body: `Quote sent back to SML for ${context.rfqNumber ?? fresh.thread.rfq.rfqNumber} (${label}) in response to SML's counter.`,
    });
  } catch (err: any) {
    const code = String(err?.code ?? "");
    const fieldPath = String(err?.details?.[0]?.path ?? "").split(".")[0];
    const stateCodes = new Set([
      "VERSION_CONFLICT", "THREAD_CLOSED", "RFQ_AWARDED", "RFQ_CANCELLED",
      "NOT_ALLOWED", "NOT_YOUR_TURN", "NOT_FOUND", "LOAD_CHART_REQUIRED",
    ]);
    if (code && stateCodes.has(code) && !(fieldPath && (REVISE_STEPS as readonly string[]).includes(fieldPath))) {
      await resetChatState(to);
      const after = await validateVendorCounter(threadId, vendorId);
      if (after.ok) {
        await metaWhatsApp().sendText({
          to,
          body: `Your revised offer was not sent yet: ${friendlyError(err, "this counter just changed")}. Here is the current counter, still open to answer.`,
        }).catch(() => null);
        await startCounterReviseChat({ to, vendorId, threadId, quotationId: after.quote.id, user });
      } else {
        await openValidatedCounterCard(to, vendorId, threadId, undefined, "Your revised offer was not sent.");
      }
      return;
    }
    await handleQuoteSaveFailure(to, vendorId, user, context, err, "Counter response not sent");
  }
}

/** Sends a revision to the portal's own revision service, same as the portal form. */
export async function submitRevisionFromWhatsApp(input: {
  to: string;
  vendorId: string;
  user: ChatActor;
  context: ChatContext;
  revisionQuoteId: string;
}): Promise<void> {
  const { to, vendorId, user, context, revisionQuoteId } = input;
  const { reviseThroughThread } = await import("./thread.service");
  await setSavingState(to, TASK_STATE.QUOTE_SAVING, context);
  try {
    const chart = loadChartFile(context);
    if (chart) {
      await storeLoadChartForCrane(context.values.craneId, chart, user, "whatsapp_chat");
    }
    const v = context.values;
    await reviseThroughThread(
      revisionQuoteId,
      {
        rentalRate: Number(v.rentalRate),
        rateBasis: v.rateBasis,
        mobilisationCharges: Number(v.mobilisationCharges || 0),
        demobilisationCharges: Number(v.demobilisationCharges || 0),
        taxBasis: v.taxBasis,
        availabilityConfirmed: v.availabilityConfirmed === "true",
        availableFrom: v.availableFrom || null,
        deviationText: v.deviationText || null,
        remarks: v.message || null,
        acceptsCommercialTerms: v.acceptsCommercialTerms !== "false",
      },
      user as any,
    );
    const label = context.craneLabel ?? "your crane";
    await setConversationAfterQuote(to, vendorId, {
      rfqId: context.rfqId,
      rfqNumber: context.rfqNumber,
      craneLabel: label,
      taskId: context.taskId,
      saved: true,
      body: `Quote revised for ${context.rfqNumber ?? "this RFQ"} (${label}).`,
    });
  } catch (err: any) {
    await handleQuoteSaveFailure(to, vendorId, user, context, err, "Quote not sent");
  }
}

async function setConversationAfterQuote(
  to: string,
  vendorId: string,
  data: { rfqId?: string; rfqNumber?: string; craneLabel: string; taskId: string; saved?: boolean; body: string },
): Promise<void> {
  const menu = makeMenuContext();
  const savedContext = makeStateContext("quote_submitted", {
    rfqId: data.rfqId,
    rfqNumber: data.rfqNumber,
    craneLabel: data.craneLabel,
    taskId: data.taskId,
    menuId: menu.menuId,
  });
  await prisma.whatsAppConversation.upsert({
    where: { phone: to },
    create: { phone: to, state: TASK_STATE.QUOTE_SUBMITTED, vendorId, context: savedContext as any },
    update: { state: TASK_STATE.QUOTE_SUBMITTED, context: savedContext as any },
  }).catch(() => null);
  await metaWhatsApp().sendButtons({
    to,
    bodyText: `${data.body} Choose what to do next:`,
    buttons: [
      { id: menuButtonId(menu.menuId, "rfqs"), title: "My RFQs" },
      { id: menuButtonId(menu.menuId, "main"), title: "Main menu" },
    ],
  }).catch(async () => {
    await metaWhatsApp().sendText({ to, body: `${data.body} Reply "menu" for options.` }).catch(() => null);
  });
}

/**
 * A save failure says "Quote not sent", names the reason, asks only for the
 * wrong field (keeping every other answer) and returns to the summary.
 */
async function handleQuoteSaveFailure(
  to: string,
  vendorId: string,
  user: ChatActor,
  context: ChatContext,
  err: any,
  heading: string,
): Promise<void> {
  const fieldPath = String(err?.details?.[0]?.path ?? "");
  const field = fieldPath.split(".")[0];
  const message = friendlyError(err, "Could not submit quote.");
  if (field && (REVISE_STEPS as readonly string[]).includes(field)) {
    const next: ChatContext = {
      ...context,
      step: field,
      error: `${heading}: ${message}. Only this field needs to be corrected.`,
      returnToSummary: true,
    };
    const updated = await promptChatStep(to, next);
    await saveChatState(to, CHAT_STATE, updated, vendorId);
  } else {
    await metaWhatsApp().sendText({
      to,
      body: `${heading}: ${message}. Tap Edit to change a value, or reply "cancel".`,
    }).catch(() => null);
    await sendSummary(to, vendorId, { ...context, step: "summary" }, user);
  }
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
    acceptsCommercialTerms: v.acceptsCommercialTerms !== "false",
    onBehalfOfVendor: false,
  };
}

function loadChartFile(ctx: ChatContext): WhatsAppFileRef | null {
  return ctx.loadChartMediaId
    ? { id: ctx.loadChartMediaId, fileName: ctx.loadChartFileName }
    : null;
}

/** One confirmation message with Add another / My cranes / Main menu buttons. */
export async function sendCraneSavedOptions(
  to: string,
  body: string,
  vendorId: string,
  extra: { craneCode?: string | null; craneId?: string; make?: string; model?: string; taskId?: string } = {},
): Promise<void> {
  const menu = makeMenuContext();
  const context = makeStateContext("crane_saved", { ...extra, menuId: menu.menuId });
  await prisma.whatsAppConversation.upsert({
    where: { phone: to },
    create: { phone: to, state: TASK_STATE.CRANE_SAVED, vendorId, context: context as any },
    update: { state: TASK_STATE.CRANE_SAVED, vendorId, context: context as any },
  }).catch(() => null);
  await metaWhatsApp().sendButtons({
    to,
    bodyText: body.slice(0, 4000),
    buttons: [
      { id: menuButtonId(menu.menuId, "add_another"), title: "Add another" },
      { id: menuButtonId(menu.menuId, "cranes"), title: "My cranes" },
      { id: menuButtonId(menu.menuId, "main"), title: "Main menu" },
    ],
  }).catch(async () => {
    await metaWhatsApp().sendText({
      to,
      body: `${body.slice(0, 4000)}\nReply "menu" for options.`,
    }).catch(() => null);
  });
}

async function sendSummary(to: string, vendorId: string, ctx: ChatContext, user: ChatActor): Promise<void> {
  let body: string;
  let buttons: Array<{ id: string; title: string }>;
  if (ctx.kind === "add_crane") {
    const v = ctx.values;
    const [stateRow, typeRow] = await Promise.all([
      prisma.state.findUnique({ where: { code: v.stateCode }, select: { name: true } }).catch(() => null),
      prisma.craneType.findUnique({ where: { code: v.typeOfCraneCode }, select: { name: true } }).catch(() => null),
    ]);
    const div = "──────────";
    body = [
      `📋 Add crane — please confirm:`,
      div,
      `State: ${stateRow?.name ?? v.stateCode}`,
      `City: ${v.currentLocation}${v.pincode ? ` · ${v.pincode}` : ""}`,
      div,
      `Type: ${craneTypeLabel(v.typeOfCraneCode, typeRow?.name)}`,
      `Make / Model: ${v.make} ${v.model}`,
      `Capacity: ${v.capacityT}T · Main boom: ${v.mainBoomM}m`,
      `YOM: ${v.yom} · Serial: ${v.serialRegistrationNo}`,
      div,
      `Status: ${CRANE_STATUS_LABELS[v.currentStatus as keyof typeof CRANE_STATUS_LABELS] ?? v.currentStatus}${v.availableFrom ? ` (from ${v.availableFrom})` : ""}`,
      `Load chart: ${ctx.loadChartMediaId ? (ctx.loadChartFileName ?? "attached") : "not attached"}`,
      `\n${CANCEL_HINT}`,
    ].join("\n");
    buttons = [
      { id: chatNavId(ctx, "save"), title: "Confirm" },
      { id: chatNavId(ctx, "edit"), title: "Edit" },
      { id: chatNavId(ctx, "cancel"), title: "Cancel" },
    ];
  } else {
    const v = ctx.values;
    const invalid = await validateCompleteQuoteOffer(ctx, vendorId, user);
    let totalLine = "";
    let workingLine = "";
    let warnings = "";
    // Only a fully valid offer gets a summary with Confirm.
    if (invalid) {
      const next: ChatContext = { ...ctx, step: invalid.field, error: invalid.error, returnToSummary: true };
      const updated = await promptChatStep(to, next);
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
    const thread = await prisma.quoteThread.findUnique({
      where: ctx.counterThreadId
        ? { id: ctx.counterThreadId }
        : { rfqId_vendorId_craneId: { rfqId: ctx.rfqId!, vendorId, craneId: v.craneId } },
      select: { id: true },
    });
    if (thread) {
      const preview: any = await previewOffer(thread.id, user as any, quoteOfferPayload(ctx) as any);
      const total = preview?.result?.totalQuotedValue ?? preview?.totalQuotedValue;
      if (total !== undefined) totalLine = `Total: ${formatInr(Number(total), 2)}`;
      const note = preview?.result?.calculationNote;
      if (note) workingLine = `How the total is worked out: ${note}`;
      const list = (preview?.result?.warnings ?? preview?.warnings ?? []) as Array<{ message: string }>;
      if (list.length) warnings = list.map((w) => `• ${w.message}`).join("\n");
    }
    const prev = ctx.previousValues;
    const div = "──────────";
    const isRevise = ctx.kind === "revise";
    const quoteLines = [
      ctx.counterThreadId
        ? `📋 Revise quote (response to SML counter) — ${ctx.rfqNumber ?? "RFQ"}`
        : `📋 ${isRevise ? "Revise quote" : "Quote"} — ${ctx.rfqNumber ?? "RFQ"}`,
      div,
      `Crane: ${ctx.craneLabel ?? v.craneId}`,
      div,
      `Rate: ${formatInr(Number(v.rentalRate), 2)} ${v.rateBasis === "PER_DAY" ? "per day" : "per month"}`,
      `GST: ${v.taxBasis === "INCLUSIVE_OF_GST" ? "included" : "extra"}`,
      `Mob: ${formatInr(Number(v.mobilisationCharges || 0), 2)} · Demob: ${formatInr(Number(v.demobilisationCharges || 0), 2)}`,
      totalLine ? `▶ ${totalLine}` : "",
      workingLine ? `  ${workingLine.replace("How the total is worked out: ", "")}` : "",
      div,
      `Available: ${v.availabilityConfirmed === "true" ? "Confirmed" : "Not confirmed"}${v.availableFrom ? ` from ${v.availableFrom}` : ""}`,
      `Terms: ${v.acceptsCommercialTerms === "false" ? "Not accepted" : "Accepted"}`,
      v.deviationText ? `Deviation: ${v.deviationText}` : "",
      v.message ? `Note: ${v.message}` : "",
      `Load chart: ${ctx.loadChartMediaId ? (ctx.loadChartFileName ?? "attached") : (ctx.loadChartRequired ? "not attached" : "on file")}`,
      warnings ? `\nWarnings:\n${warnings}` : "",
    ].filter(Boolean);
    if (prev) {
      const diffLines: string[] = [];
      const labels: Record<string, string> = {
        rentalRate: "Rate", rateBasis: "Rate basis", mobilisationCharges: "Mobilisation",
        demobilisationCharges: "Demobilisation", taxBasis: "GST",
        availabilityConfirmed: "Available", availableFrom: "Available from",
        acceptsCommercialTerms: "Terms", deviationText: "Deviation", message: "Note",
      };
      const fmtVal = (field: string, val: string | undefined): string => {
        if (val === undefined || val === "") return "—";
        if (field === "rentalRate" || field === "mobilisationCharges" || field === "demobilisationCharges") {
          return formatInr(Number(val), 2);
        }
        if (field === "rateBasis") return val === "PER_DAY" ? "per day" : "per month";
        if (field === "taxBasis") return val === "INCLUSIVE_OF_GST" ? "GST included" : "GST extra";
        if (field === "availabilityConfirmed") return val === "true" ? "Confirmed" : "Not confirmed";
        if (field === "acceptsCommercialTerms") return val === "true" ? "Accepted" : "Not accepted";
        return val;
      };
      for (const [field, label] of Object.entries(labels)) {
        const before = fmtVal(field, prev[field]);
        const after = fmtVal(field, v[field]);
        if (before !== after) diffLines.push(`${label}: ${before} → ${after}`);
      }
      if (ctx.loadChartMediaId) diffLines.push("Load chart: new upload");
      if (diffLines.length) {
        quoteLines.push(div, "Changes:", ...diffLines);
      } else {
        quoteLines.push(div, "No changes — same as your current quote.");
      }
    }
    quoteLines.push(
      `\n${ctx.counterThreadId ? "Send this counter response?" : ctx.kind === "revise" ? "Send this revision?" : "Send this quote?"} ${CANCEL_HINT}`,
    );
    body = quoteLines.join("\n");
    buttons = [
      { id: chatNavId(ctx, "send"), title: "Confirm" },
      { id: chatNavId(ctx, "edit"), title: "Edit" },
      { id: chatNavId(ctx, "cancel"), title: "Cancel" },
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
    acceptsCommercialTerms: "Commercial terms",
    deviationText: "Deviations",
    message: "Message",
  };
  const steps = ctx.kind === "add_crane" ? ADD_CRANE_STEPS : REVISE_STEPS;
  const page = ctx.editPage ?? 0;
  const start = page * EDIT_PAGE_SIZE;
  const fields = steps.slice(start, start + EDIT_PAGE_SIZE);
  const hasMore = start + EDIT_PAGE_SIZE < steps.length;
  const rows = fields.map((s) => ({ id: chatNavId({ ...ctx, editPage: page }, "edit_field", s), title: labels[s] ?? s }));
  if (hasMore) rows.push({ id: chatNavId({ ...ctx, editPage: page }, "edit_more"), title: "More fields" });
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

async function setSavingState(to: string, state: string, ctx: ChatContext): Promise<void> {
  await prisma.whatsAppConversation.upsert({
    where: { phone: to },
    create: { phone: to, state, context: ctx as any },
    update: { state, context: ctx as any },
  }).catch(() => null);
}

async function saveCraneFromChat(input: ChatReplyInput): Promise<void> {
  const { to, vendorId, user, context } = input;
  await setSavingState(to, TASK_STATE.CHAT_SAVING, context);
  try {
    const { crane, loadChartStored } = await saveCraneFromWhatsApp({
      payload: addCranePayload(context, vendorId),
      loadChart: loadChartFile(context),
      actor: user,
      vendorId,
      phone: to,
      source: "whatsapp_chat",
    });
    const chartNote = context.loadChartMediaId
      ? loadChartStored ? " Load chart saved." : " Load chart could not be saved (wrong type or over 10 MB); upload it in the portal."
      : "";
    await sendCraneSavedOptions(
      to,
      `Crane saved: ${crane.craneCode ?? crane.id} (${crane.make} ${crane.model}, ${crane.capacityT}T).${chartNote} Choose what to do next:`,
      vendorId,
      { craneCode: crane.craneCode ?? null, craneId: crane.id, make: crane.make, model: crane.model, taskId: context.taskId },
    );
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
      await saveChatState(to, CHAT_STATE, { ...context, step: "summary" }, vendorId);
    }
  }
}

async function submitQuoteFromChat(input: ChatReplyInput): Promise<void> {
  const { to, vendorId, user, context } = input;
  await setSavingState(to, TASK_STATE.QUOTE_SAVING, context);
  try {
    await submitQuoteFromWhatsApp({
      rfqId: context.rfqId ?? "",
      craneId: context.values.craneId,
      offer: quoteOfferPayload(context),
      loadChart: loadChartFile(context),
      actor: user,
      vendorId,
      source: "whatsapp_chat",
    });
    const label = context.craneLabel ?? String(context.values.craneId ?? "your crane");
    const menu = makeMenuContext();
    const savedContext = makeStateContext("quote_submitted", {
      rfqId: context.rfqId,
      rfqNumber: context.rfqNumber,
      craneLabel: label,
      taskId: context.taskId,
      menuId: menu.menuId,
    });
    await prisma.whatsAppConversation.upsert({
      where: { phone: to },
      create: { phone: to, state: TASK_STATE.QUOTE_SUBMITTED, vendorId, context: savedContext as any },
      update: { state: TASK_STATE.QUOTE_SUBMITTED, context: savedContext as any },
    }).catch(() => null);
    await metaWhatsApp().sendButtons({
      to,
      bodyText: `Quote submitted for ${context.rfqNumber ?? "this RFQ"} (${label}). Choose what to do next:`,
      buttons: [
        { id: menuButtonId(menu.menuId, "rfqs"), title: "My RFQs" },
        { id: menuButtonId(menu.menuId, "main"), title: "Main menu" },
      ],
    }).catch(async () => {
      await metaWhatsApp().sendText({ to, body: `Quote submitted for ${context.rfqNumber ?? "this RFQ"} (${label}). Reply "menu" for options.` }).catch(() => null);
    });
  } catch (err: any) {
    await handleQuoteSaveFailure(to, vendorId, user, context, err, "Quote not sent");
  }
}

async function cancelChat(input: ChatReplyInput): Promise<void> {
  await resetChatState(input.to);
  if (input.sendMenuWithNote) await input.sendMenuWithNote("Cancelled.");
  else await metaWhatsApp().sendText({ to: input.to, body: 'Cancelled. Reply "menu" for options.' }).catch(() => null);
}

/** Checks the RFQ is still open to this vendor before continuing a quote chat. */
async function assertQuoteChatAllowed(
  ctx: ChatContext,
  vendorId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (ctx.counterThreadId) {
    const check = await validateVendorCounter(ctx.counterThreadId, vendorId, ctx.counterQuotationId);
    return check.ok
      ? { ok: true }
      : { ok: false, reason: check.reason };
  }
  if (ctx.kind !== "quote" || !ctx.rfqId) return { ok: true };
  const rfq = await prisma.rfq.findFirst({
    where: { id: ctx.rfqId, status: "OPEN", recipients: { some: { vendorId } } },
    select: { id: true },
  });
  return rfq ? { ok: true } : { ok: false, reason: "That RFQ is no longer open for quotations." };
}

/**
 * Handles one inbound reply while the vendor is in the exclusive chat wizard.
 * Every interactive ID is checked against the active task/step/page; typed
 * replies apply only to the current (last shown) question.
 */
export async function handleChatFlowReply(input: ChatReplyInput): Promise<void> {
  const { to, message, vendorId, user } = input;
  let ctx = input.context;
  const interactiveId = message.interactiveId ?? "";
  const text = (message.text || message.interactiveTitle || "").trim();
  const parsed = parseChatActionId(interactiveId);

  if (parsed && parsed.taskId !== ctx.taskId) {
    // Button from a finished/older task: never silently show the main menu.
    await resetChatState(to);
    if (input.sendMenuWithNote) {
      await input.sendMenuWithNote("That task has already finished or been cancelled. Please start again from the main menu.");
    } else {
      await metaWhatsApp().sendText({ to, body: 'That task has already finished. Reply "menu" for options.' }).catch(() => null);
    }
    return;
  }
  if (parsed?.kind === "nav" && parsed.action === "cancel") {
    await cancelChat(input);
    return;
  }
  const allowed = await assertQuoteChatAllowed(ctx, vendorId);
  if (!allowed.ok) {
    await resetChatState(to);
    if (ctx.counterThreadId) {
      await openValidatedCounterCard(to, vendorId, ctx.counterThreadId, ctx.counterQuotationId, "Your revised offer was not sent.");
      return;
    }
    if (input.sendMenuWithNote) await input.sendMenuWithNote("That RFQ is no longer open for quotations.");
    else await metaWhatsApp().sendText({ to, body: 'That RFQ is no longer open. Reply "menu" for options.' }).catch(() => null);
    return;
  }

  const wrongStep = async () => {
    if (ctx.step === "summary") {
      await sendSummary(to, vendorId, ctx, user);
      return;
    }
    const updated = await promptChatStep(to, { ...ctx, error: "That option is from an earlier step. Here is the current question:" });
    await saveChatState(to, CHAT_STATE, updated, vendorId);
  };

  if (parsed?.kind === "choice") {
    if (parsed.step !== ctx.step || parsed.page !== (ctx.page ?? 0) || !isChatChoiceStep(ctx)) {
      await wrongStep();
      return;
    }
  }
  if (parsed?.kind === "nav" && (parsed.action === "more" || parsed.action === "back")) {
    if (!isChatChoiceStep(ctx)) { await wrongStep(); return; }
  }
  if (parsed?.kind === "nav" && parsed.action === "edit_more" && parsed.taskId !== ctx.taskId) { await wrongStep(); return; }

  // Edit-field taps must be handled before the summary block, otherwise tapping
  // a field in the edit list falls through as an unrecognised summary reply.
  if (parsed?.kind === "nav" && (parsed.action === "edit_field" || parsed.action === "edit_more")) {
    if (ctx.step !== "summary") { await wrongStep(); return; }
    if (parsed.action === "edit_field") {
      const field = parsed.field ?? "";
      const steps = ctx.kind === "add_crane" ? ADD_CRANE_STEPS : REVISE_STEPS;
      if (!(steps as readonly string[]).includes(field)) {
        await sendEditChoices(to, vendorId, ctx);
        return;
      }
      ctx = { ...ctx, step: field, page: 0, error: undefined, returnToSummary: true };
      const updated = await promptChatStep(to, ctx);
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
    ctx = { ...ctx, editPage: (ctx.editPage ?? 0) + 1 };
    await sendEditChoices(to, vendorId, ctx);
    return;
  }

  // Summary buttons (and typed CONFIRM / EDIT / CANCEL).
  if (parsed?.kind === "nav" && ["save", "send", "edit"].includes(parsed.action) && ctx.step !== "summary") {
    await wrongStep();
    return;
  }
  if (ctx.step === "summary") {
    if (text.toLowerCase() === "back to summary") {
      await sendSummary(to, vendorId, { ...ctx, error: undefined }, user);
      return;
    }
    if (parsed?.kind === "nav" && parsed.action === "edit") {
      await sendEditChoices(to, vendorId, { ...ctx, editPage: 0 });
      return;
    }
    if (parsed?.kind === "nav" && parsed.action === "save" && ctx.kind === "add_crane") {
      await saveCraneFromChat(input);
      return;
    }
    if (parsed?.kind === "nav" && parsed.action === "send" && ctx.kind === "quote") {
      await submitQuoteFromChat(input);
      return;
    }
    if (ctx.counterThreadId && parsed?.kind === "nav" && parsed.action === "send") {
      await submitCounterResponseFromWhatsApp({ to, vendorId, user, context: ctx });
      return;
    }
    if (parsed?.kind === "nav" && parsed.action === "send" && ctx.kind === "revise" && ctx.revisionQuoteId) {
      await submitRevisionFromWhatsApp({
        to, vendorId, user, context: ctx, revisionQuoteId: ctx.revisionQuoteId,
      });
      return;
    }
    if (/^(edit|no)$/i.test(text)) {
      await sendEditChoices(to, vendorId, { ...ctx, editPage: 0 });
      return;
    }
    if (ctx.kind === "add_crane" && /^(confirm|save|yes)$/i.test(text)) {
      await saveCraneFromChat(input);
      return;
    }
    if (ctx.kind === "quote" && /^(confirm|send|yes)$/i.test(text)) {
      await submitQuoteFromChat(input);
      return;
    }
    if (ctx.counterThreadId && /^(confirm|send|yes)$/i.test(text)) {
      await submitCounterResponseFromWhatsApp({ to, vendorId, user, context: ctx });
      return;
    }
    if (ctx.kind === "revise" && /^(confirm|send|yes)$/i.test(text) && ctx.revisionQuoteId) {
      await submitRevisionFromWhatsApp({
        to, vendorId, user, context: ctx, revisionQuoteId: ctx.revisionQuoteId,
      });
      return;
    }
    if (ctx.step === "summary") {
      await sendSummary(to, vendorId, ctx, user);
      return;
    }
    const updated = await promptChatStep(to, { ...ctx, error: undefined });
    await saveChatState(to, CHAT_STATE, updated, vendorId);
    return;
  }

  // Edit field list (only when editing from summary).
  if (parsed?.kind === "nav" && (parsed.action === "edit_field" || parsed.action === "edit_more") && ctx.step !== "summary") {
    await wrongStep();
    return;
  }
  if (parsed?.kind === "nav" && parsed.action === "edit_field") {
    const field = parsed.field ?? "";
    const steps = ctx.kind === "add_crane" ? ADD_CRANE_STEPS : REVISE_STEPS;
    if (!(steps as readonly string[]).includes(field)) {
      await sendEditChoices(to, vendorId, ctx);
      return;
    }
    ctx = { ...ctx, step: field, page: 0, error: undefined, returnToSummary: true };
    const updated = await promptChatStep(to, ctx);
    await saveChatState(to, CHAT_STATE, updated, vendorId);
    return;
  }
  if (parsed?.kind === "nav" && parsed.action === "edit_more") {
    ctx = { ...ctx, editPage: (ctx.editPage ?? 0) + 1 };
    await sendEditChoices(to, vendorId, ctx);
    return;
  }

  // "more" / "back" paging on choice steps.
  const moreRequested = (parsed?.kind === "nav" && parsed.action === "more") || text.toLowerCase() === "more";
  if (moreRequested && isChatChoiceStep(ctx)) {
    const { choices } = await choicesForStep(ctx);
    const maxPage = chatChoicePageCount(choices.length);
    const nextPage = Math.min((ctx.page ?? 0) + 1, maxPage);
    const updated = await promptChatStep(to, { ...ctx, page: nextPage, error: nextPage === (ctx.page ?? 0) ? "That is the last page." : undefined });
    await saveChatState(to, CHAT_STATE, updated, vendorId);
    return;
  }
  const backRequested = (parsed?.kind === "nav" && parsed.action === "back")
    || (ctx.step === "craneId" && ctx.cranePicker === "all" && /^(back|previous)$/i.test(text));
  if (backRequested && ctx.step === "craneId" && ctx.cranePicker === "all") {
    const updated = await promptChatStep(to, { ...ctx, cranePicker: "main", page: 0, error: undefined });
    await saveChatState(to, CHAT_STATE, updated, vendorId);
    return;
  }

  // Load chart upload: same stored file as Flow's DocumentPicker.
  if (ctx.step === "loadChart" && (message.kind === "document" || message.kind === "image")) {
    const media = message.media?.[0];
    if (!media) {
      const updated = await promptChatStep(to, { ...ctx, error: "Upload a PDF/JPG/PNG load chart (e.g. crane_chart.pdf)." });
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
    if (media.mimeType && !ALLOWED_CHART_MIME.includes(media.mimeType)) {
      const updated = await promptChatStep(to, { ...ctx, error: "Only PDF, JPG or PNG load charts are accepted. Example: crane_chart.pdf" });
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
  if (parsed?.kind === "choice") {
    raw = parsed.raw;
  } else if (isChatChoiceStep(ctx)) {
    const { choices } = await choicesForStep(ctx);
    const start = (ctx.page ?? 0) * LIST_PAGE_SIZE;
    const visible = choices.slice(start, start + LIST_PAGE_SIZE);
    const index = Number(text) - 1;
    const byNumber = /^\d+$/.test(text) && Number.isInteger(index) && index >= 0 && index < visible.length ? visible[index] : undefined;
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
    if (raw === CHAT_NOT_AVAILABLE) {
      const updated = await promptChatStep(to, { ...ctx, step: "notAvailableReason", page: 0, error: undefined });
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
  }
  if (ctx.step === "notAvailableReason") {
    const check = await validateChatValue(ctx, ctx.step, raw);
    if (!check.ok) {
      const updated = await promptChatStep(to, { ...ctx, error: check.error });
      await saveChatState(to, CHAT_STATE, updated, vendorId);
      return;
    }
    try {
      const reason = await recordRfqNotAvailable({
        rfqId: ctx.rfqId ?? "",
        vendorId,
        reason: check.value,
        actor: user,
        source: "whatsapp_chat",
      });
      await resetChatState(to);
      await metaWhatsApp().sendText({ to, body: `Thanks. We recorded that you are not available for this RFQ.${reason ? ` Reason: ${reason}` : ""} Reply "menu" for options.` }).catch(() => null);
    } catch (err: any) {
      await resetChatState(to);
      const message = friendlyError(err, "Could not record your response.");
      if (input.sendMenuWithNote) await input.sendMenuWithNote(message);
      else await metaWhatsApp().sendText({ to, body: `${message} Reply "menu" for options.` }).catch(() => null);
    }
    return;
  }

  const check = await validateChatValue(ctx, ctx.step, raw);
  if (!check.ok) {
    const updated = await promptChatStep(to, { ...ctx, error: check.error });
    await saveChatState(to, CHAT_STATE, updated, vendorId);
    return;
  }

  const values = { ...ctx.values, [ctx.step]: check.value };
  const next: ChatContext = { ...ctx, values, page: 0, error: undefined };
  if (ctx.step === "craneId") {
    const option = (ctx.craneOptions ?? []).find((c) => c.id === raw);
    const crane = option
      ? await prisma.crane.findFirst({ where: { id: raw, vendorId, isActive: true }, select: { currentStatus: true, loadChartFileRef: true, loadChartFileName: true } })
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
