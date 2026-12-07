import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Express } from "express";
import {
  appPrisma,
  call,
  clearTestUploads,
  disconnectTestDatabases,
  internalToken,
  resetTestDatabase,
  seedIsolationFixtures,
  useTestDatabase,
  type SeededVendor,
} from "./harness";
import { INTERNAL_USERS, VENDOR_PASSWORD, VENDOR_USERS } from "./fixtures";

/**
 * Find cranes on a line that already has an RFQ (one RFQ per line).
 *
 * Instead of raising a second RFQ, Find cranes reads what the line's RFQ already
 * covers and sends the new cranes to that RFQ: a new vendor joins it, a vendor
 * already on it gets the new crane tagged next to its earlier ones (and is
 * emailed again), and a crane already asked is reported, not asked twice.
 *
 * All values are fabricated (brief working rule 3).
 */

const { sentMail } = vi.hoisted(() => ({
  sentMail: [] as Array<{ to: string; subject: string; text: string }>,
}));

vi.mock("../lib/mailer", () => ({
  sendMail: vi.fn(async (mail: { to: string; subject: string; text: string }) => {
    sentMail.push({ to: mail.to, subject: mail.subject, text: mail.text });
    return { sent: true };
  }),
}));

let app: Express;

beforeAll(async () => {
  useTestDatabase();
  const { createApp } = await import("../index");
  app = createApp();
});

beforeEach(async () => {
  await resetTestDatabase();
  sentMail.length = 0;
});

afterAll(async () => {
  await disconnectTestDatabases();
  await clearTestUploads();
});

interface Ctx {
  a: SeededVendor;
  b: SeededVendor;
  /** A second crane of vendor A, to add next to its first. */
  a2CraneId: string;
  salesToken: string;
  vendorToken: string;
  lineId: string;
}

let ctx: Ctx;

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

beforeEach(async () => {
  const fixtures = await seedIsolationFixtures();
  const a2 = await appPrisma.crane.create({
    data: {
      vendorId: fixtures.vendorA.vendorId,
      serialRegistrationNo: "DEMO-A2-0001",
      typeOfCraneCode: "CRAWLER",
      capacityT: 250,
      currentStatus: "AVAILABLE",
      currentLocation: "a Yard 2",
      stateCode: "GJ",
      make: "Demo",
      model: "Model-a2",
      yom: 2021,
      latitude: 22.6,
      longitude: 72.6,
      coordinateSource: "manual",
    },
    select: { id: true },
  });
  const enquiry = await appPrisma.enquiry.create({
    data: {
      enquiryNo: "CR-2026-0500",
      enquiryDate: new Date(),
      shipToCity: "Vadodara",
      siteStateCode: "GJ",
    },
    select: { id: true },
  });
  const line = await appPrisma.enquiryLineItem.create({
    data: { enquiryId: enquiry.id, lineNo: 1, craneTypeCode: "CRAWLER", capacityT: 250 },
    select: { id: true },
  });
  const login = await call(app, "POST", "/api/auth/login", {
    body: { email: VENDOR_USERS.a, password: VENDOR_PASSWORD },
  });
  ctx = {
    a: fixtures.vendorA,
    b: fixtures.vendorB,
    a2CraneId: a2.id,
    salesToken: await internalToken(fixtures.salesId, INTERNAL_USERS.sales, "sales_user"),
    vendorToken: login.body.token as string,
    lineId: line.id,
  };
});

function rfqBody() {
  return {
    enquiryLineId: ctx.lineId,
    craneType: "CRAWLER",
    capacityT: 250,
    quantity: 1,
    siteLocation: "Vadodara",
    siteStateCode: "GJ",
    requiredStartDate: inDays(30).toISOString(),
    durationValue: 1,
    durationUnit: "MONTHS",
    submissionDeadline: inDays(7).toISOString(),
    siteLatitude: 22.3072,
    siteLongitude: 73.1812,
  };
}

async function raiseLineRfq(): Promise<{ id: string; rfqNumber: string }> {
  const res = await call(app, "POST", "/api/rfqs", { token: ctx.salesToken, body: rfqBody() });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.rfq;
}

async function send(rfqId: string, vendorIds: string[], craneIds?: string[]) {
  const res = await call(app, "POST", `/api/rfqs/${rfqId}/send`, {
    token: ctx.salesToken,
    body: { vendorIds, channels: ["EMAIL"], ...(craneIds ? { craneIds } : {}) },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function coverage() {
  const res = await call(app, "GET", `/api/enquiries/lines/${ctx.lineId}/rfq-coverage`, {
    token: ctx.salesToken,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.coverage as {
    rfq: { id: string; rfqNumber: string; status: string } | null;
    recipients: Array<{ vendorId: string; taggedCraneIds: string[]; lastRemindedAt: string | null }>;
    cranes: Array<{ craneId: string; vendorId: string; state: string }>;
  };
}

function stateOf(cov: Awaited<ReturnType<typeof coverage>>, craneId: string) {
  return cov.cranes.find((crane) => crane.craneId === craneId)?.state ?? null;
}

describe("line RFQ coverage (Find cranes)", () => {
  it("reports no RFQ for a line that has none", async () => {
    expect(await coverage()).toEqual({ rfq: null, recipients: [], cranes: [] });
  });

  it("is internal only", async () => {
    const res = await call(app, "GET", `/api/enquiries/lines/${ctx.lineId}/rfq-coverage`, {
      token: ctx.vendorToken,
    });
    expect(res.status).toBe(403);
  });

  it("still refuses a second RFQ on the line, which is why Find cranes adds to the first", async () => {
    await raiseLineRfq();
    const res = await call(app, "POST", "/api/rfqs", { token: ctx.salesToken, body: rfqBody() });
    expect(res.status).toBe(409);
  });

  it("lists the line's RFQ, its vendors and the cranes already asked", async () => {
    const rfq = await raiseLineRfq();
    await send(rfq.id, [ctx.a.vendorId], [ctx.a.craneId]);

    const cov = await coverage();
    expect(cov.rfq).toMatchObject({ id: rfq.id, rfqNumber: rfq.rfqNumber, status: "OPEN" });
    expect(cov.recipients).toEqual([
      { vendorId: ctx.a.vendorId, taggedCraneIds: [ctx.a.craneId], lastRemindedAt: null },
    ]);
    expect(stateOf(cov, ctx.a.craneId)).toBe("asked");
    expect(stateOf(cov, ctx.a2CraneId)).toBeNull();
  });

  it("adds a new vendor and tags a new crane next to an invited vendor's earlier one, emailing both", async () => {
    const rfq = await raiseLineRfq();
    await send(rfq.id, [ctx.a.vendorId], [ctx.a.craneId]);
    sentMail.length = 0;

    // What the dialog sends: only vendors with something new, only the new cranes.
    await send(rfq.id, [ctx.a.vendorId, ctx.b.vendorId], [ctx.a2CraneId, ctx.b.craneId]);

    const cov = await coverage();
    const a = cov.recipients.find((r) => r.vendorId === ctx.a.vendorId);
    expect(a?.taggedCraneIds.sort()).toEqual([ctx.a.craneId, ctx.a2CraneId].sort());
    expect(cov.recipients.find((r) => r.vendorId === ctx.b.vendorId)?.taggedCraneIds).toEqual([
      ctx.b.craneId,
    ]);
    for (const craneId of [ctx.a.craneId, ctx.a2CraneId, ctx.b.craneId]) {
      expect(stateOf(cov, craneId)).toBe("asked");
    }

    // One quote thread per (vendor, crane): the new crane is quotable right away.
    const threads = await appPrisma.quoteThread.findMany({
      where: { rfqId: rfq.id },
      select: { craneId: true },
    });
    expect(threads.map((t) => t.craneId).sort()).toEqual(
      [ctx.a.craneId, ctx.a2CraneId, ctx.b.craneId].sort(),
    );

    // Both vendors heard about it; still one RFQ on the line.
    expect(new Set(sentMail.map((mail) => mail.to)).size).toBe(2);
    expect(await appPrisma.rfq.count({ where: { enquiryLineId: ctx.lineId } })).toBe(1);
  });

  it("marks a crane quoted once its vendor has made an offer, and awarded once won", async () => {
    const rfq = await raiseLineRfq();
    await send(rfq.id, [ctx.a.vendorId, ctx.b.vendorId], [ctx.a.craneId, ctx.b.craneId]);
    const thread = await appPrisma.quoteThread.findFirstOrThrow({
      where: { rfqId: rfq.id, craneId: ctx.a.craneId },
      select: { id: true },
    });
    await appPrisma.quotation.create({
      data: {
        rfqId: rfq.id,
        vendorId: ctx.a.vendorId,
        craneId: ctx.a.craneId,
        threadId: thread.id,
        rentalRate: 300_000,
        rateBasis: "PER_MONTH",
        totalQuotedValue: 300_000,
        availabilityConfirmed: true,
        acceptsCommercialTerms: true,
      },
    });

    let cov = await coverage();
    expect(stateOf(cov, ctx.a.craneId)).toBe("quoted");
    expect(stateOf(cov, ctx.b.craneId)).toBe("asked");

    await appPrisma.quoteThread.update({ where: { id: thread.id }, data: { status: "AWARDED" } });
    cov = await coverage();
    expect(stateOf(cov, ctx.a.craneId)).toBe("awarded");
  });

  it("ignores a cancelled RFQ, so a replacement can be raised", async () => {
    const rfq = await raiseLineRfq();
    const cancel = await call(app, "POST", `/api/rfqs/${rfq.id}/cancel`, {
      token: ctx.salesToken,
      body: { reason: "Customer changed the requirement" },
    });
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    expect((await coverage()).rfq).toBeNull();
  });
});

describe("reminding a vendor about cranes it has not quoted (Find cranes and the RFQ page)", () => {
  function remind(rfqId: string, vendorId: string, token = ctx.salesToken) {
    return call(app, "POST", `/api/rfqs/${rfqId}/vendors/${vendorId}/remind`, { token });
  }

  async function quote(rfqId: string, vendorId: string, craneId: string) {
    const thread = await appPrisma.quoteThread.findFirstOrThrow({
      where: { rfqId, craneId },
      select: { id: true },
    });
    await appPrisma.quotation.create({
      data: {
        rfqId,
        vendorId,
        craneId,
        threadId: thread.id,
        rentalRate: 300_000,
        rateBasis: "PER_MONTH",
        totalQuotedValue: 300_000,
        availabilityConfirmed: true,
        acceptsCommercialTerms: true,
      },
    });
    return thread.id;
  }

  it("emails the vendor about only the cranes still awaiting its quote, and records it", async () => {
    const rfq = await raiseLineRfq();
    await send(rfq.id, [ctx.a.vendorId], [ctx.a.craneId, ctx.a2CraneId]);
    await quote(rfq.id, ctx.a.vendorId, ctx.a.craneId);
    sentMail.length = 0;

    const res = await remind(rfq.id, ctx.a.vendorId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).toMatchObject({ sent: true, craneIds: [ctx.a2CraneId] });

    expect(sentMail.length).toBeGreaterThan(0);
    const mail = sentMail[0]!;
    expect(mail.subject).toBe(`[${rfq.rfqNumber}] Reminder — quote awaited`);
    expect(mail.text).toContain("DEMO-A2-0001");
    expect(mail.text).not.toContain("{{");
    expect(await appPrisma.emailLog.count({ where: { template: "rfq_quote_reminder" } })).toBe(
      sentMail.length,
    );

    const audit = await appPrisma.auditLog.findFirstOrThrow({
      where: { entity: "rfq", entityId: rfq.id, action: "remind" },
    });
    expect(audit.newValue).toMatchObject({ vendorId: ctx.a.vendorId, sent: true });

    const cov = await coverage();
    expect(cov.recipients[0]?.lastRemindedAt).not.toBeNull();
  });

  it("refuses a second reminder to the same vendor within 24 hours, but not to another vendor", async () => {
    const rfq = await raiseLineRfq();
    await send(rfq.id, [ctx.a.vendorId, ctx.b.vendorId], [ctx.a.craneId, ctx.b.craneId]);
    expect((await remind(rfq.id, ctx.a.vendorId)).status).toBe(200);

    const again = await remind(rfq.id, ctx.a.vendorId);
    expect(again.status).toBe(409);
    expect(JSON.stringify(again.body)).toContain("remind it again after");
    expect((await remind(rfq.id, ctx.b.vendorId)).status).toBe(200);
  });

  it("has nothing to remind about once every crane is quoted, and marks a closed one closed", async () => {
    const rfq = await raiseLineRfq();
    await send(rfq.id, [ctx.a.vendorId], [ctx.a.craneId, ctx.a2CraneId]);
    await quote(rfq.id, ctx.a.vendorId, ctx.a.craneId);
    await appPrisma.quoteThread.updateMany({
      where: { rfqId: rfq.id, craneId: ctx.a2CraneId },
      data: { status: "CLOSED" },
    });

    expect(stateOf(await coverage(), ctx.a2CraneId)).toBe("closed");
    const res = await remind(rfq.id, ctx.a.vendorId);
    expect(res.status).toBe(409);
    expect(sentMail.filter((m) => m.subject.includes("Reminder"))).toHaveLength(0);
  });

  it("only reminds on a Draft or Open RFQ, only vendors on it, and only for SML", async () => {
    const rfq = await raiseLineRfq();
    await send(rfq.id, [ctx.a.vendorId], [ctx.a.craneId]);

    expect((await remind(rfq.id, ctx.b.vendorId)).status).toBe(404);
    expect((await remind(rfq.id, ctx.a.vendorId, ctx.vendorToken)).status).toBe(403);

    await appPrisma.rfq.update({ where: { id: rfq.id }, data: { status: "AWARDED" } });
    expect((await remind(rfq.id, ctx.a.vendorId)).status).toBe(409);
  });
});
