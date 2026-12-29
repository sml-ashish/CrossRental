import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../lib/database";
import { metaWhatsApp } from "../lib/metaWhatsApp";
import { handleInboundMessage } from "./whatsappBot.service";
import * as whatsappService from "./whatsapp.service";
import { parseChatActionId, MENU_ID } from "./whatsappChat.service";
import { decideInboundAction } from "./whatsappNav.service";

/**
 * Full-conversation scenario harness: every inbound message goes through the
 * real `handleInboundMessage` webhook handler against the test Postgres, with
 * Meta sends stubbed and counted. No real phone number is ever messaged.
 */

const PHONE = "+91 99988 77665";
const UNKNOWN_PHONE = "+91 99988 77664";
const UNAPPROVED_PHONE = "+91 99988 77663";
const EMPTY_PHONE = "+91 99988 77662";
const FROM = "919998877665";
const FROM_UNKNOWN = "919998877664";
const FROM_UNAPPROVED = "919998877663";
const FROM_EMPTY = "919998877662";

type Outgoing = { type: string; payload: any };
let outgoing: Outgoing[] = [];
let sequence = 0;
const results: Array<{ scenario: string; input: string; expected: string; actual: string; status: "PASS" | "FAIL" }> = [];

function record(scenario: string, input: string, expected: string, actual: string, pass: boolean) {
  results.push({ scenario, input, expected, actual, status: pass ? "PASS" : "FAIL" });
  expect(pass, `${scenario}: expected ${expected}; got ${actual}`).toBe(true);
}

function bodyOf(out: Outgoing | undefined): string {
  return String(out?.payload?.bodyText ?? out?.payload?.body ?? "");
}
function buttonsOf(out: Outgoing | undefined): Array<{ id: string; title: string }> {
  return out?.payload?.buttons ?? [];
}
function rowsOf(out: Outgoing | undefined): Array<{ id: string; title: string; description?: string }> {
  return out?.payload?.sections?.[0]?.rows ?? [];
}
function allIds(out: Outgoing | undefined): string[] {
  return [...buttonsOf(out).map((b) => b.id), ...rowsOf(out).map((r) => r.id)];
}
function last(): Outgoing | undefined {
  return outgoing[outgoing.length - 1];
}

type Inbound = {
  from?: string;
  text?: string;
  interactiveId?: string;
  interactiveTitle?: string;
  kind?: string;
  media?: any[];
  notAvailable?: boolean;
};

async function inbound(input: Inbound = {}, opts: { expectedSends?: number } = {}): Promise<Outgoing[]> {
  const start = outgoing.length;
  const id = `wamid.scenario.${++sequence}`;
  const from = input.from ?? FROM;
  const kind = input.kind ?? (input.interactiveId ? "interactive_button" : "text");
  await handleInboundMessage({
    from,
    providerMessageId: id,
    kind,
    text: input.text ?? "",
    interactiveId: input.interactiveId ?? "",
    interactiveTitle: input.interactiveTitle ?? "",
    media: input.media ?? [],
    notAvailable: input.notAvailable,
  } as any);
  const sent = outgoing.slice(start);
  expect(sent.length, `Expected ${opts.expectedSends ?? 1} outgoing message(s) for ${JSON.stringify(input)}, got ${sent.length}: ${sent.map(bodyOf).join(" | ")}`)
    .toBe(opts.expectedSends ?? 1);
  return sent;
}

async function tap(id: string, title = ""): Promise<Outgoing> {
  const sent = await inbound({ interactiveId: id, interactiveTitle: title });
  return sent[0]!;
}
async function say(text: string): Promise<Outgoing> {
  const sent = await inbound({ text });
  return sent[0]!;
}
async function resetConversation(from = FROM) {
  await prisma.whatsAppConversation.updateMany({
    where: { phone: from },
    data: { state: "IDLE", context: undefined as any },
  });
  await prisma.whatsAppConversation.update({
    where: { phone: from },
    data: { state: "IDLE" },
  }).catch(() => null);
  await prisma.whatsAppConversation.updateMany({ where: { phone: from }, data: { context: null as any } });
}

let vendorId = "";
let emptyVendorId = "";
let unapprovedVendorId = "";
let adminUserId = "";
let craneIds: string[] = [];
let rfqIds: string[] = [];
let closedRfqId = "";
let cancelledRfqId = "";
let expiredRfqId = "";
let chartCraneId = "";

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
  vi.spyOn(client, "sendDocument").mockImplementation(async (input: any) => {
    outgoing.push({ type: "document", payload: input });
    return `wamid.out.${++sequence}`;
  });
  // Graph CDN is never contacted in the harness. Return a stub stored file for
  // valid media IDs; "media-unavailable" exercises the download-failure path.
  vi.spyOn(whatsappService, "downloadWhatsAppMedia").mockImplementation(async (mediaId, fileName) => {
    if (mediaId === "media-unavailable") return null;
    return {
      fileRef: `stub-media://${mediaId}`,
      fileName: fileName || "chart.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1024,
    };
  });

  const admin = await prisma.user.findFirst({ where: { role: "admin_user" }, select: { id: true } });
  adminUserId = admin!.id;

  // Remove leftovers from an earlier interrupted run so identity stays unique.
  const staleContacts = await prisma.vendorContact.findMany({
    where: { mobile: { contains: "99988 7766" } },
    select: { vendorId: true },
  });
  const staleVendorIds = [...new Set(staleContacts.map((c) => c.vendorId))];
  await prisma.whatsAppWebhookEvent.deleteMany({ where: { phone: { in: [FROM, FROM_UNKNOWN, FROM_UNAPPROVED, FROM_EMPTY] } } });
  await prisma.whatsAppConversation.deleteMany({ where: { phone: { in: [FROM, FROM_UNKNOWN, FROM_UNAPPROVED, FROM_EMPTY] } } });
  await prisma.whatsAppFlowToken.deleteMany({ where: { phone: { in: [FROM, FROM_UNKNOWN, FROM_UNAPPROVED, FROM_EMPTY] } } });
  await prisma.rfq.deleteMany({ where: { rfqNumber: { startsWith: "SCN-" } } });
  await prisma.crane.deleteMany({ where: { vendorId: { in: staleVendorIds } } });
  await prisma.vendor.deleteMany({ where: { id: { in: staleVendorIds } } });

  const unique = Date.now().toString().slice(-8);
  const vendor = await prisma.vendor.create({
    data: {
      name: "Scenario Vendor",
      onboardingStatus: "APPROVED",
      email: `scenario-${unique}@example.test`,
      gstRegistered: false,
    },
  });
  vendorId = vendor.id;
  await prisma.vendorContact.create({
    data: { vendorId, name: "Raju", mobile: PHONE, isPrimary: true, email: `raju-${unique}@example.test` },
  });
  await prisma.user.create({
    data: {
      vendorId,
      email: `user-${unique}@example.test`,
      fullName: "Raju Scenario",
      role: "vendor_user",
      isActive: true,
      passwordHash: "x",
    },
  });

  const unapproved = await prisma.vendor.create({
    data: { name: "Pending Vendor", onboardingStatus: "SUBMITTED", email: `pending-${unique}@example.test` },
  });
  unapprovedVendorId = unapproved.id;
  await prisma.vendorContact.create({
    data: { vendorId: unapprovedVendorId, name: "Pending", mobile: UNAPPROVED_PHONE, isPrimary: true },
  });

  const empty = await prisma.vendor.create({
    data: { name: "Empty Vendor", onboardingStatus: "APPROVED", email: `empty-${unique}@example.test` },
  });
  emptyVendorId = empty.id;
  await prisma.vendorContact.create({
    data: { vendorId: emptyVendorId, name: "Empty", mobile: EMPTY_PHONE, isPrimary: true },
  });
  await prisma.user.create({
    data: { vendorId: emptyVendorId, email: `empty-user-${unique}@example.test`, fullName: "Empty User", role: "vendor_user", isActive: true, passwordHash: "x" },
  });

  // 12 cranes: exercises 7-crane list, 1-crane list, >10 paging and statuses.
  craneIds = [];
  const statuses = ["AVAILABLE", "RESERVED", "ON_RENT", "UNDER_MAINTENANCE", "NOT_AVAILABLE", "AVAILABLE", "AVAILABLE", "AVAILABLE", "AVAILABLE", "AVAILABLE", "AVAILABLE", "AVAILABLE"] as const;
  for (let i = 1; i <= 12; i++) {
    const status = statuses[i - 1]!;
    const crane = await prisma.crane.create({
      data: {
        vendorId,
        craneCode: `SCN-${unique}-${String(i).padStart(2, "0")}`,
        typeOfCraneCode: "CC",
        capacityT: 100 + i,
        currentStatus: status,
        currentLocation: i % 2 ? "Pune" : "Mumbai",
        stateCode: "MH",
        make: "Tata",
        model: `M${i}`,
        yom: 2019,
        mainBoomM: 60,
        serialRegistrationNo: `SCNSER${unique}${i}`,
        loadChartFileRef: i === 1 ? `scn/chart-${i}.pdf` : null,
        loadChartFileName: i === 1 ? "chart.pdf" : null,
        availableFrom: ["RESERVED", "ON_RENT", "UNDER_MAINTENANCE"].includes(status) ? new Date("2027-01-15T00:00:00.000Z") : null,
      },
    });
    craneIds.push(crane.id);
    if (i === 1) chartCraneId = crane.id;
  }

  rfqIds = [];
  for (let i = 1; i <= 12; i++) {
    const rfq = await prisma.rfq.create({
      data: {
        rfqNumber: `SCN-RFQ-${unique}-${String(i).padStart(3, "0")}`,
        enquiryNo: `ENQ-${unique}-${i}`,
        lineNo: "10",
        craneType: "CC",
        capacityT: 100,
        siteLocation: "Pune",
        siteStateCode: "MH",
        requiredStartDate: new Date("2027-02-10T00:00:00.000Z"),
        durationValue: 30,
        durationUnit: "DAYS",
        status: "OPEN",
        createdById: adminUserId,
        recipients: { create: { vendorId, emails: ["scenario@example.test"], whatsappPhones: [PHONE] } },
      },
    });
    rfqIds.push(rfq.id);
  }
  for (const [status, target] of [["AWARDED", "closedRfqId"], ["CANCELLED", "cancelledRfqId"], ["EXPIRED", "expiredRfqId"]] as const) {
    const rfq = await prisma.rfq.create({
      data: {
        rfqNumber: `SCN-${status}-${unique}`,
        enquiryNo: `ENQ-${status}-${unique}`,
        lineNo: "10",
        craneType: "CC",
        capacityT: 100,
        siteLocation: "Pune",
        siteStateCode: "MH",
        requiredStartDate: new Date("2027-02-10T00:00:00.000Z"),
        durationValue: 30,
        durationUnit: "DAYS",
        status,
        createdById: adminUserId,
        recipients: { create: { vendorId, emails: ["scenario@example.test"], whatsappPhones: [PHONE] } },
      },
    });
    if (target === "closedRfqId") closedRfqId = rfq.id;
    if (target === "cancelledRfqId") cancelledRfqId = rfq.id;
    if (target === "expiredRfqId") expiredRfqId = rfq.id;
  }
});

afterAll(async () => {
  await prisma.whatsAppWebhookEvent.deleteMany({ where: { phone: { in: [FROM, FROM_UNKNOWN, FROM_UNAPPROVED, FROM_EMPTY] } } });
  await prisma.whatsAppConversation.deleteMany({ where: { phone: { in: [FROM, FROM_UNKNOWN, FROM_UNAPPROVED, FROM_EMPTY] } } });
  await prisma.whatsAppFlowToken.deleteMany({ where: { phone: { in: [FROM, FROM_UNKNOWN, FROM_UNAPPROVED, FROM_EMPTY] } } });
  await prisma.rfq.deleteMany({ where: { rfqNumber: { startsWith: "SCN-" } } });
  await prisma.crane.deleteMany({ where: { vendorId: { in: [vendorId, emptyVendorId] } } });
  await prisma.auditLog.deleteMany({ where: { entityId: { startsWith: "SCN-" } } });
  await prisma.vendor.deleteMany({ where: { id: { in: [vendorId, emptyVendorId, unapprovedVendorId] } } });
});

beforeEach(() => {
  outgoing = [];
});

describe("WhatsApp conversation scenarios through the real webhook handler", () => {
  it("greeting: approved, unknown, unapproved, random text mid-task", async () => {
    await resetConversation();
    const hi = await say("hi");
    record("greeting / approved", 'text "hi"', "main menu with 3 unique buttons", `${hi.type} ${bodyOf(hi).slice(0, 180)} ${buttonsOf(hi).map((b) => `${b.id}:${b.title}`).join(",")}`, hi.type === "buttons" && buttonsOf(hi).length === 3 && buttonsOf(hi).every((b) => b.id.startsWith("menu:")));

    const unknown = await inbound({ from: FROM_UNKNOWN, text: "hi" });
    record("greeting / unknown number", 'text "hi" from unregistered', "not registered message", bodyOf(unknown[0]), bodyOf(unknown[0]).includes("not registered"));

    const pending = await inbound({ from: FROM_UNAPPROVED, text: "hi" });
    record("greeting / unapproved vendor", 'text "hi" from UNDER_REVIEW', "under review message", bodyOf(pending[0]), bodyOf(pending[0]).includes("under review"));

    // Start My cranes then send random text — only one response, no menu hijack.
    const cranes = await tap(buttonsOf(hi).find((b) => b.title === "My cranes")!.id, "My cranes");
    const random = await say("rooftop crane in Pune");
    record("greeting / random text mid-task", 'text "rooftop crane in Pune" during My cranes list', "one invalid-number/list prompt, no main menu", bodyOf(random), random.type !== "buttons" || !buttonsOf(random).some((b) => b.id.includes("rfqs")));
    expect(bodyOf(cranes)).toContain("Your cranes");
  });

  it("menu: button tap, typed number, cancel and menu at every step", async () => {
    await resetConversation();
    const menu = await say("menu");
    const rfqs = await tap(buttonsOf(menu).find((b) => b.title === "My RFQs")!.id, "My RFQs");
    record("menu / button tap", "tap My RFQs", "RFQ list", bodyOf(rfqs), bodyOf(rfqs).includes("Open RFQs"));

    await resetConversation();
    await say("menu");
    const byNumber = await say("2");
    record("menu / typed number", 'text "2" after menu', "My cranes list", bodyOf(byNumber), bodyOf(byNumber).includes("Your cranes"));

    const cancelled = await say("cancel");
    record("cancel / during list", 'text "cancel"', "Cancelled + main menu (one message)", bodyOf(cancelled), bodyOf(cancelled).includes("Cancelled") && buttonsOf(cancelled).length === 3);

    // Cancel during add-crane wizard.
    const add = await tap(buttonsOf(cancelled).find((b) => b.title === "Add crane")!.id, "Add crane");
    const cancelStep = await say("cancel");
    record("cancel / during add crane", 'text "cancel" at crane type step', "Cancelled + main menu", bodyOf(cancelStep), bodyOf(cancelStep).includes("Cancelled"));
    expect(add.type).toBe("list");
  });

  it("bug 1 exact sequence: 7 cranes shown, '1' five minutes later selects crane 1 (not Open RFQs)", async () => {
    await resetConversation();
    await prisma.crane.updateMany({ where: { vendorId, craneCode: { startsWith: "SCN-" } }, data: { isActive: true } });
    // Deactivate cranes 8-12 for the 7-crane sequence (keep 1-7 active).
    const keep = craneIds.slice(0, 7);
    await prisma.crane.updateMany({ where: { vendorId, id: { notIn: keep } }, data: { isActive: false } });
    const menu = await say("menu");
    const list = await tap(buttonsOf(menu).find((b) => b.title === "My cranes")!.id, "My cranes");
    const rows = rowsOf(list);
    expect(rows).toHaveLength(7);
    const firstCraneId = rows[0]!.id.slice("crane:".length);
    try {
      // Simulate 5 minutes passing without touching the DB timestamp.
      const later = Date.now() + 5 * 60 * 1000;
      const decision = decideInboundAction({
        state: "MY_CRANES_LIST",
        context: (await prisma.whatsAppConversation.findUnique({ where: { phone: FROM } }))?.context,
        interactiveId: "",
        text: "1",
        now: later,
      });
      expect(decision).toEqual({ kind: "list_select", list: "crane", id: firstCraneId });
      // Now run the real handler with the same 5-minute clock advanced in context.
      const convo = await prisma.whatsAppConversation.findUnique({ where: { phone: FROM } });
      await prisma.whatsAppConversation.update({
        where: { phone: FROM },
        data: { context: { ...(convo!.context as any), expiresAt: later + 25 * 60 * 1000 } as any },
      });
      const action = await say("1");
      const expectedCrane = await prisma.crane.findUnique({ where: { id: firstCraneId }, select: { craneCode: true } });
      record("bug 1 / exact 7-crane sequence", 'My cranes (7) → wait 5 min → "1"', "crane action menu for first crane, never Open RFQs", bodyOf(action), bodyOf(action).includes(expectedCrane!.craneCode!) && !bodyOf(action).includes("Open RFQs"));
      expect(action.type).toBe("buttons");
      expect(buttonsOf(action).map((b) => b.id)).toContain(`crane_action:${firstCraneId}:status`);
    } finally {
      // Restore all 12 cranes.
      await prisma.crane.updateMany({ where: { vendorId }, data: { isActive: true } });
    }
  });

  it("My cranes: >10 paging, tap/number select, each status, load chart, back", async () => {
    await resetConversation();
    await say("menu");
    const p0 = await say("2");
    const rows0 = rowsOf(p0);
    expect(rows0).toHaveLength(10);
    expect(rows0[9]!.id).toMatch(/^list_page:[^:]+:next$/);
    record("My cranes / >10 paging", "menu → 2 (12 cranes)", "9 crane rows + More options", `${rows0.length} rows`, rows0.length === 10 && rows0.slice(0, 9).every((r) => r.id.startsWith("crane:")));

    const p1 = await tap(rows0[9]!.id, "More options");
    expect(rowsOf(p1)).toHaveLength(4); // 3 cranes + Previous page
    const back = await tap(rowsOf(p1).find((r) => r.id.includes(":prev"))!.id, "Previous page");
    record("My cranes / back paging", "tap Previous page", "back on page 1", bodyOf(back), bodyOf(back).includes("1-9 of 12"));

    const byTap = await tap(rows0[0]!.id, rows0[0]!.title);
    record("My cranes / tap select", "tap first crane row", "action buttons with crane ID", buttonsOf(byTap).map((b) => b.id).join(","), buttonsOf(byTap).some((b) => b.id.startsWith("crane_action:")));

    // Typed number applies to the last list shown, not to the previous action menu.
    await say("menu");
    await say("2");
    const byNumber = await say("3");
    const selected = (await prisma.whatsAppConversation.findUnique({ where: { phone: FROM } }))?.context as any;
    record("My cranes / number select", 'text "3" on crane list', "action menu for row 3", bodyOf(byNumber), buttonsOf(byNumber).some((b) => b.id === `crane_action:${selected.id}:status`));

    // Each status row shows friendly label (not raw enum), full state name, and chart info.
    await say("menu");
    await say("2");
    const descriptions = rowsOf(last()!).map((r) => r.description ?? "");
    const page2Rows = rowsOf(await tap(rowsOf(last()!).find((r) => r.id.includes(":next"))!.id, "More options"));
    descriptions.push(...page2Rows.map((r) => r.description ?? ""));
    record("My cranes / each status + full state", "My cranes list (both pages)", "friendly status labels and Maharashtra", descriptions.join(" | "), descriptions.some((d) => d.includes("Booked")) && descriptions.some((d) => d.includes("On hire")) && descriptions.some((d) => d.includes("Under maintenance")) && descriptions.some((d) => d.includes("Maharashtra")) && !descriptions.some((d) => d.includes("MH")));
    const chartRow = [...rowsOf(p0), ...rowsOf(p1), ...page2Rows].find((r) => r.id === `crane:${chartCraneId}`);
    record("My cranes / load chart", "list has crane with/without chart", "chart-bearing crane rendered", chartRow?.title ?? "", Boolean(chartRow));
  });

  it("My cranes empty and status update / location / expiry", async () => {
    await resetConversation(FROM_EMPTY);
    const empty = await inbound({ from: FROM_EMPTY, text: "menu" });
    const cranesButton = buttonsOf(empty[0]!).find((b) => b.title === "My cranes")!;
    const emptyList = await inbound({ from: FROM_EMPTY, interactiveId: cranesButton.id, interactiveTitle: "My cranes" });
    record("My cranes / empty", "tap My cranes (no cranes)", "No cranes found", bodyOf(emptyList[0]), bodyOf(emptyList[0]).includes("No cranes found"));

    await resetConversation();
    await say("menu");
    await say("2");
    const first = rowsOf(last()!)[0]!;
    await tap(first.id);
    const statusPrompt = await tap(`crane_action:${first.id.slice("crane:".length)}:status`);
    record("crane status / prompt", "tap Update status", "friendly status choices, no enum codes", bodyOf(statusPrompt), bodyOf(statusPrompt).includes("status") && bodyOf(statusPrompt).includes("Not available") && !/AVAILABLE|UNDER_MAINTENANCE|ON_RENT/.test(bodyOf(statusPrompt)));
    const updated = await say("Available");
    record("crane status / update", 'text "Available"', "status updated", bodyOf(updated), bodyOf(updated).includes("Available") || bodyOf(updated).includes("updated"));

    // Expired context: 31 minutes later a typed number says expired and shows menu.
    await say("menu");
    await say("2");
    const convo = await prisma.whatsAppConversation.findUnique({ where: { phone: FROM } });
    await prisma.whatsAppConversation.update({
      where: { phone: FROM },
      data: { context: { ...(convo!.context as any), expiresAt: Date.now() - 60_000 } as any },
    });
    const expired = await say("1");
    record("state / session expiry", 'text "1" after 31 min', "expired notice + main menu", bodyOf(expired), /expired/i.test(bodyOf(expired)) && buttonsOf(expired).length === 3);
  });

  it("Add crane: portal parity, Tata Liebherr / Xdxd, invalid values, edit, confirm, post-save buttons, duplicate protection", async () => {
    await resetConversation();
    const menu = await say("menu");
    const startMessages = await inbound({ interactiveId: buttonsOf(menu).find((b) => b.title === "Add crane")!.id, interactiveTitle: "Add crane" });
    const start = startMessages[0]!;
    expect(start.type).toBe("list"); // crane type choices
    record("Add crane / one response per action", "tap Add crane", "single crane-type list (no extra greeting)", `${startMessages.length} message(s)`, startMessages.length === 1);

    // Pick first crane type via typed number 1 (applies to last question).
    await say("1");
    const makePrompt = await say("Tata Liebherr");
    record("Add crane / make with spaces", 'text "Tata Liebherr"', "model prompt", bodyOf(makePrompt), bodyOf(makePrompt).includes("model"));
    await say("LTM 1050");
    const invalidCapacity = await say("-5");
    record("Add crane / invalid capacity", 'text "-5"', "portal capacity error + repeat same question", bodyOf(invalidCapacity), bodyOf(invalidCapacity).includes("Capacity must be greater than 0") && bodyOf(invalidCapacity).includes("capacity"));
    await say("80");
    await say("60");
    const invalidYear = await say("1940");
    record("Add crane / invalid YOM", 'text "1940"', "portal YOM error", bodyOf(invalidYear), /1950|too early/i.test(bodyOf(invalidYear)));
    await say("2020");
    const invalidSerial = await say("NA");
    record("Add crane / invalid serial", 'text "NA"', "portal serial placeholder error", bodyOf(invalidSerial), /NA|at least 4/i.test(bodyOf(invalidSerial)));
    await say("Xdxd");
    // Status step → choose Available (first)
    const statusList = last()!;
    const availChoice = rowsOf(statusList).length > 0
      ? rowsOf(statusList).find((r) => r.title.toLowerCase().includes("available"))!.title
      : buttonsOf(statusList).find((b) => b.title.toLowerCase().includes("available"))!.title;
    let stateList = await say(availChoice);
    // State step → Maharashtra (36 states, so page through the list).
    let mhChoice = (rowsOf(stateList).length ? rowsOf(stateList) : buttonsOf(stateList)).find((r) => /maharashtra/i.test(r.title));
    for (let guard = 0; !mhChoice && guard < 6; guard++) {
      stateList = await tap(rowsOf(stateList).find((r) => r.title === "More options")!.id, "More options");
      mhChoice = rowsOf(stateList).find((r) => /maharashtra/i.test(r.title));
    }
    const cityPrompt = await say(mhChoice!.title);
    record("Add crane / state → city order", "select Maharashtra", "city prompt", bodyOf(cityPrompt), bodyOf(cityPrompt).includes("city"));
    const pinPrompt = await say("Pune");
    record("Add crane / city → pincode order", 'text "Pune"', "pincode prompt", bodyOf(pinPrompt), bodyOf(pinPrompt).includes("pincode"));
    const chartPrompt = await say("411001");
    record("Add crane / pincode → load chart", 'text "411001"', "load chart prompt", bodyOf(chartPrompt), bodyOf(chartPrompt).includes("load chart"));
    const wrongFile = await inbound({ kind: "document", text: "notes.txt", media: [{ id: "media-wrong", mimeType: "text/plain", fileName: "notes.txt" }] });
    record("Add crane / wrong file type", "document text/plain", "rejects file, repeats chart question", bodyOf(wrongFile[0]), /PDF|JPG|PNG/i.test(bodyOf(wrongFile[0])));

    // Prove the summary reads crane_types.name, not the bare code: temporarily
    // give CC a full descriptive name in the scratch DB, then restore it.
    const ccType = await prisma.craneType.findUnique({ where: { code: "CC" } });
    await prisma.craneType.update({ where: { code: "CC" }, data: { name: "Crawler Crane" } });
    let body = "";
    let summary: Outgoing[] = [];
    try {
      summary = await inbound({ kind: "document", text: "chart.pdf", media: [{ id: "media-ok", mimeType: "application/pdf", fileName: "chart.pdf" }] });
      body = bodyOf(summary[0]);
      record("Add crane / summary full names", "upload chart.pdf", "Maharashtra + portal type label + Tata Liebherr + Xdxd", body, body.includes("Maharashtra") && body.includes("Type: Crawler Crane") && body.includes("Tata Liebherr") && body.includes("Xdxd") && !body.includes("State: MH") && !body.includes("Type: CC"));
    } finally {
      await prisma.craneType.update({ where: { code: "CC" }, data: { name: ccType?.name ?? "CC" } });
    }
    const confirmBtn = buttonsOf(summary[0]).find((b) => b.title === "Confirm")!;
    const editBtn = buttonsOf(summary[0]).find((b) => b.title === "Edit")!;

    // Edit make from summary.
    await tap(editBtn.id, "Edit");
    const fieldRows = rowsOf(last()!);
    const makeField = fieldRows.find((r) => r.title === "Make")!;
    await tap(makeField.id, "Make");
    const editedSummary = await say("Tata Liebherr");
    record("Add crane / edit field", "Edit → Make → Tata Liebherr", "summary with new make", bodyOf(editedSummary), bodyOf(editedSummary).includes("Tata Liebherr"));

    const beforeCount = await prisma.crane.count({ where: { vendorId } });
    const saved = await tap(buttonsOf(editedSummary).find((b) => b.title === "Confirm")!.id, "Confirm");
    const afterCount = await prisma.crane.count({ where: { vendorId } });
    record("Add crane / confirm", "tap Confirm", "one crane saved + Add another / My cranes / Main menu", `${afterCount - beforeCount} crane, buttons: ${buttonsOf(saved).map((b) => b.title).join(",")}`, afterCount - beforeCount === 1 && buttonsOf(saved).map((b) => b.title).join(",") === "Add another,My cranes,Main menu");

    // Old Edit button from the finished task gets a clear answer; no second save.
    const stale = await tap(editBtn.id, "Edit");
    const savedCode = /Crane saved: (\S+)/.exec(bodyOf(saved))?.[1] ?? "";
    record("bug 3 / stale Edit button", "tap Edit from finished add-crane summary", `${savedCode} is already saved. To change it, open My cranes.`, bodyOf(stale), bodyOf(stale).includes(`${savedCode} is already saved`));

    // Double Confirm (same task) never creates a second crane.
    const confirmId = parseChatActionId(buttonsOf(editedSummary).find((b) => b.title === "Confirm")!.id);
    await inbound({ interactiveId: `chat_save:${confirmId?.taskId}:summary:0`, interactiveTitle: "Confirm" });
    const afterDuplicateTap = await prisma.crane.count({ where: { vendorId } });
    record("state / double confirm tap", "tap Confirm twice", "still exactly one new crane", `${afterDuplicateTap - beforeCount}`, afterDuplicateTap - beforeCount === 1);

    // Duplicate webhook delivery for the original Confirm is ignored atomically.
    const dupeText = `wamid.scenario.${++sequence}`;
    await handleInboundMessage({ from: FROM, providerMessageId: dupeText, kind: "interactive_button", text: "", interactiveId: buttonsOf(editedSummary).find((b) => b.title === "Confirm")!.id, interactiveTitle: "Confirm", media: [] } as any);
    const fromDupe = outgoing.length;
    await handleInboundMessage({ from: FROM, providerMessageId: dupeText, kind: "interactive_button", text: "", interactiveId: buttonsOf(editedSummary).find((b) => b.title === "Confirm")!.id, interactiveTitle: "Confirm", media: [] } as any);
    const afterDupe = await prisma.crane.count({ where: { vendorId } });
    record("state / duplicate webhook", "same providerMessageId delivered twice", "0 extra messages, 0 extra cranes", `${outgoing.length - fromDupe} messages, ${afterDupe - beforeCount} cranes`, outgoing.length - fromDupe === 0 && afterDupe - beforeCount === 1);
  });

  it("My RFQs: >10 paging, details, closed/expired/cancelled after listing", async () => {
    await resetConversation();
    await say("menu");
    const list0 = await say("1");
    expect(rowsOf(list0)).toHaveLength(10);
    record("My RFQs / >10", 'menu → "1"', "9 RFQ rows + More options", `${rowsOf(list0).length} rows`, rowsOf(list0).length === 10 && rowsOf(list0)[9]!.id.includes(":next"));
    const page2 = await tap(rowsOf(list0)[9]!.id, "More options");
    record("My RFQs / paging", "tap More options", "remaining 3 RFQs + Previous page", `${rowsOf(page2).length} rows`, rowsOf(page2).length === 4);

    await say("menu");
    await say("1");
    const firstRfqRow = rowsOf(last()!)[0]!;
    const rfqId = firstRfqRow.id.slice("rfq:".length);
    const details = await tap(firstRfqRow.id, firstRfqRow.title);
    record("My RFQs / details", "tap first RFQ", "details + 3 unique action buttons", bodyOf(details), bodyOf(details).includes("RFQ:") && buttonsOf(details).every((b) => b.id.includes(":")));

    // Close that RFQ after listing and tap its action button.
    await prisma.rfq.update({ where: { id: rfqId }, data: { status: "AWARDED" } });
    const closedTap = await tap(`rfq_action:${rfqId}:quote`, "Submit quotation");
    record("My RFQs / closed after listing", "tap Submit quotation after RFQ closed", "clear no longer available answer", bodyOf(closedTap), /no longer open|not available/i.test(bodyOf(closedTap)));
    await prisma.rfq.update({ where: { id: rfqId }, data: { status: "OPEN" } });

    // Closed / cancelled / expired RFQ ids cannot be selected directly.
    for (const [label, id] of [["closed", closedRfqId], ["cancelled", cancelledRfqId], ["expired", expiredRfqId]] as const) {
      const out = await tap(`rfq:${id}`);
      record(`My RFQs / ${label} RFQ`, `tap rfq:${label}`, "no longer available", bodyOf(out), /no longer available|expired/i.test(bodyOf(out)));
    }
  });

  it("Quote: suggested crane, another eligible, not available, no load chart, full wizard, confirm, already submitted, closes mid-quote", async () => {
    await resetConversation();
    await say("menu");
    await say("1");
    const rfqRow = rowsOf(last()!)[0]!;
    await tap(rfqRow.id, rfqRow.title);
    const quoteAction = buttonsOf(last()!).find((b) => b.title === "Submit quotation")!;
    const picker = await tap(quoteAction.id, "Submit quotation");
    const parsed = allIds(picker).map((id) => parseChatActionId(id)).find(Boolean);
    record("Quote / suggested crane picker", "tap Submit quotation", "suggested crane + Choose another + Not available", buttonsOf(picker).map((b) => `${b.title}:${b.id}`).join(" | "), buttonsOf(picker).some((b) => b.title.includes("Suggested:")) && buttonsOf(picker).some((b) => b.title === "Choose another crane") && buttonsOf(picker).some((b) => b.title === "Not available") && allIds(picker).every((id) => id.startsWith(`quote:${rfqRow.id.slice("rfq:".length)}:`)));
    expect(parsed?.taskId).toBeTruthy();

    // Pick "Choose another crane" then select an eligible crane with no load chart.
    const chooseAnother = allIds(picker).find((id) => id.includes(":choose_another:"))!;
    const allList = await tap(chooseAnother, "Choose another crane");
    const noChartCrane = rowsOf(allList).find((r) => (r.description ?? "").includes("Chart missing"))!;
    const ratePrompt = await tap(noChartCrane.id, noChartCrane.title);
    record("Quote / another eligible crane", "Choose another → crane without chart", "rental rate prompt", bodyOf(ratePrompt), bodyOf(ratePrompt).includes("rental rate"));

    await say("450000");
    // rate basis buttons
    const basisPrompt = last()!;
    const perMonth = (rowsOf(basisPrompt).length ? rowsOf(basisPrompt) : buttonsOf(basisPrompt)).find((r) => /per month/i.test(r.title))!;
    await tap(perMonth.id, perMonth.title);
    await say("1000"); // mobilisation
    await say("1000"); // demobilisation
    const taxPrompt = last()!;
    const gstExtra = (rowsOf(taxPrompt).length ? rowsOf(taxPrompt) : buttonsOf(taxPrompt)).find((r) => /GST extra/i.test(r.title))!;
    await tap(gstExtra.id, gstExtra.title);
    const availPrompt = last()!;
    const yesAvail = (rowsOf(availPrompt).length ? rowsOf(availPrompt) : buttonsOf(availPrompt)).find((r) => /Yes, available/i.test(r.title))!;
    await tap(yesAvail.id, yesAvail.title);
    await say("skip"); // deviationText (optional)
    await say("skip"); // message (optional)
    const chartPrompt = last()!;
    record("Quote / no load chart", "selected crane without chart", "chart required prompt", bodyOf(chartPrompt), /load chart/i.test(bodyOf(chartPrompt)));
    const skipChart = await say("skip");
    record("Quote / required chart rejects skip", 'text "skip"', "chart still required, repeats question", bodyOf(skipChart), /PDF|JPG|PNG|required/i.test(bodyOf(skipChart)));
    const summary = await inbound({ kind: "document", text: "chart.pdf", media: [{ id: "media-q", mimeType: "application/pdf", fileName: "chart.pdf" }] });
    record("Quote / summary", "upload chart.pdf", "quote summary with Confirm/Edit/Cancel", bodyOf(summary[0]), bodyOf(summary[0]).includes("Quote summary") && buttonsOf(summary[0]).map((b) => b.title).join(",") === "Confirm,Edit,Cancel");

    // Edit rental rate from summary then confirm.
    await tap(buttonsOf(summary[0]).find((b) => b.title === "Edit")!.id, "Edit");
    const rateEdit = rowsOf(last()!).find((r) => r.title === "Rental rate")!;
    await tap(rateEdit.id, "Rental rate");
    const edited = await say("500000");
    record("Quote / edit", "Edit → Rental rate → 500000", "summary with new rate", bodyOf(edited), bodyOf(edited).includes("500000"));

    const rfqId = rfqRow.id.slice("rfq:".length);
    const confirm = await tap(buttonsOf(edited).find((b) => b.title === "Confirm")!.id, "Confirm");
    record("Quote / confirm", "tap Confirm", "submitted + My RFQs / Main menu", bodyOf(confirm), bodyOf(confirm).includes("Quote submitted") && buttonsOf(confirm).map((b) => b.title).join(",") === "My RFQs,Main menu");

    // Second confirm tap gets clear already-submitted/saved answer, no duplicate offer.
    const oldConfirm = buttonsOf(edited).find((b) => b.title === "Confirm")!;
    const dup = await tap(oldConfirm.id, "Confirm");
    const quoteCount = await prisma.quotation.count({ where: { rfqId, vendorId } });
    record("Quote / already submitted", "tap Confirm again", "clear answer + 1 quotation only", `${bodyOf(dup)} (${quoteCount} quotation)`, quoteCount === 1 && (/already|submitted|earlier|finished/i.test(bodyOf(dup))));

    // Not available path on another RFQ records structured response.
    await say("menu");
    await say("1");
    const rfq2 = rowsOf(last()!)[1]!;
    await tap(rfq2.id, rfq2.title);
    await tap(buttonsOf(last()!).find((b) => b.title === "Submit quotation")!.id, "Submit quotation");
    const naId = allIds(last()!).find((id) => id.includes(":not_available:"))!;
    await tap(naId, "Not available");
    const reasonPrompt = await say("Crane committed to another site");
    record("Quote / not available + reason", "Not available → reason", "recorded structured response", bodyOf(reasonPrompt), bodyOf(reasonPrompt).includes("recorded"));
    const response = await prisma.rfqVendorResponse.findFirst({ where: { rfqId: rfq2.id.slice("rfq:".length), vendorId, status: "NOT_AVAILABLE" } });
    expect(response?.reason).toContain("Crane committed");

    // RFQ closes mid-quote: start a quote, then close RFQ, then send next answer.
    await say("menu");
    await say("1");
    const rfq3 = rowsOf(last()!)[2]!;
    await tap(rfq3.id, rfq3.title);
    await tap(buttonsOf(last()!).find((b) => b.title === "Submit quotation")!.id, "Submit quotation");
    const firstChoice = allIds(last()!).find((id) => parseChatActionId(id)?.action === "choice" && !id.includes("choose_another") && !id.includes("not_available"))!;
    await tap(firstChoice);
    await prisma.rfq.update({ where: { id: rfq3.id.slice("rfq:".length) }, data: { status: "AWARDED" } });
    const midClose = await say("450000");
    record("Quote / RFQ closes mid-quote", "RFQ closed while wizard open → next answer", "clear no longer open + menu", bodyOf(midClose), /no longer open|expired/i.test(bodyOf(midClose)));
    await prisma.rfq.update({ where: { id: rfq3.id.slice("rfq:".length) }, data: { status: "OPEN" } });
  });

  it("state: reply after 5 min, two tasks started sequentially, old buttons, server restart mid-task", async () => {
    await resetConversation();
    await say("menu");
    await say("2");
    const convo = await prisma.whatsAppConversation.findUnique({ where: { phone: FROM } });
    await prisma.whatsAppConversation.update({
      where: { phone: FROM },
      data: { context: { ...(convo!.context as any), expiresAt: Date.now() + 25 * 60 * 1000 } as any },
    });
    const afterFive = await say("1");
    record("state / reply after 5 min", "My cranes → wait 5 min → 1", "crane action menu (context still valid)", bodyOf(afterFive), buttonsOf(afterFive).some((b) => b.id.startsWith("crane_action:")));

    // Server restart mid-task: conversation is in the DB; next reply continues.
    await say("menu");
    const add1 = await tap(buttonsOf(last()!).find((b) => b.title === "Add crane")!.id, "Add crane");
    const currentChoice = rowsOf(add1)[0]!.id;
    const continued = await tap(currentChoice);
    record("state / restart mid-task", "start Add crane → re-enter handler → tap active choice", "continues to next question", bodyOf(continued), bodyOf(continued).includes("make"));

    // Two tasks started one after another: old task's choice ID gets a clear answer.
    await say("cancel");
    const add2 = await tap(buttonsOf(last()!).find((b) => b.title === "Add crane")!.id, "Add crane");
    const oldChoice = rowsOf(add1)[0]!.id;
    const oldTap = await tap(oldChoice);
    record("state / two tasks, old button", "start task A → cancel → start task B → tap A's button", "clear old-task answer + main menu, no silent action", bodyOf(oldTap), /finished|earlier|expired|menu/i.test(bodyOf(oldTap)) && buttonsOf(oldTap).length === 3);
    expect(allIds(add2).length).toBeGreaterThan(0);
  });

  it("failures: Flow refusal (chat mode), message send failure, file download failure, DB save failure", async () => {
    await resetConversation();
    // In chat mode no Flow message is ever sent; startAddCraneChat sends one prompt.
    const chatMode = await say("menu");
    const start = await tap(buttonsOf(chatMode).find((b) => b.title === "Add crane")!.id, "Add crane");
    record("failure / no Flow sent in chat mode", "tap Add crane with WHATSAPP_INPUT_MODE=chat", "only chat crane-type list", `${outgoing.filter((o) => o.type === "flow").length} flow sends`, outgoing.filter((o) => o.type === "flow").length === 0 && start.type === "list");

    // Send failure fallback: make sendList throw once, expect text fallback with numbered choices.
    const client = metaWhatsApp();
    const listSpy = vi.spyOn(client, "sendList");
    await say("cancel");
    const freshMenu = await say("menu");
    listSpy.mockImplementationOnce(async () => { throw new Error("Meta 500"); });
    const fallbackMessages = await inbound({ interactiveId: buttonsOf(freshMenu).find((b) => b.title === "Add crane")!.id, interactiveTitle: "Add crane" });
    const fallback = fallbackMessages[0]!;
    record("failure / message send", "sendList throws on crane type step", "one text fallback with numbered choices", `${fallbackMessages.length}: ${bodyOf(fallback).slice(0, 160)}`, fallbackMessages.length === 1 && fallback.type === "text" && /1\./.test(bodyOf(fallback)));
    await say("cancel");

    // File download failure: downloadWhatsAppMedia returns null (unconfigured), crane still saved with note.
    await say("menu");
    await tap(buttonsOf(last()!).find((b) => b.title === "Add crane")!.id, "Add crane");
    const steps = ["1", "Tata", "LTM", "80", "60", "2020", `DL${Date.now()}`];
    for (const s of steps) await say(s);
    const statusOut = last()!;
    const avail = (rowsOf(statusOut).length ? rowsOf(statusOut) : buttonsOf(statusOut)).find((r) => /available/i.test(r.title))!;
    let stateOut = await tap(avail.id, avail.title);
    let mh = (rowsOf(stateOut).length ? rowsOf(stateOut) : buttonsOf(stateOut)).find((r) => /maharashtra/i.test(r.title));
    for (let guard = 0; !mh && guard < 6; guard++) {
      stateOut = await tap(rowsOf(stateOut).find((r) => r.title === "More options")!.id, "More options");
      mh = rowsOf(stateOut).find((r) => /maharashtra/i.test(r.title));
    }
    await tap(mh!.id, mh!.title);
    await say("Pune");
    await say("411001");
    const chartSaved = await inbound({ kind: "document", text: "chart.pdf", media: [{ id: "media-unavailable", mimeType: "application/pdf", fileName: "chart.pdf" }] });
    const confirmBtn = buttonsOf(chartSaved[0]).find((b) => b.title === "Confirm")!;
    const saved = await tap(confirmBtn.id, "Confirm");
    record("failure / file download", "upload chart when Graph media cannot be downloaded", "crane saved with chart note", bodyOf(saved), bodyOf(saved).includes("Crane saved") && /Load chart could not be saved/i.test(bodyOf(saved)));

    // DB save failure: duplicate serial triggers portal conflict; user gets useful reply.
    const existingSerial = await prisma.crane.findFirst({ where: { vendorId }, select: { serialRegistrationNo: true } });
    await tap(buttonsOf(saved).find((b) => b.title === "Add another")!.id, "Add another");
    for (const s of ["1", "Tata", "LTM", "80", "60", "2020", existingSerial!.serialRegistrationNo]) await say(s);
    const st = last()!;
    const av = (rowsOf(st).length ? rowsOf(st) : buttonsOf(st)).find((r) => /available/i.test(r.title))!;
    let stt = await tap(av.id, av.title);
    let m = (rowsOf(stt).length ? rowsOf(stt) : buttonsOf(stt)).find((r) => /maharashtra/i.test(r.title));
    for (let guard = 0; !m && guard < 6; guard++) {
      stt = await tap(rowsOf(stt).find((r) => r.title === "More options")!.id, "More options");
      m = rowsOf(stt).find((r) => /maharashtra/i.test(r.title));
    }
    await tap(m!.id, m!.title);
    await say("Pune");
    await say("411001");
    const dupSummary = await say("skip");
    const dupSave = await tap(buttonsOf(dupSummary).find((b) => b.title === "Confirm")!.id, "Confirm");
    record("failure / DB save (duplicate serial)", "Confirm with existing serial", "friendly error, no save", bodyOf(dupSave), /already have an active crane|Could not add crane/i.test(bodyOf(dupSave)));
  });

  afterAll(() => {
    const csv = (value: string) => `"${value.replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
    console.log("SCENARIO_RESULTS_CSV");
    for (const r of results) {
      console.log([csv(r.scenario), csv(r.input), csv(r.expected), csv(r.actual.slice(0, 220)), r.status].join(","));
    }
    vi.restoreAllMocks();
  });
});
