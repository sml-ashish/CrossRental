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
 * Accepting an SML counter is not an award.
 *
 * The vendor's click records their side of the bargain and hands the thread
 * back to SML. Booking the crane, rejecting the rivals and emailing everyone is
 * SML's decision, taken on the thread afterwards. These tests pin both halves so
 * a future refactor cannot quietly give the award back to the vendor.
 */

const { sentMail } = vi.hoisted(() => ({
  sentMail: [] as Array<{ to: string; subject?: string }>,
}));

vi.mock("../lib/mailer", () => ({
  sendMail: vi.fn(async (mail: { to: string; subject?: string }) => {
    sentMail.push({ to: mail.to, subject: mail.subject });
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
  adminToken: string;
  salesToken: string;
  vendorTokenA: string;
}

let ctx: Ctx;

beforeEach(async () => {
  const fixtures = await seedIsolationFixtures();
  ctx = {
    a: fixtures.vendorA,
    b: fixtures.vendorB,
    adminToken: await internalToken(fixtures.adminId, INTERNAL_USERS.admin, "admin_user"),
    salesToken: await internalToken(fixtures.salesId, INTERNAL_USERS.sales, "sales_user"),
    vendorTokenA: await signInVendor(VENDOR_USERS.a),
  };
});

async function signInVendor(email: string): Promise<string> {
  const res = await call(app, "POST", "/api/auth/login", {
    body: { email, password: VENDOR_PASSWORD },
  });
  expect(res.status, `login failed: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.token as string;
}

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

async function giveLoadChart(): Promise<void> {
  await appPrisma.crane.update({
    where: { id: ctx.a.craneId },
    data: {
      loadChartFileRef: `vendors/test/cranes/${ctx.a.craneId}/chart.pdf`,
      loadChartFileName: "chart.pdf",
      loadChartMimeType: "application/pdf",
      loadChartSizeBytes: 1024,
    },
  });
}

interface ThreadRow {
  id: string;
  status: string;
  version: number;
  currentOffer: { offeredBy: string; totalQuotedValue: number } | null;
  allowedActions: string[];
}

/**
 * One RFQ, one tagged crane, one vendor quote — the shortest route to an SML
 * counter. The vendor quote arrives through the ordinary vendor endpoint so the
 * thread is created exactly as production creates it.
 */
async function quotedThread() {
  const created = await call(app, "POST", "/api/rfqs", {
    token: ctx.salesToken,
    body: {
      enquiryNo: "SP/2026/0901",
      lineNo: "10",
      craneType: "CRAWLER",
      capacityT: 100,
      quantity: 1,
      siteLocation: "Vadodara",
      siteStateCode: "GJ",
      requiredStartDate: inDays(30).toISOString(),
      durationValue: 4,
      durationUnit: "MONTHS",
      submissionDeadline: inDays(7).toISOString(),
      siteLatitude: 22.3072,
      siteLongitude: 73.1812,
    },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const rfqId = created.body.rfq.id as string;

  const sent = await call(app, "POST", `/api/rfqs/${rfqId}/send`, {
    token: ctx.salesToken,
    body: { vendorIds: [ctx.a.vendorId], craneIds: [ctx.a.craneId] },
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);

  await giveLoadChart();

  const quote = await call(app, "POST", `/api/vendor/rfqs/${rfqId}/quotations`, {
    token: ctx.vendorTokenA,
    body: {
      craneId: ctx.a.craneId,
      rentalRate: 50_000,
      rateBasis: "PER_MONTH",
      mobilisationCharges: 10_000,
      availabilityConfirmed: true,
      validityDate: inDays(14).toISOString(),
      acceptsCommercialTerms: true,
    },
  });
  expect(quote.status, JSON.stringify(quote.body)).toBe(201);

  const thread = await threadOf(rfqId);
  return { rfqId, thread };
}

async function threadOf(rfqId: string): Promise<ThreadRow> {
  const res = await call(app, "GET", `/api/rfqs/${rfqId}/threads`, {
    token: ctx.salesToken,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.threads).toHaveLength(1);
  return res.body.threads[0] as ThreadRow;
}

function counterBody(expectedVersion: number, rentalRate = 48_000) {
  return {
    expectedVersion,
    rentalRate,
    rateBasis: "PER_MONTH",
    mobilisationCharges: 10_000,
    availabilityConfirmed: true,
    validityDate: inDays(14).toISOString(),
    message: "Can you hold this rate for four months?",
    acknowledgeWarnings: true,
  };
}

async function smlCounter(threadId: string, expectedVersion: number) {
  const res = await call(app, "POST", `/api/threads/${threadId}/offers`, {
    token: ctx.salesToken,
    body: counterBody(expectedVersion),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.result as { version: number; status: string };
}

async function accept(threadId: string, token: string, expectedVersion: number) {
  return call(app, "POST", `/api/threads/${threadId}/accept`, {
    token,
    body: { expectedVersion, confirm: true },
  });
}

describe("vendor accepts an SML counter", () => {
  it("records the acceptance and leaves the award to SML", async () => {
    const { rfqId, thread } = await quotedThread();
    const counter = await smlCounter(thread.id, thread.version);
    expect(counter).toMatchObject({ status: "WAITING_FOR_VENDOR", version: thread.version + 1 });

    const accepted = await accept(thread.id, ctx.vendorTokenA, counter.version);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.result).toMatchObject({
      threadId: thread.id,
      status: "VENDOR_ACCEPTED",
      version: counter.version + 1,
    });

    // The decision is recorded on the thread, but nothing is booked and no
    // outcome is written: the quote is still live and the rivals still stand.
    const row = await appPrisma.quoteThread.findUniqueOrThrow({
      where: { id: thread.id },
      select: { status: true, version: true },
    });
    expect(row).toEqual({ status: "VENDOR_ACCEPTED", version: counter.version + 1 });

    expect(await appPrisma.reservation.count()).toBe(0);
    const quotation = await appPrisma.quotation.findFirstOrThrow({
      where: { rfqId, isLatest: true },
      select: { status: true },
    });
    expect(quotation.status).toBe("SUBMITTED");

    const rfq = await appPrisma.rfq.findUniqueOrThrow({
      where: { id: rfqId },
      select: { status: true },
    });
    expect(rfq.status).toBe("OPEN");

    const awardMails = sentMail.filter(
      (mail) =>
        mail.subject?.includes("awarded") ||
        mail.subject?.includes("Update on your quotation"),
    );
    expect(awardMails).toHaveLength(0);

    // The vendor's own audit trail names the acceptance, not an award.
    const audit = await appPrisma.auditLog.findFirstOrThrow({
      where: { entity: "quote_thread", entityId: thread.id, action: "accept_counter" },
    });
    expect(audit.actorName).toBe(VENDOR_USERS.a);

    // The vendor is now read-only; SML is the one who can move.
    const asVendor = await call(app, "GET", `/api/threads/${thread.id}`, {
      token: ctx.vendorTokenA,
    });
    expect(asVendor.status).toBe(200);
    expect(asVendor.body.thread.status).toBe("VENDOR_ACCEPTED");
    expect(asVendor.body.thread.allowedActions).toEqual([]);

    const asSml = await call(app, "GET", `/api/threads/${thread.id}`, {
      token: ctx.salesToken,
    });
    expect(asSml.body.thread.allowedActions).toContain("accept");

    // The vendor's own RFQ header says it is with SML, and counts the accepted
    // crane separately from the ones still needing the vendor's answer.
    const detail = await call(app, "GET", `/api/vendor/rfqs/${rfqId}`, {
      token: ctx.vendorTokenA,
    });
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body.response).toMatchObject({
      rollupStatus: "AWAITING_SML",
      acceptedCount: 1,
      needsMyActionCount: 0,
    });
  });

  it("refuses a second acceptance from the vendor", async () => {
    const { thread } = await quotedThread();
    const counter = await smlCounter(thread.id, thread.version);
    const accepted = await accept(thread.id, ctx.vendorTokenA, counter.version);
    expect(accepted.status).toBe(200);

    const again = await accept(thread.id, ctx.vendorTokenA, counter.version + 1);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("NOT_ALLOWED");
    expect(await appPrisma.reservation.count()).toBe(0);
  });

  it("refuses a vendor accepting a counter addressed elsewhere in the thread", async () => {
    const { thread } = await quotedThread();
    // No SML counter yet: the latest offer is the vendor's own, so there is
    // nothing for them to accept.
    const res = await accept(thread.id, ctx.vendorTokenA, thread.version);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("NOT_ALLOWED");
    expect(await appPrisma.reservation.count()).toBe(0);
  });

  it("lets SML award after the vendor accepted, booking the crane and closing the RFQ", async () => {
    const { rfqId, thread } = await quotedThread();
    const counter = await smlCounter(thread.id, thread.version);
    const accepted = await accept(thread.id, ctx.vendorTokenA, counter.version);
    expect(accepted.status).toBe(200);

    const awarded = await accept(thread.id, ctx.salesToken, accepted.body.result.version);
    expect(awarded.status, JSON.stringify(awarded.body)).toBe(200);
    expect(awarded.body.result).toMatchObject({
      awarded: true,
      partial: false,
      awardedCount: 1,
      rfqClosed: true,
    });

    const row = await appPrisma.quoteThread.findUniqueOrThrow({
      where: { id: thread.id },
      select: { status: true },
    });
    expect(row.status).toBe("AWARDED");

    const reservation = await appPrisma.reservation.findFirstOrThrow({
      where: { rfqId },
      select: { type: true, status: true },
    });
    expect(reservation).toMatchObject({ type: "BOOKED", status: "ACTIVE" });

    const quotation = await appPrisma.quotation.findFirstOrThrow({
      where: { rfqId, isLatest: true },
      select: { status: true },
    });
    expect(quotation.status).toBe("AWARDED");

    // The vendor can see the final award on the same thread.
    const detail = await call(app, "GET", `/api/threads/${thread.id}`, {
      token: ctx.vendorTokenA,
    });
    expect(detail.body.thread.status).toBe("AWARDED");
    expect(detail.body.thread.allowedActions).toEqual([]);
  });

  it("keeps an accepted counter out of the vendor's to-do count", async () => {
    const { thread } = await quotedThread();
    const counter = await smlCounter(thread.id, thread.version);
    await accept(thread.id, ctx.vendorTokenA, counter.version);

    const dashboard = await call(app, "GET", "/api/vendor/dashboard", {
      token: ctx.vendorTokenA,
    });
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.rfqs.awaitingResponseCount).toBe(0);
  });
});

describe("vendor quotes a crane SML did not tag", () => {
  async function extraCrane() {
    return appPrisma.crane.create({
      data: {
        vendorId: ctx.a.vendorId,
        serialRegistrationNo: "ISO-EXTRA-A",
        typeOfCraneCode: "CRAWLER",
        capacityT: 300,
        currentStatus: "AVAILABLE",
        currentLocation: "A Yard",
        stateCode: "GJ",
        make: "Demo",
        model: "Extra",
        yom: 2021,
        latitude: 22.5,
        longitude: 72.5,
        coordinateSource: "manual",
      },
      select: { id: true },
    });
  }

  it("creates the thread, takes the offer and shows it to both sides", async () => {
    const { rfqId } = await quotedThread();
    const extra = await extraCrane();

    const started = await call(app, "POST", `/api/rfqs/${rfqId}/threads`, {
      token: ctx.vendorTokenA,
      body: { craneId: extra.id },
    });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    expect(started.body.thread).toMatchObject({
      rfqId,
      craneId: extra.id,
      status: "WAITING_FOR_VENDOR",
      currentOffer: null,
    });
    expect(started.body.thread.allowedActions).toContain("send_quote");

    const asVendor = await call(app, "GET", `/api/rfqs/${rfqId}/threads`, {
      token: ctx.vendorTokenA,
    });
    expect(asVendor.body.threadCount).toBe(2);
    expect(asVendor.body.quotedCount).toBe(1);

    const quote = await call(app, "POST", `/api/threads/${started.body.thread.id}/offers`, {
      token: ctx.vendorTokenA,
      body: {
        action: "send_quote",
        expectedVersion: 0,
        rentalRate: 60_000,
        rateBasis: "PER_MONTH",
        mobilisationCharges: 0,
        availabilityConfirmed: true,
        validityDate: inDays(14).toISOString(),
        acknowledgeWarnings: true,
      },
    });
    expect(quote.status, JSON.stringify(quote.body)).toBe(201);
    expect(quote.body.result).toMatchObject({ status: "WAITING_FOR_SML" });

    // The extra crane is a normal thread: SML sees it beside the tagged one.
    const asSml = await call(app, "GET", `/api/rfqs/${rfqId}/threads`, {
      token: ctx.salesToken,
    });
    expect(asSml.body.threadCount).toBe(2);
    expect(asSml.body.quotedCount).toBe(2);
  });

  it("accepts a crane owned by another vendor", async () => {
    const { rfqId } = await quotedThread();

    const res = await call(app, "POST", `/api/rfqs/${rfqId}/threads`, {
      token: ctx.vendorTokenA,
      body: { craneId: ctx.b.craneId },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.thread).toMatchObject({
      rfqId,
      vendorId: ctx.a.vendorId,
      craneId: ctx.b.craneId,
      status: "WAITING_FOR_VENDOR",
    });
  });

  it("refuses a crane quote after the RFQ is awarded", async () => {
    const { rfqId, thread } = await quotedThread();
    const counter = await smlCounter(thread.id, thread.version);
    const accepted = await accept(thread.id, ctx.vendorTokenA, counter.version);
    const awarded = await accept(thread.id, ctx.salesToken, accepted.body.result.version);
    expect(awarded.status, JSON.stringify(awarded.body)).toBe(200);

    const extra = await extraCrane();
    const res = await call(app, "POST", `/api/rfqs/${rfqId}/threads`, {
      token: ctx.vendorTokenA,
      body: { craneId: extra.id },
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("RFQ_AWARDED");
  });
});
