/**
 * Deterministic routing for WhatsApp menu buttons, interactive list rows and
 * typed numbers. Kept free of DB/env imports so the exact inbound sequence can
 * be unit-tested without Postgres or Meta.
 */
import crypto from "crypto";

export const MENU_ID = {
  RFQS: "menu_my_rfqs",
  CRANES: "menu_my_cranes",
  ADD_CRANE: "menu_add_crane",
  ADD_ANOTHER: "add_another_crane",
  MAIN_MENU: "main_menu",
  CANCEL: "chat_cancel",
  EDIT_MORE: "chat_edit_more",
} as const;

/** Meta allows 10 list rows; reserve one for paging. */
export const LIST_PAGE_SIZE = 9;
/** A numbered prompt only applies for this long after it was shown. */
export const LIST_CONTEXT_TTL_MS = 30 * 60 * 1000;
export const CONTEXT_TTL_MS = LIST_CONTEXT_TTL_MS;

export const LIST_STATE = {
  CRANES: "MY_CRANES_LIST",
  RFQS: "MY_RFQS_LIST",
} as const;
export const ACTION_STATE = {
  CRANE: "MY_CRANE_ACTION",
  RFQ: "MY_RFQ_ACTION",
} as const;
export const TASK_STATE = {
  CHAT: "CHAT_FLOW",
  CHAT_SAVING: "CHAT_SAVING",
  QUOTE_SAVING: "QUOTE_SAVING",
  CRANE_SAVED: "CRANE_SAVED",
  QUOTE_SUBMITTED: "QUOTE_SUBMITTED",
  CRANE_STATUS: "MY_CRANE_STATUS",
  CRANE_STATUS_DATE: "MY_CRANE_STATUS_DATE",
  CRANE_LOCATION: "MY_CRANE_LOCATION",
  COUNTER_DECLINE_REASON: "COUNTER_DECLINE_REASON",
  COUNTER_ACTIONS: "COUNTER_ACTIONS",
} as const;

export type ListKind = "crane" | "rfq";
export type ActionKind = "crane_action" | "rfq_action";
export type NumberedAction = "crane_status" | "crane_location" | "rfq_quote" | "rfq_quote_another" | "rfq_revise" | "rfq_view" | "rfq_respond_counter" | "rfq_accept_counter" | "rfq_decline_counter" | "rfq_counter_again";

export interface ListContext {
  kind: ListKind;
  listId: string;
  ids: string[];
  page: number;
  expiresAt: number;
}

export interface ActionContext {
  kind: ActionKind;
  id: string;
  menuId: string;
  expiresAt: number;
}

/** Common shape of every state context that expires 30 minutes after it was shown. */
export interface StateContext {
  contextKind: string;
  expiresAt: number;
  [key: string]: unknown;
}

export interface PageInfo<T> {
  page: number;
  start: number;
  end: number;
  total: number;
  visible: T[];
  hasNext: boolean;
  hasPrev: boolean;
  navRow: { id: string; title: string; description: string } | null;
}

function nonce(): string {
  return crypto.randomBytes(4).toString("hex");
}

export function listRowId(kind: ListKind, id: string): string {
  return `${kind}:${id}`;
}

/** Every action button carries the exact row it belongs to. */
export function actionButtonId(kind: ActionKind, id: string, action: string): string {
  return `${kind}:${id}:${action}`;
}

export type MenuShortcut = "rfqs" | "cranes" | "add_crane" | "add_another" | "main";
const MENU_SHORT_TO_ID: Record<MenuShortcut, string> = {
  rfqs: MENU_ID.RFQS,
  cranes: MENU_ID.CRANES,
  add_crane: MENU_ID.ADD_CRANE,
  add_another: MENU_ID.ADD_ANOTHER,
  main: MENU_ID.MAIN_MENU,
};

/** Unique per menu presentation, so an old menu tap does not act on a new menu. */
export function menuButtonId(menuId: string, shortcut: MenuShortcut): string {
  return `menu:${menuId}:${shortcut}`;
}

export function makeMenuContext(menuId = nonce(), now = Date.now()) {
  return makeStateContext("menu", { menuId }, now);
}

export function maxPage(total: number): number {
  return Math.max(0, Math.ceil(total / LIST_PAGE_SIZE) - 1);
}

export function pageOf<T>(items: T[], page: number, listId?: string): PageInfo<T> {
  const total = items.length;
  const p = Math.min(Math.max(0, Math.trunc(page) || 0), maxPage(total));
  const start = p * LIST_PAGE_SIZE;
  const visible = items.slice(start, start + LIST_PAGE_SIZE);
  const end = start + visible.length;
  const hasNext = end < total;
  const hasPrev = p > 0;
  const prefix = listId ? `list_page:${listId}:` : "list_page:";
  const navRow = hasNext
    ? { id: `${prefix}next`, title: "More options", description: `Showing ${start + 1}-${end} of ${total}` }
    : hasPrev
      ? { id: `${prefix}prev`, title: "Previous page", description: `Showing ${start + 1}-${end} of ${total}` }
      : null;
  return { page: p, start, end, total, visible, hasNext, hasPrev, navRow };
}

export function listBodyText(kind: ListKind, info: PageInfo<unknown>): string {
  if (info.total === 0) return kind === "crane" ? "No cranes found." : "You have no open RFQs right now.";
  const nav = [
    info.hasNext ? '"more" for next page' : "",
    info.hasPrev ? '"back" for previous page' : "",
  ].filter(Boolean).join(", ");
  const label = kind === "crane" ? "Your cranes" : "Open RFQs";
  const action = kind === "crane" ? "Select a crane to update" : "Select an RFQ to view details and options";
  return `${label} (${info.start + 1}-${info.end} of ${info.total}):\n${action}${nav ? `, reply ${nav}` : ""}, or reply "menu".`;
}

export function makeStateContext<T extends object>(
  contextKind: string,
  data: T,
  now = Date.now(),
): T & { contextKind: string; expiresAt: number } {
  return { ...data, contextKind, expiresAt: now + CONTEXT_TTL_MS };
}

export function makeListContext(kind: ListKind, ids: string[], page = 0, now = Date.now(), listId = nonce()): ListContext {
  return { kind, listId, ids, page: Math.min(Math.max(0, page), maxPage(ids.length)), expiresAt: now + CONTEXT_TTL_MS };
}

export function makeActionContext(kind: ActionKind, id: string, now = Date.now(), menuId = nonce()): ActionContext {
  return { kind, id, menuId, expiresAt: now + CONTEXT_TTL_MS };
}

export function isExpired(expiresAt: unknown, now: number): boolean {
  return typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || now > expiresAt;
}

export function activeStateContext<T extends StateContext>(
  context: unknown,
  now: number,
  expectedKind: string,
): T | null {
  const ctx = context as Partial<T> | null | undefined;
  if (!ctx || ctx.contextKind !== expectedKind || isExpired(ctx.expiresAt, now)) return null;
  return ctx as T;
}

export type InboundDecision =
  | { kind: "list_select"; list: ListKind; id: string }
  | { kind: "list_page"; list: ListKind; page: number }
  | { kind: "list_invalid"; list: ListKind; total: number; visibleCount: number }
  | { kind: "status_pick"; craneId: string; status: string }
  | { kind: "location_state_pick"; craneId: string; stateCode: string }
  | { kind: "location_city_pick"; craneId: string; stateCode: string; city: string }
  | { kind: "location_link"; craneId: string }
  | { kind: "location_page"; craneId: string; mode: "state" | "city"; stateCode?: string; page: number }
  | { kind: "view_quote_pick"; quotationId: string }
  | { kind: "revise_quote_pick"; quotationId: string }
  | { kind: "counter_action"; action: "accept" | "revise" | "decline"; threadId: string; quotationId?: string; step?: "start" | "confirm" }
  | { kind: "counter_pick"; threadId: string; quotationId?: string }
  | { kind: "expired" }
  | { kind: "stale_button"; reason: string }
  | { kind: "numbered_action"; action: NumberedAction; id?: string }
  | { kind: "menu_action"; action: string }
  | { kind: "chat_reply" }
  | { kind: "step_invalid"; state: string }
  | { kind: "other" };

export interface DecisionInput {
  state: string;
  context: unknown;
  interactiveId: string;
  text: string;
  now?: number;
}

function activeList(input: DecisionInput, now: number, expected: ListKind) {
  const ctx = input.context as Partial<ListContext> | null | undefined;
  if (!ctx || ctx.kind !== expected || !Array.isArray(ctx.ids) || isExpired(ctx.expiresAt, now)) return null;
  const info = pageOf(ctx.ids, Number(ctx.page) || 0);
  return { ctx: ctx as ListContext, info };
}

const STALE_PREFIXES = ["chat_", "quote:", "crane_action:", "chat:", "menu:", "menu_", "list_page:"];

export function staleButtonReason(interactiveId: string): string | null {
  if (!interactiveId) return null;
  if (!STALE_PREFIXES.some((p) => interactiveId.startsWith(p))) return null;
  if (interactiveId.startsWith("chat_cancel")) return null; // cancel always works
  return "That button is from an earlier step or task and is no longer active.";
}

/**
 * One place decides whether a reply is a menu button, a unique list row tap,
 * a typed number for the last list shown, or a stale/expired context.
 *
 * Rules:
 * - `crane:<id>` / `rfq:<id>` taps select that exact row regardless of state.
 * - Typed numbers NEVER fall through to the main menu while a list or numbered
 *   prompt is active; they always resolve against the last list shown.
 * - Missing or expired context returns `expired` (say so + show main menu).
 * - Plain "1"/"2"/"3" are main-menu shortcuts only when state is IDLE.
 */
export function decideInboundAction(input: DecisionInput): InboundDecision {
  const now = input.now ?? Date.now();
  const interactiveId = input.interactiveId.trim();
  const text = input.text.trim();

  // Unique row IDs are unambiguous: honour them regardless of conversation state.
  const row = /^(crane|rfq):(.+)$/.exec(interactiveId);
  if (row?.[2]) return { kind: "list_select", list: row[1] as ListKind, id: row[2] };

  // Notification button payloads and counter cards carry their exact thread and
  // counter-offer IDs. They are checked against the database by the handler,
  // never against chat session state or a clock TTL, so they work hours later,
  // after a server restart and in the middle of another task.
  // `message.type === "button"` arrives with button.payload as interactiveId;
  // in-window button replies carry it as button_reply.id.
  const counterPayload = /^counter:([^:\s]+)(?::([^:\s]+))?$/.exec(interactiveId);
  if (counterPayload?.[1]) {
    return {
      kind: "counter_pick",
      threadId: counterPayload[1],
      ...(counterPayload[2] ? { quotationId: counterPayload[2] } : {}),
    };
  }

  // Confirm / Back on a counter prompt. Confirm IDs carry action, threadId and
  // counter quotationId; Back re-opens the DB-checked counter card.
  const counterConfirm = /^counter_confirm:(accept|revise|decline):([^:\s]+):([^:\s]+)$/.exec(interactiveId);
  if (counterConfirm?.[1] && counterConfirm[2] && counterConfirm[3]) {
    return {
      kind: "counter_action",
      action: counterConfirm[1] as "accept" | "revise" | "decline",
      step: "confirm",
      threadId: counterConfirm[2],
      quotationId: counterConfirm[3],
    };
  }
  const counterBack = /^counter_back:([^:\s]+)(?::([^:\s]+))?$/.exec(interactiveId);
  if (counterBack?.[1]) {
    return {
      kind: "counter_pick",
      threadId: counterBack[1],
      ...(counterBack[2] ? { quotationId: counterBack[2] } : {}),
    };
  }

  // Counter response buttons/rows: `counter_accept:<threadId>[:<quotationId>]`,
  // `counter_revise:...`, `counter_decline:...`. Legacy IDs without a quotationId
  // still resolve the latest counter from the database.
  const counterAction = /^counter_(accept|revise|decline):([^:\s]+)(?::([^:\s]+))?$/.exec(interactiveId);
  if (counterAction?.[1] && counterAction[2]) {
    return {
      kind: "counter_action",
      action: counterAction[1] as "accept" | "revise" | "decline",
      threadId: counterAction[2],
      ...(counterAction[3] ? { quotationId: counterAction[3] } : {}),
    };
  }
  const counterPick = /^counter_pick:([^:\s]+)(?::([^:\s]+))?$/.exec(interactiveId);
  if (counterPick?.[1]) {
    return {
      kind: "counter_pick",
      threadId: counterPick[1],
      ...(counterPick[2] ? { quotationId: counterPick[2] } : {}),
    };
  }
  if (interactiveId.startsWith("counter_")) {
    return { kind: "counter_pick", threadId: "" };
  }

  // Server-sent RFQ action buttons (`rfq_action:<rfqId>:<action>`) carry their own
  // RFQ id; route them by that id regardless of chat/menu state or clock TTL.
  // The handler validates RFQ open status and vendor recipient in the database.
  const rfqActionButton = /^rfq_action:([^:\s]+):([a-z_]+)$/.exec(interactiveId);
  if (rfqActionButton?.[1] && rfqActionButton[2]) {
    const RFQ_BUTTON_ACTIONS = [
      "quote", "quote_another", "revise", "view",
      "respond_counter", "accept_counter", "decline_counter", "counter_again",
    ];
    if (RFQ_BUTTON_ACTIONS.includes(rfqActionButton[2])) {
      return { kind: "numbered_action", action: `rfq_${rfqActionButton[2]}` as NumberedAction, id: rfqActionButton[1] };
    }
  }

  // Status picker row: unambiguous, honour regardless of state.
  const statusPick = /^status_pick:([^:]+):([A-Z_]+)$/.exec(interactiveId);
  if (statusPick?.[1] && statusPick?.[2]) {
    return { kind: "status_pick", craneId: statusPick[1], status: statusPick[2] };
  }

  // Location picker rows: unambiguous, honour regardless of state.
  const locState = /^location_state:([^:]+):([A-Z]{2})$/.exec(interactiveId);
  if (locState?.[1] && locState?.[2]) {
    return { kind: "location_state_pick", craneId: locState[1], stateCode: locState[2] };
  }
  const locCity = /^location_city:([^:]+):([A-Z]{2}):(.+)$/.exec(interactiveId);
  if (locCity?.[1] && locCity?.[2] && locCity?.[3]) {
    return { kind: "location_city_pick", craneId: locCity[1], stateCode: locCity[2], city: decodeURIComponent(locCity[3]) };
  }
  const locLink = /^location_link:([^:]+)$/.exec(interactiveId);
  if (locLink?.[1]) {
    return { kind: "location_link", craneId: locLink[1] };
  }
  // Location list paging: location_page:{craneId}:state:{page} or
  // location_page:{craneId}:city:{stateCode}:{page}
  const locPageState = /^location_page:([^:]+):state:(\d+)$/.exec(interactiveId);
  if (locPageState?.[1] && locPageState?.[2]) {
    return { kind: "location_page", craneId: locPageState[1], mode: "state", page: Number(locPageState[2]) };
  }
  const locPageCity = /^location_page:([^:]+):city:([A-Z]{2}):(\d+)$/.exec(interactiveId);
  if (locPageCity?.[1] && locPageCity?.[2] && locPageCity?.[3]) {
    return { kind: "location_page", craneId: locPageCity[1], mode: "city", stateCode: locPageCity[2], page: Number(locPageCity[3]) };
  }

  // Quote picker rows: unambiguous, honour regardless of state.
  const viewQuote = /^view_quote:([^:\s]+)$/i.exec(interactiveId);
  if (viewQuote?.[1]) return { kind: "view_quote_pick", quotationId: viewQuote[1] };
  const reviseQuote = /^revise_quote:([^:\s]+)$/i.exec(interactiveId);
  if (reviseQuote?.[1]) return { kind: "revise_quote_pick", quotationId: reviseQuote[1] };

  // Unique menu buttons (`menu:<nonce>:<shortcut>`) and legacy bare menu IDs.
  const uniqueMenu = /^menu:([^:]+):(rfqs|cranes|add_crane|add_another|main)$/.exec(interactiveId);
  if (uniqueMenu) {
    const storedMenuId = (input.context as { menuId?: string } | null | undefined)?.menuId;
    if (storedMenuId && storedMenuId !== uniqueMenu[1]) {
      return { kind: "stale_button", reason: "That menu is from an earlier step and is no longer active." };
    }
    return { kind: "menu_action", action: MENU_SHORT_TO_ID[uniqueMenu[2] as MenuShortcut]! };
  }
  const menuIds: string[] = [MENU_ID.RFQS, MENU_ID.CRANES, MENU_ID.ADD_CRANE, MENU_ID.MAIN_MENU, MENU_ID.ADD_ANOTHER];
  if (menuIds.includes(interactiveId)) return { kind: "menu_action", action: interactiveId };

  // Cancel / menu buttons work at every step.
  if (interactiveId.startsWith(MENU_ID.CANCEL)) return { kind: "menu_action", action: MENU_ID.CANCEL };

  if (input.state === TASK_STATE.CHAT || input.state === TASK_STATE.CHAT_SAVING || input.state === TASK_STATE.QUOTE_SAVING) {
    const ctx = input.context as Partial<StateContext> | null | undefined;
    if (!ctx || ctx.contextKind !== "chat" || (!(ctx as { counterThreadId?: unknown }).counterThreadId && isExpired(ctx.expiresAt, now))) return { kind: "expired" };
    return { kind: "chat_reply" };
  }

  if (input.state === TASK_STATE.CRANE_SAVED || input.state === TASK_STATE.QUOTE_SUBMITTED) {
    const ctx = input.context as Partial<StateContext> | null | undefined;
    const stale = staleButtonReason(interactiveId);
    if (stale) return { kind: "stale_button", reason: stale };
    return { kind: "other" };
  }

  const listKind = input.state === LIST_STATE.CRANES ? "crane" : input.state === LIST_STATE.RFQS ? "rfq" : null;
  if (listKind) {
    const active = activeList(input, now, listKind);
    if (!active) return { kind: "expired" };
    const { ctx, info } = active;
    const visibleCount = info.visible.length;

    const pageButton = /^list_page:(?:([^:]+):)?(next|prev)$/.exec(interactiveId);
    const validPageButton = pageButton && (!pageButton[1] || pageButton[1] === ctx.listId) ? pageButton[2] : null;
    if (validPageButton === "next" || /^more$/i.test(text)) {
      return info.hasNext
        ? { kind: "list_page", list: listKind, page: info.page + 1 }
        : { kind: "list_invalid", list: listKind, total: info.total, visibleCount };
    }
    if (validPageButton === "prev" || /^(back|previous)$/i.test(text)) {
      return info.hasPrev
        ? { kind: "list_page", list: listKind, page: info.page - 1 }
        : { kind: "list_invalid", list: listKind, total: info.total, visibleCount };
    }
    if (pageButton && !validPageButton) {
      return { kind: "stale_button", reason: "That page button is from an earlier list. Please use the current list." };
    }
    const stale = staleButtonReason(interactiveId);
    if (stale) return { kind: "stale_button", reason: stale };
    const n = Number(text);
    if (/^\d+$/.test(text) && Number.isInteger(n) && n >= 1 && n <= visibleCount) {
      return { kind: "list_select", list: listKind, id: info.visible[n - 1]! };
    }
    return { kind: "list_invalid", list: listKind, total: info.total, visibleCount };
  }

  if (input.state === ACTION_STATE.CRANE) {
    const ctx = input.context as Partial<ActionContext> | null | undefined;
    if (!ctx || ctx.kind !== "crane_action" || !ctx.id || isExpired(ctx.expiresAt, now)) return { kind: "expired" };
    const action = matchAction("crane_action", ctx.id, interactiveId, text, ["status", "location"]);
    if (action) return { kind: "numbered_action", action: `crane_${action}` as NumberedAction };
    if (interactiveId.startsWith("crane_action:")) {
      return { kind: "stale_button", reason: "That button is for a different crane. Please start again from the main menu." };
    }
    const stale = staleButtonReason(interactiveId);
    if (stale) return { kind: "stale_button", reason: stale };
    return { kind: "step_invalid", state: ACTION_STATE.CRANE };
  }

  if (input.state === ACTION_STATE.RFQ) {
    const ctx = input.context as Partial<ActionContext> | null | undefined;
    if (!ctx || ctx.kind !== "rfq_action" || !ctx.id || isExpired(ctx.expiresAt, now)) return { kind: "expired" };
    const ctxActions = (ctx as unknown as { actions?: unknown }).actions;
    const allowed = Array.isArray(ctxActions) && ctxActions.length > 0 && ctxActions.every((a) => typeof a === "string")
      ? (ctxActions as string[])
      : ["quote", "quote_another", "revise", "view", "respond_counter", "accept_counter", "decline_counter", "counter_again"];
    const action = matchAction("rfq_action", ctx.id, interactiveId, text, allowed);
    if (action) return { kind: "numbered_action", action: `rfq_${action}` as NumberedAction };
    if (interactiveId.startsWith("rfq_action:")) {
      return { kind: "stale_button", reason: "That button is for a different RFQ. Please start again from the main menu." };
    }
    const stale = staleButtonReason(interactiveId);
    if (stale) return { kind: "stale_button", reason: stale };
    return { kind: "step_invalid", state: ACTION_STATE.RFQ };
  }

  if (
    input.state === TASK_STATE.CRANE_STATUS
    || input.state === TASK_STATE.CRANE_STATUS_DATE
    || input.state === TASK_STATE.CRANE_LOCATION
  ) {
    const ctx = input.context as Partial<StateContext> | null | undefined;
    if (!ctx || ctx.contextKind !== "crane_edit" || !ctx.craneId || isExpired(ctx.expiresAt, now)) return { kind: "expired" };
    const stale = staleButtonReason(interactiveId);
    if (stale) return { kind: "stale_button", reason: stale };
    return { kind: "other" };
  }

  // Counter response prompt (sent by handleCounterPick): typed 1/2/3 answers
  // the numbered fallback text, list row taps are matched above by their
  // `counter_*:<threadId>` IDs, and any other reply re-shows the choices.
  if (input.state === TASK_STATE.COUNTER_ACTIONS) {
    const ctx = input.context as Partial<StateContext> | null | undefined;
    const threadId = typeof ctx?.threadId === "string" ? ctx.threadId : undefined;
    const quotationId = typeof ctx?.quotationId === "string" ? ctx.quotationId : undefined;
    if (!ctx || ctx.contextKind !== "counter_actions" || !threadId) return { kind: "expired" };
    const extra = quotationId ? { quotationId } : {};
    if (text === "1") return { kind: "counter_action", action: "accept", threadId, ...extra };
    if (text === "2") return { kind: "counter_action", action: "revise", threadId, ...extra };
    if (text === "3") return { kind: "counter_action", action: "decline", threadId, ...extra };
    const stale = staleButtonReason(interactiveId);
    if (stale) return { kind: "stale_button", reason: stale };
    return { kind: "counter_pick", threadId, ...extra };
  }

  if (input.state === TASK_STATE.COUNTER_DECLINE_REASON) {
    const ctx = input.context as Partial<StateContext> | null | undefined;
    if (!ctx || ctx.contextKind !== "counter_decline") return { kind: "expired" };
    const stale = staleButtonReason(interactiveId);
    if (stale) return { kind: "stale_button", reason: stale };
    return { kind: "other" };
  }

  const stale = staleButtonReason(interactiveId);
  if (stale) return { kind: "stale_button", reason: stale };

  // Numeric main-menu shortcuts are only valid with no active list/numbered prompt.
  if (input.state === "IDLE" && ["1", "2", "3"].includes(text)) return { kind: "menu_action", action: text };
  return { kind: "other" };
}

/**
 * Matches context-carrying action buttons (`<kind>:<id>:<action>`), legacy bare
 * buttons (`crane_status`, `rfq_quote`, …) and typed 1-based numbers, but never
 * lets a button for another row act on the current one.
 */
function matchAction(
  kind: ActionKind,
  id: string,
  interactiveId: string,
  text: string,
  actions: string[],
): string | null {
  const prefixed = new RegExp(`^${kind}:([^:]+):([a-z_]+)$`).exec(interactiveId);
  if (prefixed) return prefixed[1] === id && actions.includes(prefixed[2]!) ? prefixed[2]! : null;
  const legacy: Record<string, string> = {
    crane_status: "status",
    crane_location: "location",
    rfq_quote: "quote",
    rfq_revise: "revise",
    rfq_view: "view",
  };
  if (legacy[interactiveId] && actions.includes(legacy[interactiveId]!)) return legacy[interactiveId]!;
  const index = /^\d+$/.test(text) ? Number(text) - 1 : -1;
  return index >= 0 && index < actions.length ? actions[index]! : null;
}
