import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import crypto from "crypto";
import { PrismaClient } from "../generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { handleInboundMessage } from "./whatsappBot.service";
import { appendOffer, ensureThreadForCrane } from "./thread.service";
import { metaWhatsApp } from "../lib/metaWhatsApp";
import { counterNoticeContent } from "./whatsappNotify.service";

/**
 * Live-Postgres tap-matrix verification for WhatsApp counter buttons and
 * server-sent notification buttons (new RFQ invite, reminder, award, rejection).
 *
 * Everything goes through the real `handleInboundMessage` against Postgres.
 * Only outbound transports are stubbed: Meta Cloud API send methods (spied to
 * capture messages + validate Meta limits) and `mailer.sendMail`. The scheduler
 * and HTTP server are never imported.
 */

vi.mock("../lib/mailer", () => ({
  sendMail: vi.fn().mockResolvedValue({ sent: true, messageId: "test-mail" }),
}));

type Outgoing = {
  kind: "text" | "buttons" | "list" | "template";
  to: string;
  body: string;
  payload: any;
};

interface MatrixRow {
  button: string;
  condition: string;
  result: string;
  dbEffect: string;
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const PHONE = "919700000077";
const STALE_RE = /earlier step or task and is no longer active/i;

const CLEANUP = {
  vendorIds: [] as string[],
  userIds: [] as string[],
  craneIds: [] as string[],
  rfqIds: [] as string[],
  threadIds: [] as string[],
  phones: [PHONE] as string[],
  extraClients: [] as Array<{ $disconnect: () => Promise<void> }>,
};

let outgoing: Outgoing[] = [];
let outgoingErrors: string[] = [];
let seq = 0;
let vendorId = "";
let vendorUserId = "";
let vendorUserEmail = "";
let adminUserId = "";
let adminEmail = "";
let craneId = "";
let craneCode = "";
const matrixRows: MatrixRow[] = [];

const nowPlusDays = (days: number) => new Date(Date.now() + days * 24 * 3600 * 1000);

function msgId(prefix = "wamid.test") {
  seq += 1;
  return `${prefix}-${seq}-${crypto.randomUUID()}`;
}

function allText(out: Outgoing[] = outgoing) {
  return out.map((o) => o.body).join("\n---\n");
}

function buttonIds(out: Outgoing[]) {
  return out.flatMap((o) => (o.payload?.buttons ?? []).map((b: any) => String(b.id)));
}

function rowIds(out: Outgoing[]) {
  return out.flatMap((o) =>
    (o.payload?.sections ?? []).flatMap((s: any) => (s.rows ?? []).map((r: any) => String(r.id))),
  );
}

function actionIds(out: Outgoing[]) {
  return [...buttonIds(out), ...rowIds(out)];
}

function expectNoStale(out: Outgoing[]) {
  expect(out.some((o) => STALE_RE.test(o.body)), `stale text in: ${allText(out)}`).toBe(false);
}

function expectMetaLimits(out: Outgoing[]) {
  for (const o of out) {
    if (o.kind === "buttons") {
      const btns = o.payload.buttons ?? [];
      if (btns.length > 3) outgoingErrors.push(`buttons>3:${btns.length}`);
      for (const b of btns) {
        if (String(b.id).length > 256) outgoingErrors.push(`button id >256: ${b.id}`);
        if (String(b.title).length > 20) outgoingErrors.push(`button title >20: ${b.title}`);
      }
      if (o.body.length > 1024) outgoingErrors.push(`buttons body >1024: ${o.body.length}`);
    }
    if (o.kind === "list") {
      const rows = (o.payload.sections ?? []).flatMap((s: any) => s.rows ?? []);
      if (rows.length > 10) outgoingErrors.push(`list rows >10: ${rows.length}`);
      for (const r of rows) {
        if (String(r.id).length > 200) outgoingErrors.push(`row id >200: ${r.id}`);
        if (String(r.title).length > 24) outgoingErrors.push(`row title >24: ${r.title}`);
        if (r.description && String(r.description).length > 72) outgoingErrors.push(`row desc >72: ${r.description}`);
      }
    }
    if (o.kind === "template") {
      for (const bp of o.payload.buttonParams ?? []) {
        if (String(bp.payload ?? "").length > 256) outgoingErrors.push(`template payload >256: ${bp.payload}`);
      }
    }
  }
}

function installMetaSpies(client: any, sink?: Outgoing[]) {
  const push = (o: Outgoing) => {
    (sink ?? outgoing).push(o);
    expectMetaLimits([o]);
  };
  vi.spyOn(client, "sendButtons").mockImplementation(async (input: any) => {
    push({ kind: "buttons", to: input.to, body: String(input?.bodyText ?? ""), payload: input });
    return "test-msg";
  });
  vi.spyOn(client, "sendText").mockImplementation(async (input: any) => {
    push({ kind: "text", to: input.to, body: String(input?.body ?? ""), payload: input });
    return "test-msg";
  });
  vi.spyOn(client, "sendList").mockImplementation(async (input: any) => {
    push({ kind: "list", to: input.to, body: String(input?.bodyText ?? ""), payload: input });
    return "test-msg";
  });
  vi.spyOn(client, "sendTemplate").mockImplementation(async (input: any) => {
    push({ kind: "template", to: input.to, body: JSON.stringify(input?.bodyParams ?? []), payload: input });
    return "test-msg";
  });
}

async function inbound(opts: {
  from?: string;
  interactiveId?: string;
  interactiveTitle?: string;
  text?: string;
  kind?: string;
  timestamp?: Date;
  handler?: typeof handleInboundMessage;
}) {
  const target = opts.handler ?? handleInboundMessage;
  const fn = target === handleInboundMessage ? handleInboundMessage : opts.handler!;
  void target;
  const isDefault = fn === handleInboundMessage;
  const outSink: Outgoing[] = [];
  const before = outgoing.length;
  const useCapture = !isDefault;
  void useCapture;
  await fn({
    providerMessageId: msgId(),
    from: opts.from ?? PHONE,
    timestamp: opts.timestamp ?? new Date(),
    kind: opts.kind ?? (opts.interactiveId ? "interactive_button" : "text"),
    text: opts.text ?? opts.interactiveTitle ?? "",
    media: [],
    interactiveId: opts.interactiveId,
    interactiveTitle: opts.interactiveTitle,
  } as any);
  void before;
  void outSink;
  const produced = outgoing.slice(before);
  expectMetaLimits(produced);
  return produced;
}

async function tap(interactiveId: string, title = "tap", kind: "interactive_button" | "button" | "interactive_list" = "interactive_button") {
  return inbound({ interactiveId, interactiveTitle: title, kind, text: "" });
}

async function resetConversation(state = "IDLE", context: any = null, phone = PHONE, vid = vendorId) {
  await prisma.whatsAppConversation.upsert({
    where: { phone },
    update: { state, context, vendorId: vid, lastInboundAt: new Date(), optedOutAt: null },
    create: { phone, state, context, vendorId: vid, lastInboundAt: new Date() },
  });
}

/** Creates an RFQ (OPEN) + thread with vendor offer + SML counter (WAITING_FOR_VENDOR). */
async function makeCounterScenario(label: string, rate = "195000") {
  const rfq = await prisma.rfq.create({
    data: {
      rfqNumber: `RFQ-WA-${label}-${seq++}`,
      enquiryNo: `ENQ-WA-${label}-${seq}`,
      lineNo: "10",
      craneType: "TMC",
      capacityT: 300,
      siteLocation: "Pune",
      siteStateCode: "MH",
      requiredStartDate: nowPlusDays(10),
      durationValue: 30,
      durationUnit: "DAYS",
      status: "OPEN",
      createdById: adminUserId,
      recipients: {
        create: { vendorId, emails: [`vendor-${label}@example.test`], whatsappPhones: [PHONE] },
      },
    },
    select: { id: true, rfqNumber: true },
  });
  CLEANUP.rfqIds.push(rfq.id);

  await ensureThreadForCrane(rfq.id, vendorId, craneId);
  const thread = await prisma.quoteThread.findUniqueOrThrow({
    where: { rfqId_vendorId_craneId: { rfqId: rfq.id, vendorId, craneId } },
    select: { id: true, version: true, status: true },
  });
  CLEANUP.threadIds.push(thread.id);

  const vendorActor = {
    id: vendorUserId,
    email: vendorUserEmail,
    role: "vendor_user" as const,
    vendorId,
  };
  const smlActor = { id: adminUserId, email: adminEmail, role: "admin_user" as const, vendorId: null };

  const offerInput = (rentalRate: string, message: string, expectedVersion: number) => ({
    rentalRate,
    rateBasis: "PER_DAY",
    mobilisationCharges: "5000",
    demobilisationCharges: "5000",
    taxBasis: "EXCLUSIVE_OF_GST",
    availabilityConfirmed: true,
    availableFrom: null,
    acceptsCommercialTerms: true,
    deviationText: null,
    message,
    expectedVersion,
    acknowledgeWarnings: true,
  });

  const vendorOffer = await appendOffer(thread.id, vendorActor as any, "send_quote", {
    ...offerInput("180000", "Initial vendor offer", thread.version),
    source: "WHATSAPP",
  } as any);

  const afterVendor = await prisma.quoteThread.findUniqueOrThrow({
    where: { id: thread.id },
    select: { version: true },
  });
  const counter = await appendOffer(
    thread.id,
    smlActor as any,
    "counter",
    offerInput(rate, "SML counter terms", afterVendor.version) as any,
  );

  const finalThread = await prisma.quoteThread.findUniqueOrThrow({
    where: { id: thread.id },
    select: { id: true, version: true, status: true, rfq: { select: { rfqNumber: true } } },
  });

  return {
    rfq,
    threadId: thread.id,
    counterQuotationId: counter.result.offerId,
    counterVersion: counter.result.version,
    counterTotal: 0,
    vendorOfferId: vendorOffer.result.offerId,
    thread: finalThread,
    vendorActor,
    smlActor,
  };
}

/** SML edits/sends a newer counter on a thread currently WAITING_FOR_VENDOR. */
async function sendNewerSmlCounter(s: Awaited<ReturnType<typeof makeCounterScenario>>, rate: string, message: string) {
  // SML may edit its own counter directly while WAITING_FOR_VENDOR.
  const t = await prisma.quoteThread.findUniqueOrThrow({ where: { id: s.threadId }, select: { version: true } });
  const res = await appendOffer(s.threadId, s.smlActor as any, "edit_counter", {
    rentalRate: rate,
    rateBasis: "PER_DAY",
    mobilisationCharges: "6000",
    demobilisationCharges: "6000",
    taxBasis: "EXCLUSIVE_OF_GST",
    availabilityConfirmed: true,
    availableFrom: null,
    acceptsCommercialTerms: true,
    deviationText: null,
    message,
    expectedVersion: t.version,
    acknowledgeWarnings: true,
  } as any);
  return res.result.offerId;
}

async function threadStatus(threadId: string) {
  const t = await prisma.quoteThread.findUniqueOrThrow({
    where: { id: threadId },
    select: { status: true, closedReason: true },
  });
  return t;
}

beforeAll(async () => {
  const admin = await prisma.user.findFirst({
    where: { role: "admin_user", isActive: true },
    select: { id: true, email: true },
  });
  if (!admin) throw new Error("No active admin_user in test DB");
  adminUserId = admin.id;
  adminEmail = admin.email;

  const vendor = await prisma.vendor.create({
    data: {
      name: "WA Counter Test Vendor",
      onboardingStatus: "APPROVED",
      vendorCode: `VN-WA-${Date.now()}`,
    },
    select: { id: true },
  });
  vendorId = vendor.id;
  CLEANUP.vendorIds.push(vendorId);

  await prisma.vendorContact.create({
    data: {
      vendorId,
      name: "WA Vendor",
      mobile: "9700000077",
      isPrimary: true,
      email: `wa.vendor.contact.${Date.now()}@example.test`,
    },
  });

  vendorUserEmail = `wa.vendor.${Date.now()}@example.test`;
  const user = await prisma.user.create({
    data: {
      email: vendorUserEmail,
      fullName: "WA Vendor User",
      role: "vendor_user",
      vendorId,
      isActive: true,
      passwordHash: "x",
    },
    select: { id: true },
  });
  vendorUserId = user.id;
  CLEANUP.userIds.push(user.id);

  craneCode = `WA-CR-${Date.now()}`;
  const crane = await prisma.crane.create({
    data: {
      vendor: { connect: { id: vendorId } },
      craneCode,
      typeOfCrane: { connect: { code: "TMC" } },
      capacityT: 300,
      currentStatus: "AVAILABLE",
      currentLocation: "Pune",
      state: { connect: { code: "MH" } },
      make: "Liebherr",
      model: "LTM 1300-6.2",
      yom: 2022,
      serialRegistrationNo: `SN-WA-${Date.now()}`,
      availableFrom: new Date(),
      loadChartFileRef: "test://load-chart.pdf",
      loadChartFileName: "load-chart.pdf",
    } as any,
    select: { id: true },
  });
  craneId = crane.id;
  CLEANUP.craneIds.push(craneId);

  await resetConversation();
  installMetaSpies(metaWhatsApp());
}, 120000);

afterEach(async () => {
  vi.useRealTimers();
  vi.doUnmock("../config/env");
  await resetConversation("IDLE", null).catch(() => null);
});

afterAll(async () => {
  vi.useRealTimers();
  const threadIds = CLEANUP.threadIds;
  const rfqIds = CLEANUP.rfqIds;
  const craneIds = CLEANUP.craneIds;
  const vendorIds = CLEANUP.vendorIds;
  const userIds = CLEANUP.userIds;

  try {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { entityId: { in: [...rfqIds, ...threadIds, ...craneIds, ...vendorIds] } },
          { actorId: { in: userIds } },
          { craneId: { in: craneIds } },
        ],
      },
    });
    await prisma.emailLog.deleteMany({
      where: {
        OR: [
          { entityId: { in: [...rfqIds, ...threadIds] } },
          { subject: { contains: "RFQ-WA-" } },
          { toEmail: { contains: "wa.vendor" } },
        ],
      },
    });
    await prisma.whatsAppMessageDelivery
      .deleteMany({ where: { OR: [{ rfqId: { in: rfqIds } }, { threadId: { in: threadIds } }] } })
      .catch(() => null);
    await prisma.quotation.deleteMany({ where: { threadId: { in: threadIds } } });
    await prisma.quoteThread.deleteMany({ where: { id: { in: threadIds } } }).catch(() => null);
    await prisma.quoteThread.deleteMany({ where: { rfqId: { in: rfqIds } } }).catch(() => null);
    await prisma.reservation.deleteMany({ where: { rfqId: { in: rfqIds } } }).catch(() => null);
    await prisma.rfqVendorResponse.deleteMany({ where: { rfqId: { in: rfqIds } } }).catch(() => null);
    await prisma.rfqVendorRecipient.deleteMany({ where: { rfqId: { in: rfqIds } } });
    await prisma.rfq.deleteMany({ where: { id: { in: rfqIds } } });
    await prisma.crane.deleteMany({ where: { id: { in: craneIds } } });
    await prisma.whatsAppConversation.deleteMany({ where: { phone: { in: CLEANUP.phones } } });
    await prisma.whatsAppWebhookEvent.deleteMany({
      where: { providerMessageId: { startsWith: "wamid.test" } },
    });
    await prisma.whatsAppWebhookEvent.deleteMany({
      where: { providerMessageId: { startsWith: "wamid.restart" } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.vendorContact.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
  } finally {
    for (const c of CLEANUP.extraClients) await c.$disconnect().catch(() => null);
    await prisma.$disconnect().catch(() => null);
  }
}, 120000);

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("WhatsApp counter buttons (DB-backed, no session TTL)", () => {
  it("counter notice content carries thread+quotation IDs, full crane name and amount/terms", () => {
    const content = counterNoticeContent({
      vendorId: "v1",
      rfqId: "r1",
      threadId: "th_123",
      quotationId: "q_456",
      vendorName: "Test Vendor",
      rfqNumber: "RFQ-1",
      craneLabel: "VA-1 · Liebherr LTM 1300-6.2 · 300 T",
      amountText: "58,60,000",
      termsSummary: "Rate 1,95,000.00 per day, GST extra",
      remarks: "SML counter terms",
    });
    expect(content.payload).toBe("counter:th_123:q_456");
    expect(content.insideButton).toEqual({ id: "counter:th_123:q_456", title: "View counter" });
    expect(content.insideText).toContain("Liebherr LTM 1300-6.2");
    expect(content.insideText).toContain("Counter total: INR 58,60,000");
    expect(content.insideText).toContain("Terms: Rate 1,95,000.00 per day, GST extra");
    expect(content.insideText.toLowerCase()).toContain("revise your quote");
  });

  it("live server-sent counter notice (session + template modes) buttons tap cleanly right away and after 2h", async () => {
    const s = await makeCounterScenario("live-notice");

    // Run the REAL notifyCounterWhatsApp against real DB phone lookup & window check,
    // with WhatsApp flagged as configured so the Meta client methods (spied) fire.
    vi.resetModules();
    const origEnvMod = await import("../config/env");
    vi.doMock("../config/env", () => ({
      ...origEnvMod,
      env: {
        ...origEnvMod.env,
        whatsapp: {
          ...origEnvMod.env.whatsapp,
          provider: "meta",
          phoneNumberId: "test-phone-id",
          accessToken: "test-token",
          verifyToken: "test-verify",
          appSecret: "test-secret",
          templateName: "rfq_template",
          templateCounter: "counter_notification",
        },
      },
    }));
    const notifyFresh = await import("./whatsappNotify.service");
    const metaMod = await import("../lib/metaWhatsApp");
    CLEANUP.extraClients.push((await import("../lib/database")).prisma);
    vi.spyOn(metaMod.MetaWhatsAppClient.prototype, "isConfigured", "get").mockReturnValue(true);
    const captured: Outgoing[] = [];
    installMetaSpies(metaMod.metaWhatsApp(), captured);

    // Session mode (lastInboundAt is recent).
    await resetConversation("IDLE", null);
    const sessionRes = await notifyFresh.notifyCounterWhatsApp({
      vendorId,
      rfqId: s.rfq.id,
      threadId: s.threadId,
      quotationId: s.counterQuotationId,
      vendorName: "WA Counter Test Vendor",
      rfqNumber: s.rfq.rfqNumber,
      craneLabel: `WA-CR Liebherr LTM 1300-6.2 · 300 T`,
      amountText: "58,60,000",
      termsSummary: "Rate 1,95,000.00 per day, GST extra",
      remarks: "SML counter terms",
    });
    expect(sessionRes).toMatchObject({ attempted: true, sent: true, mode: "session" });
    const sessionBtn = captured.find((o) => o.kind === "buttons");
    expect(sessionBtn?.payload.buttons[0].id).toBe(`counter:${s.threadId}:${s.counterQuotationId}`);
    expect(sessionBtn?.body).toContain("Liebherr LTM 1300-6.2");
    expect(sessionBtn?.body).toContain("58,60,000");
    expect(sessionBtn?.body).toContain("Terms: Rate 1,95,000.00 per day, GST extra");

    // Template mode (lastInboundAt older than 24h window).
    captured.length = 0;
    await prisma.whatsAppConversation.update({
      where: { phone: PHONE },
      data: { lastInboundAt: new Date(Date.now() - 48 * 3600 * 1000) },
    });
    const tplRes = await notifyFresh.notifyCounterWhatsApp({
      vendorId,
      rfqId: s.rfq.id,
      threadId: s.threadId,
      quotationId: s.counterQuotationId,
      vendorName: "WA Counter Test Vendor",
      rfqNumber: s.rfq.rfqNumber,
      craneLabel: `WA-CR Liebherr LTM 1300-6.2 · 300 T`,
      amountText: "58,60,000",
      termsSummary: "Rate 1,95,000.00 per day, GST extra",
      remarks: "SML counter terms",
    });
    expect(tplRes).toMatchObject({ attempted: true, sent: true, mode: "template" });
    const tplMsg = captured.find((o) => o.kind === "template");
    expect(tplMsg?.payload.buttonParams[0].payload).toBe(`counter:${s.threadId}:${s.counterQuotationId}`);

    // Restore normal env/module registry for handler calls below.
    vi.doUnmock("../config/env");
    vi.resetModules();

    // Tap session button right away.
    await resetConversation("IDLE", null);
    outgoing = [];
    const nowTap = await tap(`counter:${s.threadId}:${s.counterQuotationId}`, "View counter", "button");
    expectNoStale(nowTap);
    expect(allText(nowTap)).toContain("Liebherr LTM 1300-6.2");
    expect(allText(nowTap)).toContain("₹1,95,000");
    expect(allText(nowTap)).toContain("SML counter terms");
    expect(buttonIds(nowTap)).toEqual([
      `counter_accept:${s.threadId}:${s.counterQuotationId}`,
      `counter_revise:${s.threadId}:${s.counterQuotationId}`,
      `counter_decline:${s.threadId}:${s.counterQuotationId}`,
    ]);
    matrixRows.push({
      button: "counter:<threadId>:<quotationId> (session card)",
      condition: "Right away",
      result: "Shows full counter card + 3 DB-bound buttons",
      dbEffect: "None (read-only)",
    });

    // Tap template quick-reply payload 2 hours later (stale IDLE context).
    await prisma.whatsAppConversation.update({
      where: { phone: PHONE },
      data: { state: "IDLE", context: null, lastInboundAt: new Date(Date.now() - 3 * 3600 * 1000) },
    });
    vi.useFakeTimers({ now: new Date(Date.now() + 2 * 3600 * 1000), toFake: ["Date"] });
    outgoing = [];
    const laterTap = await tap(`counter:${s.threadId}:${s.counterQuotationId}`, "View counter", "button");
    vi.useRealTimers();
    expectNoStale(laterTap);
    expect(allText(laterTap)).toContain("Liebherr LTM 1300-6.2");
    expect(buttonIds(laterTap)).toContain(`counter_accept:${s.threadId}:${s.counterQuotationId}`);
    matrixRows.push({
      button: "counter:<threadId>:<quotationId> (template quick reply)",
      condition: "After 2 hours",
      result: "Shows full counter card + 3 DB-bound buttons",
      dbEffect: "None (read-only)",
    });
  }, 120000);

  it("Accept right away: asks 'Accept counter of ₹X?' with Confirm/Back; Back saves nothing; Confirm saves once with real actor", async () => {
    const s = await makeCounterScenario("accept-now");
    await resetConversation();

    await tap(`counter:${s.threadId}:${s.counterQuotationId}`, "View counter", "button");
    const start = await tap(`counter_accept:${s.threadId}:${s.counterQuotationId}`, "Accept counter");
    expectNoStale(start);
    expect(allText(start)).toContain("Accept counter of ₹");
    expect(allText(start)).toContain("Liebherr LTM 1300-6.2");
    expect(buttonIds(start)).toEqual([
      `counter_confirm:accept:${s.threadId}:${s.counterQuotationId}`,
      `counter_back:${s.threadId}:${s.counterQuotationId}`,
    ]);
    expect((await threadStatus(s.threadId)).status).toBe("WAITING_FOR_VENDOR");
    matrixRows.push({
      button: "Accept counter",
      condition: "Right away (before Confirm)",
      result: "Asks Accept counter of ₹X? with Confirm / Back",
      dbEffect: "Unchanged (WAITING_FOR_VENDOR)",
    });

    // Back re-opens DB-checked card, nothing saved.
    const back = await tap(`counter_back:${s.threadId}:${s.counterQuotationId}`, "Back");
    expectNoStale(back);
    expect(buttonIds(back)).toContain(`counter_accept:${s.threadId}:${s.counterQuotationId}`);
    expect((await threadStatus(s.threadId)).status).toBe("WAITING_FOR_VENDOR");
    matrixRows.push({
      button: "Back (on Accept prompt)",
      condition: "Right away",
      result: "Returns to counter card",
      dbEffect: "Unchanged (WAITING_FOR_VENDOR)",
    });

    // Confirm saves.
    await tap(`counter_accept:${s.threadId}:${s.counterQuotationId}`, "Accept counter");
    outgoing = [];
    const confirm = await tap(`counter_confirm:accept:${s.threadId}:${s.counterQuotationId}`, "Confirm");
    expectNoStale(confirm);
    expect(allText(confirm)).toContain("Counter accepted");
    expect(allText(confirm)).toContain("Liebherr LTM 1300-6.2");
    expect((await threadStatus(s.threadId)).status).toBe("VENDOR_ACCEPTED");
    const audit = await prisma.auditLog.findFirst({
      where: { entityId: s.threadId, action: "accept_counter" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.actorId).toBe(vendorUserId);
    matrixRows.push({
      button: "Confirm (Accept)",
      condition: "Right away",
      result: "Counter accepted message",
      dbEffect: "VENDOR_ACCEPTED; audit actor = real vendor user",
    });

    // Tapped twice: second Confirm is idempotent-safe, no second save.
    const dup = await tap(`counter_confirm:accept:${s.threadId}:${s.counterQuotationId}`, "Confirm");
    expectNoStale(dup);
    expect(allText(dup)).toContain("already accepted");
    expect(allText(dup)).not.toContain("Counter accepted for");
    const count = await prisma.auditLog.count({ where: { entityId: s.threadId, action: "accept_counter" } });
    expect(count).toBe(1);
    matrixRows.push({
      button: "Confirm (Accept) tapped twice",
      condition: "Duplicate tap",
      result: "Explains counter already accepted; no stale error",
      dbEffect: "Still VENDOR_ACCEPTED; exactly 1 accept audit row",
    });
  });

  it("Accept after 2 hours works with expired/IDLE session and mid-task", async () => {
    const s = await makeCounterScenario("accept-2h");
    // Stale conversation context from an unrelated 2h-old list, lastInboundAt 3h ago.
    await prisma.whatsAppConversation.update({
      where: { phone: PHONE },
      data: {
        state: "MY_RFQS_LIST",
        context: { kind: "rfq", listId: "old-list", ids: ["nonexistent"], page: 0, expiresAt: Date.now() - 3600_000 },
        lastInboundAt: new Date(Date.now() - 3 * 3600 * 1000),
      },
    });
    vi.useFakeTimers({ now: new Date(Date.now() + 2 * 3600 * 1000), toFake: ["Date"] });
    const start = await tap(`counter_accept:${s.threadId}:${s.counterQuotationId}`, "Accept counter");
    vi.useRealTimers();
    expectNoStale(start);
    expect(allText(start)).toContain("Accept counter of ₹");
    expect((await threadStatus(s.threadId)).status).toBe("WAITING_FOR_VENDOR");

    const confirm = await tap(`counter_confirm:accept:${s.threadId}:${s.counterQuotationId}`, "Confirm");
    expectNoStale(confirm);
    expect(allText(confirm)).toContain("Counter accepted");
    expect((await threadStatus(s.threadId)).status).toBe("VENDOR_ACCEPTED");
    matrixRows.push({
      button: "Accept counter + Confirm",
      condition: "After 2 hours (stale list context, IDLE-ish session)",
      result: "Prompt then Counter accepted",
      dbEffect: "VENDOR_ACCEPTED",
    });

    // Mid-task: CHAT_FLOW wizard for a different quote active.
    const s2 = await makeCounterScenario("accept-midchat");
    await prisma.whatsAppConversation.update({
      where: { phone: PHONE },
      data: {
        state: "CHAT_FLOW",
        context: {
          contextKind: "chat",
          taskId: "other-task",
          kind: "quote",
          step: "rentalRate",
          values: { rfqId: s2.rfq.id },
          rfqId: s2.rfq.id,
          expiresAt: Date.now() + 600_000,
        },
      },
    });
    const midTap = await tap(`counter_accept:${s2.threadId}:${s2.counterQuotationId}`, "Accept counter");
    expectNoStale(midTap);
    expect(allText(midTap)).toContain("Accept counter of ₹");
    const midConfirm = await tap(`counter_confirm:accept:${s2.threadId}:${s2.counterQuotationId}`, "Confirm");
    expectNoStale(midConfirm);
    expect(allText(midConfirm)).toContain("Counter accepted");
    expect((await threadStatus(s2.threadId)).status).toBe("VENDOR_ACCEPTED");
    matrixRows.push({
      button: "Accept counter + Confirm",
      condition: "Mid-task (inside quote chat wizard)",
      result: "Counter tap wins; prompt then accepted",
      dbEffect: "VENDOR_ACCEPTED",
    });
  });

  it("Accept after server restart (fresh module registry) + 2 hours works", async () => {
    const s = await makeCounterScenario("restart");
    await resetConversation();
    await tap(`counter:${s.threadId}:${s.counterQuotationId}`, "View counter", "button");

    // Simulate process restart: drop module cache, re-import bot + db + meta fresh.
    vi.resetModules();
    vi.doMock("../lib/mailer", () => ({
      sendMail: vi.fn().mockResolvedValue({ sent: true, messageId: "test-mail" }),
    }));
    const freshDb = await import("../lib/database");
    CLEANUP.extraClients.push(freshDb.prisma);
    const freshMeta = await import("../lib/metaWhatsApp");
    const out: Outgoing[] = [];
    installMetaSpies(freshMeta.metaWhatsApp(), out);
    const freshBot = await import("./whatsappBot.service");

    // 2 hours pass in wall clock; webhook timestamp is also 2 hours later.
    vi.useFakeTimers({ now: new Date(Date.now() + 2 * 3600 * 1000), toFake: ["Date"] });
    const later = new Date(Date.now());
    await freshBot.handleInboundMessage({
      providerMessageId: msgId("wamid.restart"),
      from: PHONE,
      timestamp: later,
      kind: "interactive_button",
      text: "Accept counter",
      interactiveId: `counter_accept:${s.threadId}:${s.counterQuotationId}`,
      interactiveTitle: "Accept counter",
      media: [],
    } as any);
    await freshBot.handleInboundMessage({
      providerMessageId: msgId("wamid.restart"),
      from: PHONE,
      timestamp: later,
      kind: "interactive_button",
      text: "Confirm",
      interactiveId: `counter_confirm:accept:${s.threadId}:${s.counterQuotationId}`,
      interactiveTitle: "Confirm",
      media: [],
    } as any);
    vi.useRealTimers();

    expectNoStale(out);
    const txt = allText(out);
    expect(txt).toContain("Accept counter of ₹");
    expect(txt).toContain("Counter accepted");
    expect((await threadStatus(s.threadId)).status).toBe("VENDOR_ACCEPTED");
    matrixRows.push({
      button: "Accept counter + Confirm",
      condition: "After server restart + 2 hours",
      result: "Prompt then Counter accepted",
      dbEffect: "VENDOR_ACCEPTED",
    });

    // Restore clean module state for subsequent tests (fresh spies for default handler unaffected).
    vi.resetModules();
  }, 120000);

  it("Decline right away and after 2 hours: Confirm -> reason -> closes once with real actor; duplicate safe", async () => {
    const s = await makeCounterScenario("decline");
    await resetConversation();
    await tap(`counter:${s.threadId}:${s.counterQuotationId}`, "View counter", "button");

    vi.useFakeTimers({ now: new Date(Date.now() + 2 * 3600 * 1000), toFake: ["Date"] });
    const start = await tap(`counter_decline:${s.threadId}:${s.counterQuotationId}`, "Decline");
    vi.useRealTimers();
    expectNoStale(start);
    expect(allText(start)).toContain("Decline counter of ₹");
    expect(buttonIds(start)).toEqual([
      `counter_confirm:decline:${s.threadId}:${s.counterQuotationId}`,
      `counter_back:${s.threadId}:${s.counterQuotationId}`,
    ]);
    expect((await threadStatus(s.threadId)).status).toBe("WAITING_FOR_VENDOR");
    matrixRows.push({
      button: "Decline",
      condition: "After 2 hours (start step)",
      result: "Asks Decline counter of ₹X? with Confirm / Back",
      dbEffect: "Unchanged (WAITING_FOR_VENDOR)",
    });

    const confirm = await tap(`counter_confirm:decline:${s.threadId}:${s.counterQuotationId}`, "Confirm");
    expectNoStale(confirm);
    expect(allText(confirm)).toContain("Why are you declining SML's counter");
    expect((await threadStatus(s.threadId)).status).toBe("WAITING_FOR_VENDOR");

    // Decline prompt survives another 2 hours before reason is typed.
    vi.useFakeTimers({ now: new Date(Date.now() + 2 * 3600 * 1000), toFake: ["Date"] });
    outgoing = [];
    const reason = await inbound({ text: "Rates too high", kind: "text" });
    vi.useRealTimers();
    expectNoStale(reason);
    expect(allText(reason)).toContain("Counter declined for");
    const t = await threadStatus(s.threadId);
    expect(t.status).toBe("CLOSED");
    expect(t.closedReason).toBe("DECLINED_BY_VENDOR");
    const audit = await prisma.auditLog.findFirst({
      where: { entityId: s.threadId, action: "decline" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.actorId).toBe(vendorUserId);
    matrixRows.push({
      button: "Confirm (Decline) + reason",
      condition: "Reason typed 2h after prompt",
      result: "Counter declined message",
      dbEffect: "CLOSED / DECLINED_BY_VENDOR; real actor",
    });

    const dup = await tap(`counter_decline:${s.threadId}:${s.counterQuotationId}`, "Decline");
    expectNoStale(dup);
    expect(allText(dup)).toMatch(/already declined/i);
    expect(allText(dup)).not.toContain("Why are you declining");
    matrixRows.push({
      button: "Decline (again after declined)",
      condition: "Duplicate tap",
      result: "Explains already declined",
      dbEffect: "Unchanged (CLOSED)",
    });
  });

  it("Revise right away and after 2 hours: Confirm opens prefilled summary; nothing saved until chat confirm; saves vendor counter with real actor", async () => {
    const s = await makeCounterScenario("revise");
    await resetConversation();
    await tap(`counter:${s.threadId}:${s.counterQuotationId}`, "View counter", "button");

    const start = await tap(`counter_revise:${s.threadId}:${s.counterQuotationId}`, "Revise quote");
    expectNoStale(start);
    expect(allText(start)).toContain("Revise quote on counter of ₹");
    expect(buttonIds(start)).toEqual([
      `counter_confirm:revise:${s.threadId}:${s.counterQuotationId}`,
      `counter_back:${s.threadId}:${s.counterQuotationId}`,
    ]);
    expect((await threadStatus(s.threadId)).status).toBe("WAITING_FOR_VENDOR");

    vi.useFakeTimers({ now: new Date(Date.now() + 2 * 3600 * 1000), toFake: ["Date"] });
    const confirm = await tap(`counter_confirm:revise:${s.threadId}:${s.counterQuotationId}`, "Confirm");
    vi.useRealTimers();
    expectNoStale(confirm);
    // Summary shown (not yet saved).
    expect(allText(confirm)).toContain("Revise quote (response to SML counter)");
    expect(allText(confirm)).toContain("Liebherr LTM 1300-6.2");
    expect((await threadStatus(s.threadId)).status).toBe("WAITING_FOR_VENDOR");
    matrixRows.push({
      button: "Revise quote + Confirm",
      condition: "Confirm after 2 hours",
      result: "Opens DB-checked revise summary (prefilled, full crane label)",
      dbEffect: "Unchanged until summary confirmed",
    });

    // Summary survives 2 hours without chat TTL expiry.
    await prisma.whatsAppConversation.update({
      where: { phone: PHONE },
      data: {
        context: {
          ...((await prisma.whatsAppConversation.findUniqueOrThrow({ where: { phone: PHONE } })).context as any),
          expiresAt: Date.now() - 1000, // even if a stale expiresAt were present, DB check governs
        },
      },
    });
    // Force-chat TTL in context back to non-expiring (what saveChatState writes), then test 2h via fake clock.
    vi.useFakeTimers({ now: new Date(Date.now() + 2 * 3600 * 1000), toFake: ["Date"] });

    const editId = buttonIds(outgoing).find((id) => id.startsWith("chat_edit:") && id.split(":").length === 4);
    expect(editId, `summary buttons: ${buttonIds(outgoing)}`).toBeTruthy();
    outgoing = [];
    await tap(editId!, "Edit");
    const rateFieldId = actionIds(outgoing).find((id) => id.includes("rentalRate") && id.includes("chat_"));
    expect(rateFieldId, `field ids: ${actionIds(outgoing)}`).toBeTruthy();
    outgoing = [];
    await tap(rateFieldId!, "Rental rate");
    outgoing = [];
    await inbound({ text: "190000", kind: "text" });
    vi.useRealTimers();

    const sendBtn = buttonIds(outgoing).find((id) => id.startsWith("chat_send:"));
    expect(sendBtn, `summary after edit: ${buttonIds(outgoing)}`).toBeTruthy();
    outgoing = [];
    const sent = await tap(sendBtn!, "Confirm");
    expectNoStale(sent);
    expect(allText(sent)).toContain("Quote sent back to SML");

    const t = await prisma.quoteThread.findUniqueOrThrow({
      where: { id: s.threadId },
      include: { quotations: { orderBy: { version: "desc" }, take: 1 } },
    });
    expect(t.status).toBe("WAITING_FOR_SML");
    expect(t.quotations[0].offeredBy).toBe("VENDOR");
    expect(Number(t.quotations[0].rentalRate)).toBe(190000);
    const audit = await prisma.auditLog.findFirst({
      where: { entityId: s.threadId, action: "counter", actorId: vendorUserId },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();
    matrixRows.push({
      button: "Revise summary send (after edit)",
      condition: "Summary held 2 hours mid-flow",
      result: "Quote sent back to SML confirmation",
      dbEffect: "WAITING_FOR_SML, new VENDOR offer (190000), real vendor actor",
    });

    // Old counter buttons on this thread now invalid (no longer WAITING_FOR_VENDOR).
    const oldTap = await tap(`counter_accept:${s.threadId}:${s.counterQuotationId}`, "Accept counter");
    expectNoStale(oldTap);
    expect(allText(oldTap)).toMatch(/revised offer is with SML|no counter from SML/i);
    expect(allText(oldTap)).not.toContain("Counter accepted");
  }, 120000);

  it("Newer counter replaces it: every old counter button (start, confirm, decline-reason, revise-send) refuses old and shows latest", async () => {
    // 1) Old Accept (start and confirm) after newer SML counter.
    {
      const s = await makeCounterScenario("sup-accept", "195000");
      await resetConversation();
      await tap(`counter_accept:${s.threadId}:${s.counterQuotationId}`, "Accept counter"); // shows prompt
      const newerQId = await sendNewerSmlCounter(s, "190000", "Newer SML counter terms");

      outgoing = [];
      const lateStart = await tap(`counter_accept:${s.threadId}:${s.counterQuotationId}`, "Accept counter");
      expectNoStale(lateStart);
      expect(allText(lateStart)).toContain("replaced by a newer one");
      expect(allText(lateStart)).toContain("₹1,90,000");
      expect(allText(lateStart)).toContain("Newer SML counter terms");
      expect(buttonIds(lateStart)).toContain(`counter_accept:${s.threadId}:${newerQId}`);

      outgoing = [];
      const lateConfirm = await tap(`counter_confirm:accept:${s.threadId}:${s.counterQuotationId}`, "Confirm");
      expectNoStale(lateConfirm);
      expect(allText(lateConfirm)).toContain("replaced by a newer one");
      expect(allText(lateConfirm)).toContain("Nothing was saved.");
      expect(allText(lateConfirm)).toContain("₹1,90,000");
      expect((await threadStatus(s.threadId)).status).toBe("WAITING_FOR_VENDOR");
      const latest = await prisma.quotation.findFirst({ where: { threadId: s.threadId }, orderBy: { version: "desc" } });
      expect(latest?.id).toBe(newerQId);
      matrixRows.push({
        button: "Old Accept / Confirm (Accept)",
        condition: "After newer SML counter replaces it",
        result: "Explains replaced; shows latest counter card + latest buttons",
        dbEffect: "Nothing saved on old; status stays WAITING_FOR_VENDOR",
      });
    }

    // 2) Old Decline (start, confirm, reason) after newer SML counter.
    {
      const s = await makeCounterScenario("sup-decline", "195000");
      await resetConversation();
      await tap(`counter_decline:${s.threadId}:${s.counterQuotationId}`, "Decline");
      await tap(`counter_confirm:decline:${s.threadId}:${s.counterQuotationId}`, "Confirm"); // now in COUNTER_DECLINE_REASON
      const newerQId = await sendNewerSmlCounter(s, "188000", "Revised counter before reason");

      outgoing = [];
      const reason = await inbound({ text: "Changed my mind reason", kind: "text" });
      expectNoStale(reason);
      expect(allText(reason)).toContain("replaced by a newer one");
      expect(allText(reason)).toContain("The counter was not declined.");
      expect(allText(reason)).toContain("₹1,88,000");
      expect(buttonIds(reason)).toContain(`counter_decline:${s.threadId}:${newerQId}`);
      const t = await threadStatus(s.threadId);
      expect(t.status).toBe("WAITING_FOR_VENDOR");
      expect(t.closedReason).not.toBe("DECLINED_BY_VENDOR");

      const oldDeclineStart = await tap(`counter_decline:${s.threadId}:${s.counterQuotationId}`, "Decline");
      expectNoStale(oldDeclineStart);
      expect(allText(oldDeclineStart)).toContain("replaced by a newer one");
      matrixRows.push({
        button: "Old Decline / Confirm / typed reason",
        condition: "After newer SML counter replaces it",
        result: "Counter was not declined; shows latest counter card",
        dbEffect: "Not closed; still WAITING_FOR_VENDOR",
      });
    }

    // 3) Old Revise (confirm after replacement, and chat summary send after replacement).
    {
      const s = await makeCounterScenario("sup-revise", "195000");
      await resetConversation();
      await tap(`counter_revise:${s.threadId}:${s.counterQuotationId}`, "Revise quote");
      await sendNewerSmlCounter(s, "187000", "Newer counter during revise prompt");
      outgoing = [];
      const lateRevConfirm = await tap(`counter_confirm:revise:${s.threadId}:${s.counterQuotationId}`, "Confirm");
      expectNoStale(lateRevConfirm);
      expect(allText(lateRevConfirm)).toContain("replaced by a newer one");
      expect(allText(lateRevConfirm)).toContain("₹1,87,000");
      expect((await threadStatus(s.threadId)).status).toBe("WAITING_FOR_VENDOR");

      // Now enter revise chat on the new counter, then replace again before summary send.
      const newerLatest = await prisma.quotation.findFirstOrThrow({
        where: { threadId: s.threadId, isLatest: true },
      });
      await tap(`counter_revise:${s.threadId}:${newerLatest.id}`, "Revise quote");
      outgoing = [];
      await tap(`counter_confirm:revise:${s.threadId}:${newerLatest.id}`, "Confirm");
      const sendBtn = buttonIds(outgoing).find((id) => id.startsWith("chat_send:"));
      expect(sendBtn, "summary buttons: " + buttonIds(outgoing).join(", ")).toBeTruthy();
      const s3 = await prisma.quoteThread.findUniqueOrThrow({ where: { id: s.threadId }, select: { version: true } });
      void s3;
      const newestQ = await sendNewerSmlCounter(s, "186000", "Newest counter during revise summary");

      outgoing = [];
      const lateSend = await tap(sendBtn!, "Confirm");
      expectNoStale(lateSend);
      expect(allText(lateSend)).toContain("Your revised offer was not sent");
      expect(allText(lateSend)).toContain("replaced by a newer one");
      expect(allText(lateSend)).toContain("₹1,86,000");
      const t = await threadStatus(s.threadId);
      expect(t.status).toBe("WAITING_FOR_VENDOR");
      const latestQ = await prisma.quotation.findFirstOrThrow({ where: { threadId: s.threadId }, orderBy: { version: "desc" } });
      expect(latestQ.id).toBe(newestQ);
      matrixRows.push({
        button: "Old Revise Confirm / old summary send",
        condition: "After newer SML counter replaces it",
        result: "Revised offer not sent; explains replaced; shows latest counter card",
        dbEffect: "No vendor counter appended; still latest SML counter",
      });
    }
  }, 120000);

  it("Typed 1/2/3 on counter card always go through Confirm step (never instant save)", async () => {
    for (const [num, label, expectedText] of [
      ["1", "1 (Accept)", "Accept counter of ₹"],
      ["2", "2 (Revise)", "Revise quote on counter of ₹"],
      ["3", "3 (Decline)", "Decline counter of ₹"],
    ] as const) {
      const s = await makeCounterScenario(`typed-${num}`);
      await resetConversation();
      await tap(`counter:${s.threadId}:${s.counterQuotationId}`, "View counter", "button");
      outgoing = [];
      const res = await inbound({ text: num, kind: "text" });
      expectNoStale(res);
      expect(allText(res)).toContain(expectedText);
      expect((await threadStatus(s.threadId)).status).toBe("WAITING_FOR_VENDOR");
      matrixRows.push({
        button: `Typed ${label}`,
        condition: "On counter card",
        result: `Shows '${expectedText}?' Confirm/Back prompt`,
        dbEffect: "Unchanged until Confirm",
      });
    }
  });

  it("Closed/awarded/cancelled RFQ, already-declined/accepted counter and wrong vendor all refuse safely without stale text", async () => {
    // Closed thread (declined earlier by someone else).
    const s1 = await makeCounterScenario("closed-tap");
    await prisma.quoteThread.update({
      where: { id: s1.threadId },
      data: { status: "CLOSED", closedReason: "REJECTED_BY_SML", closedAt: new Date(), version: { increment: 1 } },
    });
    await resetConversation();
    outgoing = [];
    const r1 = await tap(`counter_confirm:accept:${s1.threadId}:${s1.counterQuotationId}`, "Confirm");
    expectNoStale(r1);
    expect(allText(r1)).toMatch(/closed/i);
    expect((await threadStatus(s1.threadId)).status).toBe("CLOSED");

    // RFQ awarded / cancelled.
    for (const rfqStatus of ["AWARDED", "CANCELLED"] as const) {
      const s = await makeCounterScenario(`rfq-${rfqStatus}`);
      await prisma.rfq.update({ where: { id: s.rfq.id }, data: { status: rfqStatus } });
      outgoing = [];
      const res = await tap(`counter_confirm:accept:${s.threadId}:${s.counterQuotationId}`, "Confirm");
      expectNoStale(res);
      expect(allText(res)).toMatch(rfqStatus === "AWARDED" ? /already been awarded/i : /cancelled/i);
      expect(allText(res)).not.toContain("Counter accepted");
      expect((await threadStatus(s.threadId)).status).not.toBe("VENDOR_ACCEPTED");
      matrixRows.push({
        button: "Old Confirm (Accept)",
        condition: `RFQ ${rfqStatus}`,
        result: allText(res).slice(0, 80),
        dbEffect: "Nothing saved",
      });
    }

    // Wrong vendor taps another vendor's counter button.
    const otherVendor = await prisma.vendor.create({
      data: { name: "Other Vendor", onboardingStatus: "APPROVED", vendorCode: `VN-WA-OTH-${Date.now()}` },
    });
    const otherUser = await prisma.user.create({
      data: {
        email: `other.wa.${Date.now()}@example.test`,
        fullName: "Other Vendor User",
        role: "vendor_user",
        vendorId: otherVendor.id,
        isActive: true,
        passwordHash: "x",
      },
    });
    const otherPhone = "919700000088";
    CLEANUP.vendorIds.push(otherVendor.id);
    CLEANUP.userIds.push(otherUser.id);
    CLEANUP.phones.push(otherPhone);
    await prisma.vendorContact.create({
      data: { vendorId: otherVendor.id, name: "Other Contact", mobile: "9700000088", isPrimary: true },
    });
    await resetConversation("IDLE", null, otherPhone, otherVendor.id);

    const s2 = await makeCounterScenario("wrong-vendor");
    outgoing = [];
    await handleInboundMessage({
      providerMessageId: msgId(),
      from: otherPhone,
      timestamp: new Date(),
      kind: "interactive_button",
      text: "Accept counter",
      interactiveId: `counter_accept:${s2.threadId}:${s2.counterQuotationId}`,
      interactiveTitle: "Accept counter",
      media: [],
    } as any);
    expectNoStale(outgoing);
    expect(allText(outgoing)).toContain("not sent to you");
    expect((await threadStatus(s2.threadId)).status).toBe("WAITING_FOR_VENDOR");
    matrixRows.push({
      button: "Accept counter (other vendor)",
      condition: "Tapped by wrong vendor",
      result: "That counter was not sent to you",
      dbEffect: "Nothing saved",
    });
  });

  it("Server-sent RFQ buttons (new RFQ invite, reminder, award, rejection): rfq:<rfqId> & rfq_action:* work right away, after 2h, mid-task, and enforce DB state", async () => {
    // Fresh RFQ with no quote yet (reminder / invite target).
    const rfq = await prisma.rfq.create({
      data: {
        rfqNumber: `RFQ-WA-notice-${seq++}`,
        enquiryNo: `ENQ-WA-notice-${seq}`,
        lineNo: "10",
        craneType: "TMC",
        capacityT: 300,
        siteLocation: "Pune",
        siteStateCode: "MH",
        requiredStartDate: nowPlusDays(10),
        durationValue: 30,
        durationUnit: "DAYS",
        status: "OPEN",
        createdById: adminUserId,
        recipients: { create: { vendorId, emails: [`vendor-notice@example.test`], whatsappPhones: [PHONE] } },
      },
    });
    CLEANUP.rfqIds.push(rfq.id);

    // Live notifyAwardWhatsApp / notifyQuoteReminderWhatsApp / notifyRejectionWhatsApp payload check (session + template).
    vi.resetModules();
    const origEnvMod = await import("../config/env");
    vi.doMock("../config/env", () => ({
      ...origEnvMod,
      env: {
        ...origEnvMod.env,
        whatsapp: {
          ...origEnvMod.env.whatsapp,
          provider: "meta",
          phoneNumberId: "test-phone-id",
          accessToken: "test-token",
          verifyToken: "test-verify",
          appSecret: "test-secret",
          templateName: "rfq_template",
        },
      },
    }));
    const notifyFresh = await import("./whatsappNotify.service");
    const metaMod = await import("../lib/metaWhatsApp");
    CLEANUP.extraClients.push((await import("../lib/database")).prisma);
    vi.spyOn(metaMod.MetaWhatsAppClient.prototype, "isConfigured", "get").mockReturnValue(true);
    const captured: Outgoing[] = [];
    installMetaSpies(metaMod.metaWhatsApp(), captured);

    for (const send of [
      () =>
        notifyFresh.notifyQuoteReminderWhatsApp({
          vendorId,
          rfqId: rfq.id,
          vendorName: "WA Counter Test Vendor",
          rfqNumber: rfq.rfqNumber,
          craneSummary: "300T TMC at Pune",
        }),
      () =>
        notifyFresh.notifyAwardWhatsApp({
          vendorId,
          rfqId: rfq.id,
          vendorName: "WA Counter Test Vendor",
          rfqNumber: rfq.rfqNumber,
          craneLabel: "WA-CR Liebherr LTM 1300-6.2 300T",
          periodText: "30 days from Jan 15",
          amountText: "55,00,000",
        }),
      () =>
        notifyFresh.notifyRejectionWhatsApp({
          vendorId,
          rfqId: rfq.id,
          vendorName: "WA Counter Test Vendor",
          rfqNumber: rfq.rfqNumber,
          craneLabel: "WA-CR Liebherr LTM 1300-6.2 300T",
          reason: "Rate higher than other offers",
        }),
    ]) {
      // Session
      await resetConversation("IDLE", null);
      captured.length = 0;
      await send();
      expect(captured.find((o) => o.kind === "buttons")?.payload.buttons[0].id).toBe(`rfq:${rfq.id}`);
      // Template
      captured.length = 0;
      await prisma.whatsAppConversation.update({
        where: { phone: PHONE },
        data: { lastInboundAt: new Date(Date.now() - 72 * 3600 * 1000) },
      });
      await send();
      expect(captured.find((o) => o.kind === "template")?.payload.buttonParams[0].payload).toBe(`rfq:${rfq.id}`);
    }
    vi.doUnmock("../config/env");
    vi.resetModules();

    // 1) Tap rfq:<rfqId> right away -> RFQ details (no truncated crane type) + action buttons.
    await resetConversation();
    outgoing = [];
    const inviteTap = await tap(`rfq:${rfq.id}`, "View RFQ", "button");
    expectNoStale(inviteTap);
    expect(allText(inviteTap)).toContain(rfq.rfqNumber);
    expect(allText(inviteTap)).not.toContain("Liebherr L.");
    const idsNow = actionIds(inviteTap);
    expect(idsNow).toContain(`rfq_action:${rfq.id}:quote`);

    // 2) Tap rfq_action:<rfqId>:quote after 2 hours mid-task -> starts quote flow (not stale).
    await prisma.whatsAppConversation.update({
      where: { phone: PHONE },
      data: {
        state: "MY_CRANE_ACTION",
        context: { kind: "crane_action", id: "some-other-crane", menuId: "m1", expiresAt: Date.now() - 1000 },
        lastInboundAt: new Date(Date.now() - 3 * 3600 * 1000),
      },
    });
    vi.useFakeTimers({ now: new Date(Date.now() + 2 * 3600 * 1000), toFake: ["Date"] });
    outgoing = [];
    const quoteTap = await tap(`rfq_action:${rfq.id}:quote`, "Submit quotation");
    vi.useRealTimers();
    expectNoStale(quoteTap);
    expect(allText(quoteTap).length).toBeGreaterThan(0);
    expect(allText(quoteTap)).toMatch(/quote|crane|RFQ/i);
    matrixRows.push({
      button: "rfq:<rfqId> (new RFQ / reminder / award / rejection) & rfq_action:*:quote",
      condition: "Right away, after 2h, mid-task (stale crane-action state)",
      result: "Shows RFQ details & DB-valid actions; quote action starts quote flow",
      dbEffect: "No stale-session error; quote flow opens only for open RFQ",
    });

    // 3) After RFQ is awarded, old reminder / rfq_action:quote tap refuses cleanly; rfq:<rfqId> still shows details (read-only).
    await prisma.rfq.update({ where: { id: rfq.id }, data: { status: "AWARDED" } });
    await resetConversation("CHAT_FLOW", {
      contextKind: "chat",
      taskId: "some-task",
      kind: "quote",
      step: "rentalRate",
      values: {},
      expiresAt: Date.now() + 600_000,
    });
    outgoing = [];
    const oldAwardQuote = await tap(`rfq_action:${rfq.id}:quote`, "Submit quotation");
    expectNoStale(oldAwardQuote);
    expect(allText(oldAwardQuote)).toContain("already awarded");
    expect(allText(oldAwardQuote)).toContain("no longer accepting");

    outgoing = [];
    const rfqAfterAward = await tap(`rfq:${rfq.id}`, "View RFQ", "button");
    expectNoStale(rfqAfterAward);
    expect(allText(rfqAfterAward)).toContain(rfq.rfqNumber);
    expect(actionIds(rfqAfterAward)).not.toContain(`rfq_action:${rfq.id}:quote`);
    matrixRows.push({
      button: "Old rfq_action:<id>:quote after award; rfq:<id> after award",
      condition: "RFQ no longer OPEN",
      result: "Explains RFQ already awarded for quote action; View still shows read-only details",
      dbEffect: "Nothing saved",
    });

    // 4) Wrong vendor tapping rfq:<rfqId> gets not-found/not-available message, never another vendor's RFQ.
    const otherVendor2 = await prisma.vendor.findFirstOrThrow({
      where: { id: { not: vendorId }, onboardingStatus: "APPROVED" },
      select: { id: true },
    }).catch(() => null);
    if (otherVendor2) {
      const beforeOut = outgoing.length;
      await handleInboundMessage({
        providerMessageId: msgId(),
        from: "919700000099",
        timestamp: new Date(),
        kind: "interactive_button",
        text: "View RFQ",
        interactiveId: `rfq:${rfq.id}`,
        interactiveTitle: "View RFQ",
        media: [],
      } as any);
      // Phone not registered -> standard unregistered message; either way no stale text.
      expectNoStale(outgoing.slice(beforeOut));
    }
  }, 120000);

  it("summary: zero stale-button messages and all Meta payloads within limits", () => {
    expect(outgoingErrors).toEqual([]);
    expect(matrixRows.length).toBeGreaterThanOrEqual(20);
    console.log("\n=== WHATSAPP TAP MATRIX RESULTS ===");
    console.table(matrixRows);
  });
});
