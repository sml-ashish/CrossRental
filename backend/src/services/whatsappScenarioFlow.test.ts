import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "../lib/database";
import { metaWhatsApp } from "../lib/metaWhatsApp";
import { env } from "../config/env";
import { handleInboundMessage } from "./whatsappBot.service";

/**
 * Flow-mode scenario harness. Run with stub Meta credentials and flow IDs:
 *   WHATSAPP_INPUT_MODE=auto WHATSAPP_FLOW_MESSAGE_MODE=draft ... npx vitest run src/services/whatsappScenarioFlow.test.ts
 *   WHATSAPP_INPUT_MODE=flow WHATSAPP_FLOW_MESSAGE_MODE=published ... npx vitest run src/services/whatsappScenarioFlow.test.ts
 * Every inbound goes through the real `handleInboundMessage`; no real number is messaged.
 */

const PHONE = "+91 99988 77661";
const FROM = "919998877661";
type Outgoing = { type: string; payload: any };
let outgoing: Outgoing[] = [];
let sequence = 0;
let vendorId = "";

async function inbound(input: { text?: string; interactiveId?: string; interactiveTitle?: string } = {}, expectedSends = 1): Promise<Outgoing[]> {
  const start = outgoing.length;
  await handleInboundMessage({
    from: FROM,
    providerMessageId: `wamid.flow.${++sequence}`,
    kind: input.interactiveId ? "interactive_button" : "text",
    text: input.text ?? "",
    interactiveId: input.interactiveId ?? "",
    interactiveTitle: input.interactiveTitle ?? "",
    media: [],
  } as any);
  const sent = outgoing.slice(start);
  expect(sent.length, `Expected ${expectedSends} outgoing message(s), got ${sent.length}: ${sent.map((o) => o.payload.bodyText ?? o.payload.body).join(" | ")}`).toBe(expectedSends);
  return sent;
}

describe("WhatsApp Flow-mode scenarios through the real webhook handler", () => {
  beforeAll(async () => {
    const client = metaWhatsApp();
    vi.spyOn(client, "sendText").mockImplementation(async (input: any) => {
      outgoing.push({ type: "text", payload: input });
      return `wamid.out.${++sequence}`;
    });
    vi.spyOn(client, "sendButtons").mockImplementation(async (input: any) => {
      outgoing.push({ type: "buttons", payload: input });
      return `wamid.out.${++sequence}`;
    });
    vi.spyOn(client, "sendList").mockImplementation(async (input: any) => {
      outgoing.push({ type: "list", payload: input });
      return `wamid.out.${++sequence}`;
    });
    vi.spyOn(client, "sendFlow").mockImplementation(async (input: any) => {
      outgoing.push({ type: "flow", payload: input });
      return `wamid.out.${++sequence}`;
    });

    await prisma.whatsAppWebhookEvent.deleteMany({ where: { phone: FROM } });
    await prisma.whatsAppConversation.deleteMany({ where: { phone: FROM } });
    await prisma.whatsAppFlowToken.deleteMany({ where: { phone: FROM } });
    const stale = await prisma.vendorContact.findFirst({ where: { mobile: PHONE }, select: { vendorId: true } });
    if (stale) {
      await prisma.crane.deleteMany({ where: { vendorId: stale.vendorId } });
      await prisma.vendor.deleteMany({ where: { id: stale.vendorId } });
    }
    const unique = Date.now().toString().slice(-8);
    const vendor = await prisma.vendor.create({
      data: { name: "Flow Scenario Vendor", onboardingStatus: "APPROVED", email: `flow-${unique}@example.test`, gstRegistered: false },
    });
    vendorId = vendor.id;
    await prisma.vendorContact.create({
      data: { vendorId, name: "Raju", mobile: PHONE, isPrimary: true, email: `flow-raju-${unique}@example.test` },
    });
    await prisma.user.create({
      data: { vendorId, email: `flow-user-${unique}@example.test`, fullName: "Raju Flow", role: "vendor_user", isActive: true, passwordHash: "x" },
    });
  });

  afterAll(() => vi.restoreAllMocks());

  it("greeting in draft mode starts exactly one Flow message (or plain-text refusal when flow-only)", async () => {
    await prisma.whatsAppConversation.updateMany({ where: { phone: FROM }, data: { state: "IDLE", context: null as any } });
    const client = metaWhatsApp();
    const [hi] = await inbound({ text: "hi" });
    if (env.whatsapp.inputMode === "flow") {
      if (env.whatsapp.flowMessageMode === "draft") {
        expect(hi.type).toBe("flow");
        expect(hi.payload.mode).toBe("draft");
        expect(hi.payload.flowId).toBe(env.whatsapp.addCraneFlowId);
        const convo = await prisma.whatsAppConversation.findUnique({ where: { phone: FROM } });
        expect(convo?.state).toBe("ADD_CRANE_FLOW");
      } else {
        // Published mode: greeting shows the main menu; a Flow refusal in
        // flow-only mode stops with a plain-text notice and no chat questions.
        expect(hi.type).toBe("buttons");
        expect(outgoing.filter((o) => o.type === "flow").length).toBe(0);
        const spy = vi.spyOn(client, "sendFlow");
        spy.mockImplementationOnce(async () => { throw new Error("Meta 139000: Flow not published"); });
        const addBtn = hi.payload.buttons.find((b: any) => b.title === "Add crane");
        const [refused] = await inbound({ interactiveId: addBtn.id, interactiveTitle: "Add crane" });
        expect(refused.type).toBe("text");
        expect(refused.payload.body).toMatch(/could not open|portal/i);
        expect(refused.payload.buttons).toBeUndefined();
        expect(refused.payload.sections).toBeUndefined();
        const convo = await prisma.whatsAppConversation.findUnique({ where: { phone: FROM } });
        expect(convo?.state).toBe("IDLE");
      }
    } else {
      expect(env.whatsapp.inputMode).toBe("auto");
      expect(hi.type).toBe("flow");
      expect(hi.payload.mode).toBe("draft");
      expect(hi.payload.flowId).toBe(env.whatsapp.addCraneFlowId);
      const convo = await prisma.whatsAppConversation.findUnique({ where: { phone: FROM } });
      expect(convo?.state).toBe("ADD_CRANE_FLOW");
    }
  });

  it("139000 Flow refusal in auto mode falls back to chat once and stays in chat", async () => {
    if (env.whatsapp.inputMode !== "auto") return;
    await prisma.whatsAppConversation.updateMany({ where: { phone: FROM }, data: { state: "IDLE", context: null as any } });
    const spy = vi.spyOn(metaWhatsApp(), "sendFlow");
    spy.mockImplementationOnce(async () => { throw new Error("Meta 139000: Flow not published"); });
    const fallbackMessages = await inbound({ text: "hi" });
    const [fallback] = fallbackMessages;
    expect(fallback.type).toBe("list"); // crane-type step of chat wizard
    expect(fallbackMessages.filter((o) => o.type === "flow").length).toBe(0);
    const convo = await prisma.whatsAppConversation.findUnique({ where: { phone: FROM } });
    expect(convo?.state).toBe("CHAT_FLOW");
    const makeMessages = await inbound({ text: "1" });
    const [makePrompt] = makeMessages;
    expect(makePrompt.type).toBe("text");
    expect(makePrompt.payload.body).toMatch(/make/i);
    expect(makeMessages.filter((o) => o.type === "flow").length).toBe(0);
  });
});
