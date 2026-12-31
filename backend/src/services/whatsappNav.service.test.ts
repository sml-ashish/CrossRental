import { describe, expect, it } from "vitest";
import {
  ACTION_STATE,
  LIST_STATE,
  LIST_CONTEXT_TTL_MS,
  decideInboundAction,
  listBodyText,
  listRowId,
  makeActionContext,
  makeListContext,
  pageOf,
} from "./whatsappNav.service";

const FIVE_MINUTES = 5 * 60 * 1000;
const T0 = Date.parse("2026-12-29T10:00:00.000Z");
const CRANE_IDS = Array.from({ length: 7 }, (_, i) => `crane_${i + 1}`);
const RFQ_IDS = Array.from({ length: 12 }, (_, i) => `rfq_${i + 1}`);

describe("WhatsApp numbered list routing", () => {
  it("reproduces the reported sequence: 7 cranes shown, '1' five minutes later, no Open RFQs", () => {
    // Vendor opens "My cranes" (7 cranes) at T0.
    const context = makeListContext("crane", CRANE_IDS, 0, T0);
    const info = pageOf(CRANE_IDS, 0);
    expect(info.visible).toHaveLength(7);
    expect(info.navRow).toBeNull();
    expect(context.expiresAt).toBe(T0 + LIST_CONTEXT_TTL_MS);

    // Five minutes later the vendor replies "1".
    const decision = decideInboundAction({
      state: LIST_STATE.CRANES,
      context,
      interactiveId: "",
      text: "1",
      now: T0 + FIVE_MINUTES,
    });
    expect(decision).toEqual({ kind: "list_select", list: "crane", id: "crane_1" });
    // Never a main-menu shortcut while the crane list is active.
    expect(decision.kind).not.toBe("menu_action");
    // Explicit menu buttons still work regardless of state.
    expect(decideInboundAction({
      state: LIST_STATE.CRANES,
      context,
      interactiveId: "menu_my_rfqs",
      text: "My RFQs",
      now: T0 + FIVE_MINUTES,
    })).toEqual({ kind: "menu_action", action: "menu_my_rfqs" });
  });

  it("keeps unique row IDs authoritative regardless of state, and caps rows at 10 with paging", () => {
    const context = makeListContext("rfq", RFQ_IDS, 0, T0);
    const page0 = pageOf(RFQ_IDS, 0);
    expect(page0.visible).toHaveLength(9);
    expect(page0.navRow?.id).toBe("list_page:next");
    expect(page0.visible.map((id) => listRowId("rfq", id))).toEqual(RFQ_IDS.slice(0, 9).map((id) => `rfq:${id}`));
    expect(listBodyText("rfq", page0)).toContain("1-9 of 12");

    // Typed "more" and tapping the nav row both move to page 2.
    for (const reply of [{ text: "more", interactiveId: "" }, { text: "More options", interactiveId: "list_page:next" }]) {
      expect(decideInboundAction({ state: LIST_STATE.RFQS, context, ...reply, now: T0 + FIVE_MINUTES }))
        .toEqual({ kind: "list_page", list: "rfq", page: 1 });
    }

    // On page 2, typed "1" is the first row of THAT list (RFQ 10), not the main menu.
    const page1Context = makeListContext("rfq", RFQ_IDS, 1, T0 + FIVE_MINUTES);
    expect(pageOf(RFQ_IDS, 1).visible).toHaveLength(3);
    expect(decideInboundAction({ state: LIST_STATE.RFQS, context: page1Context, interactiveId: "", text: "1", now: T0 + 2 * FIVE_MINUTES }))
      .toEqual({ kind: "list_select", list: "rfq", id: "rfq_10" });

    // Tapping a list row works even if conversation state was reset or is in the chat wizard.
    for (const state of ["IDLE", "CHAT_FLOW", LIST_STATE.CRANES]) {
      expect(decideInboundAction({ state, context: null, interactiveId: "rfq:rfq_7", text: "RFQ-7", now: T0 + 60 * FIVE_MINUTES }))
        .toEqual({ kind: "list_select", list: "rfq", id: "rfq_7" });
      expect(decideInboundAction({ state, context: null, interactiveId: "crane:crane_3", text: "Tata 1109", now: T0 + 60 * FIVE_MINUTES }))
        .toEqual({ kind: "list_select", list: "crane", id: "crane_3" });
    }
  });

  it("does not guess when the list context has expired", () => {
    const context = makeListContext("crane", CRANE_IDS, 0, T0);
    const late = T0 + LIST_CONTEXT_TTL_MS + 60_000;
    expect(decideInboundAction({ state: LIST_STATE.CRANES, context, interactiveId: "", text: "1", now: late }))
      .toEqual({ kind: "expired" });
    expect(decideInboundAction({ state: LIST_STATE.CRANES, context: null, interactiveId: "", text: "1", now: T0 }))
      .toEqual({ kind: "expired" });
  });

  it("applies numbers to RFQ lists, crane actions and RFQ actions — never to the main menu", () => {
    const rfqContext = makeListContext("rfq", RFQ_IDS, 0, T0);
    expect(decideInboundAction({ state: LIST_STATE.RFQS, context: rfqContext, interactiveId: "", text: "1", now: T0 + FIVE_MINUTES }))
      .toEqual({ kind: "list_select", list: "rfq", id: "rfq_1" });

    const craneAction = makeActionContext("crane_action", "crane_1", T0);
    expect(decideInboundAction({ state: ACTION_STATE.CRANE, context: craneAction, interactiveId: "", text: "1", now: T0 + FIVE_MINUTES }))
      .toEqual({ kind: "numbered_action", action: "crane_status" });
    expect(decideInboundAction({ state: ACTION_STATE.CRANE, context: craneAction, interactiveId: "", text: "2", now: T0 + FIVE_MINUTES }))
      .toEqual({ kind: "numbered_action", action: "crane_location" });
    expect(decideInboundAction({ state: ACTION_STATE.CRANE, context: craneAction, interactiveId: "", text: "3", now: T0 + FIVE_MINUTES }).kind)
      .not.toBe("menu_action");

    const rfqAction = makeActionContext("rfq_action", "rfq_1", T0);
    expect(decideInboundAction({ state: ACTION_STATE.RFQ, context: rfqAction, interactiveId: "", text: "1", now: T0 + FIVE_MINUTES }))
      .toEqual({ kind: "numbered_action", action: "rfq_quote" });
    expect(decideInboundAction({ state: ACTION_STATE.RFQ, context: rfqAction, interactiveId: "", text: "3", now: T0 + FIVE_MINUTES }))
      .toEqual({ kind: "numbered_action", action: "rfq_revise" });
    expect(decideInboundAction({ state: ACTION_STATE.RFQ, context: rfqAction, interactiveId: "", text: "4", now: T0 + FIVE_MINUTES }))
      .toEqual({ kind: "numbered_action", action: "rfq_view" });
    expect(decideInboundAction({ state: ACTION_STATE.RFQ, context: { ...rfqAction, actions: ["view", "respond_counter"] }, interactiveId: "", text: "2", now: T0 + FIVE_MINUTES }))
      .toEqual({ kind: "numbered_action", action: "rfq_respond_counter" });
    expect(decideInboundAction({ state: ACTION_STATE.RFQ, context: rfqAction, interactiveId: "", text: "1", now: T0 + LIST_CONTEXT_TTL_MS + 1 }))
      .toEqual({ kind: "expired" });

    // Only when IDLE do 1/2/3 select the main menu.
    expect(decideInboundAction({ state: "IDLE", context: null, interactiveId: "", text: "1", now: T0 }))
      .toEqual({ kind: "menu_action", action: "1" });
  });
});

describe("DB-backed counter and server-sent button routing (never session-bound)", () => {
  const THREAD = "thread_abc123";
  const QUOTE = "quote_987xyz";
  const TWO_HOURS = 2 * 60 * 60 * 1000;

  it("routes counter_accept/revise/decline with threadId and quotationId regardless of state or elapsed time", () => {
    for (const state of ["IDLE", ACTION_STATE.RFQ, LIST_STATE.RFQS, "CHAT_FLOW", "QUOTE_SUBMITTED", "CRANE_SAVED", "QUOTE_SAVING"]) {
      for (const elapsed of [0, TWO_HOURS, 30 * TWO_HOURS]) {
        for (const action of ["accept", "revise", "decline"] as const) {
          expect(decideInboundAction({
            state,
            context: state === ACTION_STATE.RFQ ? makeActionContext("rfq_action", "rfq_other", T0) : null,
            interactiveId: `counter_${action}:${THREAD}:${QUOTE}`,
            text: action,
            now: T0 + elapsed,
          })).toEqual({ kind: "counter_action", action, threadId: THREAD, quotationId: QUOTE });
        }
      }
    }
  });

  it("supports legacy counter IDs without quotationId and non-hex IDs", () => {
    expect(decideInboundAction({ state: "IDLE", context: null, interactiveId: `counter_accept:${THREAD}`, text: "", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "counter_action", action: "accept", threadId: THREAD });
    expect(decideInboundAction({ state: "IDLE", context: null, interactiveId: `counter_pick:${THREAD}`, text: "", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "counter_pick", threadId: THREAD });
    expect(decideInboundAction({ state: "IDLE", context: null, interactiveId: `counter_pick:${THREAD}:${QUOTE}`, text: "", now: T0 }))
      .toEqual({ kind: "counter_pick", threadId: THREAD, quotationId: QUOTE });
  });

  it("routes Confirm, Back and notification payloads with exact IDs", () => {
    expect(decideInboundAction({ state: "CHAT_FLOW", context: null, interactiveId: `counter_confirm:accept:${THREAD}:${QUOTE}`, text: "Confirm", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "counter_action", action: "accept", step: "confirm", threadId: THREAD, quotationId: QUOTE });
    expect(decideInboundAction({ state: "IDLE", context: null, interactiveId: `counter_confirm:decline:${THREAD}:${QUOTE}`, text: "Confirm", now: T0 }))
      .toEqual({ kind: "counter_action", action: "decline", step: "confirm", threadId: THREAD, quotationId: QUOTE });
    expect(decideInboundAction({ state: "IDLE", context: null, interactiveId: `counter_back:${THREAD}:${QUOTE}`, text: "Back", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "counter_pick", threadId: THREAD, quotationId: QUOTE });
    expect(decideInboundAction({ state: "CHAT_FLOW", context: null, interactiveId: `counter:${THREAD}:${QUOTE}`, text: "View counter", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "counter_pick", threadId: THREAD, quotationId: QUOTE });
    expect(decideInboundAction({ state: "IDLE", context: null, interactiveId: `counter:${THREAD}`, text: "View counter", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "counter_pick", threadId: THREAD });
  });

  it("routes rfq_action:<rfqId>:<action> by its own RFQ id in every state and never as stale", () => {
    for (const state of ["IDLE", "CHAT_FLOW", "CHAT_SAVING", "QUOTE_SUBMITTED", LIST_STATE.RFQS, ACTION_STATE.RFQ]) {
      for (const elapsed of [0, TWO_HOURS]) {
        expect(decideInboundAction({
          state,
          context: state === LIST_STATE.RFQS ? makeListContext("rfq", RFQ_IDS, 0, T0) : state === ACTION_STATE.RFQ ? makeActionContext("rfq_action", "rfq_other", T0) : null,
          interactiveId: "rfq_action:rfq_42:view",
          text: "View my quote",
          now: T0 + elapsed,
        })).toEqual({ kind: "numbered_action", action: "rfq_view", id: "rfq_42" });
        expect(decideInboundAction({
          state,
          context: null,
          interactiveId: "rfq_action:rfq_42:respond_counter",
          text: "Respond to counter",
          now: T0 + elapsed,
        })).toEqual({ kind: "numbered_action", action: "rfq_respond_counter", id: "rfq_42" });
      }
    }
  });

  it("keeps COUNTER_ACTIONS and COUNTER_DECLINE_REASON alive past 30 minutes and routes typed 1/2/3 to prompts", () => {
    const counterCtx = { contextKind: "counter_actions", threadId: THREAD, quotationId: QUOTE, expiresAt: T0 + 30 * 60 * 1000 };
    expect(decideInboundAction({ state: "COUNTER_ACTIONS", context: counterCtx, interactiveId: "", text: "1", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "counter_action", action: "accept", threadId: THREAD, quotationId: QUOTE });
    expect(decideInboundAction({ state: "COUNTER_ACTIONS", context: counterCtx, interactiveId: "", text: "2", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "counter_action", action: "revise", threadId: THREAD, quotationId: QUOTE });
    expect(decideInboundAction({ state: "COUNTER_ACTIONS", context: counterCtx, interactiveId: "", text: "3", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "counter_action", action: "decline", threadId: THREAD, quotationId: QUOTE });

    const declineCtx = { contextKind: "counter_decline", threadId: THREAD, quotationId: QUOTE, expiresAt: T0 + 1000 };
    expect(decideInboundAction({ state: "COUNTER_DECLINE_REASON", context: declineCtx, interactiveId: "", text: "Rates too high", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "other" });
  });

  it("keeps counter-revise chat contexts alive past 30 minutes while ordinary chats still expire", () => {
    const counterChat = { contextKind: "chat", counterThreadId: THREAD, expiresAt: T0 + 1000 };
    expect(decideInboundAction({ state: "CHAT_FLOW", context: counterChat, interactiveId: "", text: "confirm", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "chat_reply" });
    const normalChat = { contextKind: "chat", expiresAt: T0 + 1000 };
    expect(decideInboundAction({ state: "CHAT_FLOW", context: normalChat, interactiveId: "", text: "hello", now: T0 + TWO_HOURS }))
      .toEqual({ kind: "expired" });
  });
});
