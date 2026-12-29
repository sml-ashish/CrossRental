/**
 * Deterministic routing for WhatsApp menu buttons, interactive list rows and
 * typed numbers. Kept free of DB/env imports so the exact inbound sequence can
 * be unit-tested without Postgres or Meta.
 */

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

export const LIST_STATE = {
  CRANES: "MY_CRANES_LIST",
  RFQS: "MY_RFQS_LIST",
} as const;
export const ACTION_STATE = {
  CRANE: "MY_CRANE_ACTION",
  RFQ: "MY_RFQ_ACTION",
} as const;

export type ListKind = "crane" | "rfq";
export type ActionKind = "crane_action" | "rfq_action";

export interface ListContext {
  kind: ListKind;
  ids: string[];
  page: number;
  expiresAt: number;
}

export interface ActionContext {
  kind: ActionKind;
  id: string;
  expiresAt: number;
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

export function listRowId(kind: ListKind, id: string): string {
  return `${kind}:${id}`;
}

export function maxPage(total: number): number {
  return Math.max(0, Math.ceil(total / LIST_PAGE_SIZE) - 1);
}

export function pageOf<T>(items: T[], page: number): PageInfo<T> {
  const total = items.length;
  const p = Math.min(Math.max(0, Math.trunc(page) || 0), maxPage(total));
  const start = p * LIST_PAGE_SIZE;
  const visible = items.slice(start, start + LIST_PAGE_SIZE);
  const end = start + visible.length;
  const hasNext = end < total;
  const hasPrev = p > 0;
  const navRow = hasNext
    ? { id: "list_page:next", title: "More options", description: `Showing ${start + 1}-${end} of ${total}` }
    : hasPrev
      ? { id: "list_page:prev", title: "Previous page", description: `Showing ${start + 1}-${end} of ${total}` }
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

export function makeListContext(kind: ListKind, ids: string[], page = 0, now = Date.now()): ListContext {
  return { kind, ids, page: Math.min(Math.max(0, page), maxPage(ids.length)), expiresAt: now + LIST_CONTEXT_TTL_MS };
}

export function makeActionContext(kind: ActionKind, id: string, now = Date.now()): ActionContext {
  return { kind, id, expiresAt: now + LIST_CONTEXT_TTL_MS };
}

export function isExpired(expiresAt: unknown, now: number): boolean {
  return typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || now > expiresAt;
}

export type InboundDecision =
  | { kind: "list_select"; list: ListKind; id: string }
  | { kind: "list_page"; list: ListKind; page: number }
  | { kind: "list_invalid"; list: ListKind; total: number; visibleCount: number }
  | { kind: "expired" }
  | { kind: "numbered_action"; action: "crane_status" | "crane_location" | "rfq_quote" | "rfq_revise" | "rfq_view" }
  | { kind: "menu_action"; action: string }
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

  // Explicit menu buttons also work regardless of state; typed numbers never do.
  const menuIds: string[] = [MENU_ID.RFQS, MENU_ID.CRANES, MENU_ID.ADD_CRANE, MENU_ID.MAIN_MENU, MENU_ID.ADD_ANOTHER];
  if (menuIds.includes(interactiveId)) return { kind: "menu_action", action: interactiveId };

  const listKind = input.state === LIST_STATE.CRANES ? "crane" : input.state === LIST_STATE.RFQS ? "rfq" : null;
  if (listKind) {
    const active = activeList(input, now, listKind);
    if (!active) return { kind: "expired" };
    const { ctx, info } = active;
    const visibleCount = info.visible.length;

    if (interactiveId === "list_page:next" || /^more$/i.test(text)) {
      return info.hasNext
        ? { kind: "list_page", list: listKind, page: info.page + 1 }
        : { kind: "list_invalid", list: listKind, total: info.total, visibleCount };
    }
    if (interactiveId === "list_page:prev" || /^(back|previous)$/i.test(text)) {
      return info.hasPrev
        ? { kind: "list_page", list: listKind, page: info.page - 1 }
        : { kind: "list_invalid", list: listKind, total: info.total, visibleCount };
    }
    const n = Number(text);
    if (/^\d+$/.test(text) && Number.isInteger(n) && n >= 1 && n <= visibleCount) {
      return { kind: "list_select", list: listKind, id: info.visible[n - 1]! };
    }
    return { kind: "list_invalid", list: listKind, total: info.total, visibleCount };
  }

  if (input.state === ACTION_STATE.CRANE || input.state === ACTION_STATE.RFQ) {
    const expected: ActionKind = input.state === ACTION_STATE.CRANE ? "crane_action" : "rfq_action";
    const ctx = input.context as Partial<ActionContext> | null | undefined;
    if (!ctx || ctx.kind !== expected || !ctx.id || isExpired(ctx.expiresAt, now)) return { kind: "expired" };
    const choice = interactiveId || text;
    if (expected === "crane_action") {
      if (choice === "crane_status" || choice === "1") return { kind: "numbered_action", action: "crane_status" };
      if (choice === "crane_location" || choice === "2") return { kind: "numbered_action", action: "crane_location" };
    } else {
      if (choice === "rfq_quote" || choice === "1") return { kind: "numbered_action", action: "rfq_quote" };
      if (choice === "rfq_revise" || choice === "2") return { kind: "numbered_action", action: "rfq_revise" };
      if (choice === "rfq_view" || choice === "3") return { kind: "numbered_action", action: "rfq_view" };
    }
    return { kind: "other" };
  }

  // Numeric main-menu shortcuts are only valid with no active list/numbered prompt.
  if (input.state === "IDLE" && ["1", "2", "3"].includes(text)) return { kind: "menu_action", action: text };
  return { kind: "other" };
}
