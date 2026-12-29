import { describe, expect, it } from "vitest";
import {
  chatChoicePageCount,
  isChatChoiceStep,
  quoteCraneChoices,
  validateChatValue,
  type ChatContext,
} from "./whatsappChat.service";
import { LIST_PAGE_SIZE } from "./whatsappNav.service";

const ELIGIBLE = Array.from({ length: 23 }, (_, i) => ({
  id: `crane_${i + 1}`,
  title: `${i === 0 ? "★ " : ""}VA-${100000 + i}`,
  description: "XCMG XGC400 · 400T · Available",
}));

const QUOTE_CTX: ChatContext = {
  kind: "quote",
  step: "craneId",
  values: {},
  rfqId: "rfq_1",
  rfqNumber: "RFQ-2026-0001",
  craneOptions: ELIGIBLE,
  suggestedOption: ELIGIBLE[0],
  cranePicker: "main",
};

describe("chat mode button and list steps", () => {
  it("accepts the suggested crane button ID (was rejected as Unknown field: craneId)", async () => {
    const { choices } = quoteCraneChoices(QUOTE_CTX);
    expect(choices).toHaveLength(3);
    expect(choices[0]).toMatchObject({ id: "crane_1", title: "Suggested: VA-100000" });
    expect(choices[1]).toMatchObject({ id: "choose_another", title: "Choose another crane" });
    expect(choices[2]).toMatchObject({ id: "not_available", title: "Not available" });

    // The exact button-reply ID sent by Meta for "Suggested: VA-100000".
    const buttonId = `chat_choice:${choices[0].id}`;
    const raw = buttonId.slice("chat_choice:".length);
    expect(await validateChatValue(QUOTE_CTX, "craneId", raw)).toEqual({ ok: true, value: "crane_1" });
  });

  it("validates every button/list step against the portal schemas", async () => {
    const buttonSteps: Array<{ ctx: ChatContext; raw: string; expected: string }> = [
      { ctx: { kind: "add_crane", step: "typeOfCraneCode", values: {} }, raw: "CC", expected: "CC" },
      { ctx: { kind: "add_crane", step: "currentStatus", values: {} }, raw: "AVAILABLE", expected: "AVAILABLE" },
      { ctx: { kind: "add_crane", step: "stateCode", values: {} }, raw: "MH", expected: "MH" },
      { ctx: QUOTE_CTX, raw: "crane_1", expected: "crane_1" },
      { ctx: { ...QUOTE_CTX, step: "rateBasis" }, raw: "PER_MONTH", expected: "PER_MONTH" },
      { ctx: { ...QUOTE_CTX, step: "taxBasis" }, raw: "EXCLUSIVE_OF_GST", expected: "EXCLUSIVE_OF_GST" },
      { ctx: { ...QUOTE_CTX, step: "availabilityConfirmed" }, raw: "true", expected: "true" },
    ];
    for (const { ctx, raw, expected } of buttonSteps) {
      expect(isChatChoiceStep(ctx)).toBe(true);
      expect(await validateChatValue(ctx, ctx.step, raw)).toEqual({ ok: true, value: expected });
    }
    expect(await validateChatValue(QUOTE_CTX, "craneId", "")).toMatchObject({ ok: false });
    expect(isChatChoiceStep({ ...QUOTE_CTX, step: "summary" })).toBe(false);
    expect(isChatChoiceStep({ ...QUOTE_CTX, step: "rentalRate" })).toBe(false);
  });

  it("shows the full eligible crane list with paging beyond 10 rows", async () => {
    const all = quoteCraneChoices({ ...QUOTE_CTX, cranePicker: "all" });
    expect(all.choices).toHaveLength(23);
    expect(all.choices.every((c) => c.id.startsWith("crane_"))).toBe(true);
    expect(all.allowBack).toBe(true);
    expect(chatChoicePageCount(all.choices.length)).toBe(2); // 9 + 9 + 5 rows
    expect(all.choices.slice(0, LIST_PAGE_SIZE)).toHaveLength(9);
    expect(all.choices.slice(LIST_PAGE_SIZE, 2 * LIST_PAGE_SIZE)).toHaveLength(9);
    expect(all.choices.slice(2 * LIST_PAGE_SIZE)).toHaveLength(5);
    expect(await validateChatValue({ ...QUOTE_CTX, cranePicker: "all" }, "craneId", all.choices[22].id))
      .toEqual({ ok: true, value: "crane_23" });
  });
});
