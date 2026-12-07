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
import { dailyEquivalent } from "../services/fleetOverview.service";

/**
 * The Fleet screen (SML): the all-vendor crane list with quote counts, one
 * crane's quotations across RFQs as day rates, and the enquiries a crane has
 * fulfilled.
 *
 * Quotations are seeded straight into the database on RFQs created and sent
 * through the API: these tests are about what the fleet view reads, not about
 * the vendor's quoting journey, which has its own suite.
 *
 * All values are fabricated (brief working rule 3).
 */

vi.mock("../lib/mailer", () => ({
  sendMail: vi.fn(async () => ({ sent: true })),
}));

let app: Express;

beforeAll(async () => {
  useTestDatabase();
  const { createApp } = await import("../index");
  app = createApp();
});

beforeEach(async () => {
  await resetTestDatabase();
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
  vendorToken: string;
}

let ctx: Ctx;

beforeEach(async () => {
  const fixtures = await seedIsolationFixtures();
  const login = await call(app, "POST", "/api/auth/login", {
    body: { email: VENDOR_USERS.a, password: VENDOR_PASSWORD },
  });
  expect(login.status).toBe(200);
  ctx = {
    a: fixtures.vendorA,
    b: fixtures.vendorB,
    adminToken: await internalToken(fixtures.adminId, INTERNAL_USERS.admin, "admin_user"),
    salesToken: await internalToken(fixtures.salesId, INTERNAL_USERS.sales, "sales_user"),
    vendorToken: login.body.token as string,
  };
});

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

let rfqSeq = 0;

/** An RFQ created and sent through the API, so it is OPEN with recipients. */
async function openRfq(startInDays: number) {
  rfqSeq += 1;
  const res = await call(app, "POST", "/api/rfqs", {
    token: ctx.salesToken,
    body: {
      enquiryNo: `SP/2026/09${rfqSeq}`,
      lineNo: "10",
      craneType: "CRAWLER",
      capacityT: 250,
      quantity: 1,
      siteLocation: "Vadodara",
      siteStateCode: "GJ",
      requiredStartDate: inDays(startInDays).toISOString(),
      durationValue: 1,
      durationUnit: "MONTHS",
      submissionDeadline: inDays(5).toISOString(),
      siteLatitude: 22.3072,
      siteLongitude: 73.1812,
    },
  });
  expect(res.status, `create failed: ${JSON.stringify(res.body)}`).toBe(201);
  const rfqId = res.body.rfq.id as string;
  const sent = await call(app, "POST", `/api/rfqs/${rfqId}/send`, {
    token: ctx.salesToken,
    body: { vendorIds: [ctx.a.vendorId, ctx.b.vendorId] },
  });
  expect(sent.status, `send failed: ${JSON.stringify(sent.body)}`).toBe(200);
  return rfqId;
}

/** A submitted, latest quotation for one vendor's crane on an RFQ. */
async function seedQuote(
  rfqId: string,
  vendor: SeededVendor,
  rate: number,
  rateBasis: "PER_DAY" | "PER_MONTH" = "PER_MONTH",
) {
  const thread = await appPrisma.quoteThread.create({
    data: { rfqId, vendorId: vendor.vendorId, craneId: vendor.craneId },
    select: { id: true },
  });
  const quote = await appPrisma.quotation.create({
    data: {
      rfqId,
      vendorId: vendor.vendorId,
      craneId: vendor.craneId,
      threadId: thread.id,
      rentalRate: rate,
      rateBasis,
      mobilisationCharges: 10_000,
      totalQuotedValue: rate + 10_000,
      availabilityConfirmed: true,
      acceptsCommercialTerms: true,
    },
    select: { id: true },
  });
  return quote.id;
}

describe("fleet overview list", () => {
  it("is SML-only", async () => {
    const res = await call(app, "GET", "/api/cranes/overview", { token: ctx.vendorToken });
    expect(res.status).toBe(403);
  });

  it("lists every approved vendor's crane with its live-quote count and best total", async () => {
    const rfq1 = await openRfq(20);
    const rfq2 = await openRfq(60);
    await seedQuote(rfq1, ctx.a, 300_000);
    await seedQuote(rfq2, ctx.a, 270_000);

    const res = await call(app, "GET", "/api/cranes/overview", { token: ctx.salesToken });
    expect(res.status).toBe(200);
    const byId = new Map(
      (res.body.cranes as Array<{ id: string; stats: Record<string, unknown> }>).map((c) => [c.id, c]),
    );
    expect(byId.get(ctx.a.craneId)?.stats).toEqual({
      liveQuotes: 2,
      lowestLiveTotal: 280_000,
      awarded: 0,
      fulfilled: 0,
    });
    expect(byId.get(ctx.b.craneId)?.stats).toMatchObject({ liveQuotes: 0, lowestLiveTotal: null });
  });
});

describe("crane quotes across RFQs", () => {
  it("converts a monthly rate to a day rate on the admin's day basis", () => {
    expect(dailyEquivalent(300_000, "PER_MONTH", "CALENDAR_DAYS", null)).toBe(10_000);
    expect(dailyEquivalent(260_000, "PER_MONTH", "WORKING_DAYS_PER_MONTH", 26)).toBe(10_000);
    expect(dailyEquivalent(9_000, "PER_DAY", "CALENDAR_DAYS", null)).toBe(9_000);
  });

  it("lists every live quotation on the crane", async () => {
    const rfq1 = await openRfq(20);
    const rfq2 = await openRfq(60);
    await seedQuote(rfq1, ctx.a, 300_000);
    await seedQuote(rfq2, ctx.a, 9_000, "PER_DAY");
    await seedQuote(rfq1, ctx.b, 330_000);

    const res = await call(app, "GET", `/api/cranes/${ctx.a.craneId}/quotes`, {
      token: ctx.adminToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.quotes).toHaveLength(2);
    const daily = (res.body.quotes as Array<{ dailyRate: number }>).map((q) => q.dailyRate).sort();
    expect(daily).toEqual([10_000, 9_000].sort());
    for (const quote of res.body.quotes) {
      expect(quote).toMatchObject({ canAward: true, canMark: true, clash: null });
    }
  });

  it("awards through the existing route, then flags the overlapping RFQ as a clash", async () => {
    const rfq1 = await openRfq(20);
    const rfq2 = await openRfq(25);
    const quote1 = await seedQuote(rfq1, ctx.a, 300_000);
    await seedQuote(rfq2, ctx.a, 290_000);

    const award = await call(app, "POST", `/api/rfqs/${rfq1}/quotations/${quote1}/award`, {
      token: ctx.salesToken,
      body: {},
    });
    expect(award.status, JSON.stringify(award.body)).toBe(200);

    const res = await call(app, "GET", `/api/cranes/${ctx.a.craneId}/quotes`, {
      token: ctx.salesToken,
    });
    const byRfq = new Map(
      (res.body.quotes as Array<{ rfq: { id: string } }>).map((q) => [q.rfq.id, q]),
    );
    expect(byRfq.get(rfq1)).toMatchObject({ status: "AWARDED", canAward: false, clash: null });
    expect(byRfq.get(rfq2)).toMatchObject({ canAward: false });
    expect((byRfq.get(rfq2) as { clash: unknown }).clash).not.toBeNull();
  });

  it("rejects the crane's quotes on other RFQs for overlapping dates, with the booking as the reason", async () => {
    const booked = await openRfq(20);
    const overlapping = await openRfq(25);
    const later = await openRfq(120);
    const quote = await seedQuote(booked, ctx.a, 300_000);
    const clashing = await seedQuote(overlapping, ctx.a, 290_000);
    const free = await seedQuote(later, ctx.a, 280_000);
    const { sendMail } = await import("../lib/mailer");
    vi.mocked(sendMail).mockClear();

    const award = await call(app, "POST", `/api/rfqs/${booked}/quotations/${quote}/award`, {
      token: ctx.salesToken,
      body: {},
    });
    expect(award.status, JSON.stringify(award.body)).toBe(200);
    const bookedNumber = award.body.result?.rfqNumber ?? award.body.rfqNumber;

    const rejected = await appPrisma.quotation.findUniqueOrThrow({
      where: { id: clashing },
      select: { status: true, statusReasonText: true, thread: { select: { id: true, status: true, closedReason: true } } },
    });
    expect(rejected).toMatchObject({
      status: "REJECTED",
      thread: { status: "CLOSED", closedReason: "REJECTED_BY_SML" },
    });
    expect(rejected.statusReasonText).toContain(`was booked on ${bookedNumber}`);

    const audit = await appPrisma.auditLog.findFirst({
      where: { entity: "quote_thread", entityId: rejected.thread!.id, action: "reject" },
    });
    expect(JSON.stringify(audit?.newValue)).toContain(`was booked on ${bookedNumber}`);

    const mails = vi.mocked(sendMail).mock.calls.map(([mail]) => mail);
    expect(mails.some((mail) => /Update on your offer/.test(mail.subject) && mail.text.includes(bookedNumber))).toBe(true);

    // Dates that do not overlap the booking stay live.
    const untouched = await appPrisma.quotation.findUniqueOrThrow({ where: { id: free }, select: { status: true } });
    expect(untouched.status).toBe("SUBMITTED");
  });

  it("rejecting from the crane page closes the negotiation, emails the vendor and blocks the award", async () => {
    const rfqId = await openRfq(20);
    const quote = await seedQuote(rfqId, ctx.a, 300_000);
    const { sendMail } = await import("../lib/mailer");
    vi.mocked(sendMail).mockClear();

    const reject = await call(app, "POST", `/api/rfqs/${rfqId}/quotations/${quote}/mark`, {
      token: ctx.salesToken,
      body: { status: "REJECTED", reasonText: "Rate too high" },
    });
    expect(reject.status, JSON.stringify(reject.body)).toBe(200);

    const row = await appPrisma.quotation.findUniqueOrThrow({
      where: { id: quote },
      select: { status: true, thread: { select: { id: true, status: true, closedReason: true } } },
    });
    expect(row).toMatchObject({ status: "REJECTED", thread: { status: "CLOSED", closedReason: "REJECTED_BY_SML" } });
    const audit = await appPrisma.auditLog.findFirst({
      where: { entity: "quote_thread", entityId: row.thread!.id, action: "reject" },
    });
    expect(JSON.stringify(audit?.newValue)).toContain("Rate too high");
    const mails = vi.mocked(sendMail).mock.calls.map(([mail]) => mail);
    expect(mails.some((mail) => /Update on your offer/.test(mail.subject) && mail.text.includes("Rate too high"))).toBe(true);

    const quotes = await call(app, "GET", `/api/cranes/${ctx.a.craneId}/quotes`, { token: ctx.salesToken });
    expect(quotes.body.quotes[0]).toMatchObject({ status: "REJECTED", canAward: false, canMark: false });

    const again = await call(app, "POST", `/api/rfqs/${rfqId}/quotations/${quote}/mark`, {
      token: ctx.salesToken,
      body: { status: "REJECTED" },
    });
    expect(again.status).toBe(409);
  });

  it("offers Award / Accept & award only when the award would go through, and says why not", async () => {
    const rfqId = await openRfq(20);
    const quote = await seedQuote(rfqId, ctx.a, 300_000);
    const thread = await appPrisma.quotation.findUniqueOrThrow({ where: { id: quote }, select: { threadId: true } });
    await appPrisma.quoteThread.update({ where: { id: thread.threadId }, data: { status: "WAITING_FOR_SML" } });

    const before = await call(app, "GET", `/api/rfqs/${rfqId}/threads`, { token: ctx.salesToken });
    const live = (before.body.threads as Array<{ id: string; allowedActions: string[]; awardBlocker: string | null }>)
      .find((t) => t.id === thread.threadId)!;
    expect(live.allowedActions).toContain("accept");
    expect(live.awardBlocker).toBeNull();

    await appPrisma.crane.update({ where: { id: ctx.a.craneId }, data: { currentStatus: "UNDER_MAINTENANCE" } });

    const crane = await call(app, "GET", `/api/cranes/${ctx.a.craneId}/quotes`, { token: ctx.salesToken });
    expect(crane.body.quotes[0]).toMatchObject({ canAward: false });
    expect(crane.body.quotes[0].awardBlocker).toMatch(/under maintenance/);

    const detail = await call(app, "GET", `/api/threads/${thread.threadId}`, { token: ctx.salesToken });
    expect(detail.body.thread.awardBlocker).toMatch(/under maintenance/);

    const award = await call(app, "POST", `/api/rfqs/${rfqId}/quotations/${quote}/award`, {
      token: ctx.salesToken,
      body: {},
    });
    expect(award.status).toBe(409);
    expect(JSON.stringify(award.body)).toMatch(/under maintenance/);
  });

  /** The vendor's status editor turning Deployed on for its reserved crane. */
  function deploy() {
    return call(app, "PATCH", `/api/cranes/${ctx.a.craneId}/status-location`, {
      token: ctx.vendorToken,
      body: {
        currentStatus: "RESERVED",
        currentLocation: "A Yard",
        stateCode: "GJ",
        availableFrom: inDays(60).toISOString().slice(0, 10),
        isDeployed: true,
      },
    });
  }

  it("deploys an awarded crane to its RFQ's site", async () => {
    const rfqId = await openRfq(20);
    const quoteId = await seedQuote(rfqId, ctx.a, 300_000);
    const award = await call(app, "POST", `/api/rfqs/${rfqId}/quotations/${quoteId}/award`, {
      token: ctx.salesToken,
      body: {},
    });
    expect(award.status, JSON.stringify(award.body)).toBe(200);

    const res = await deploy();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.crane).toMatchObject({ isDeployed: true, currentLocation: "Vadodara", stateCode: "GJ" });
  });

  it("will not deploy a crane that is not booked on an RFQ", async () => {
    const res = await deploy();
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/not booked on an RFQ/);
  });

  it("is SML-only", async () => {
    const res = await call(app, "GET", `/api/cranes/${ctx.a.craneId}/quotes`, {
      token: ctx.vendorToken,
    });
    expect(res.status).toBe(403);
  });
});

describe("enquiries a crane has fulfilled", () => {
  async function seedLine(enquiryNo: string, city: string) {
    const enquiry = await appPrisma.enquiry.create({
      data: { enquiryNo, enquiryDate: new Date(), shipToCity: city, siteStateCode: "GJ" },
      select: { id: true },
    });
    return appPrisma.enquiryLineItem.create({
      data: { enquiryId: enquiry.id, lineNo: 1 },
      select: { id: true },
    });
  }

  it("lists past enquiry work only, and leaves out released bookings", async () => {
    const done = await seedLine("CR-2026-0101", "Surat");
    const now = await seedLine("CR-2026-0102", "Bharuch");
    const released = await seedLine("CR-2026-0103", "Rajkot");
    const ended = await seedLine("CR-2026-0104", "Anand");
    await appPrisma.reservation.createMany({
      data: [
        { craneId: ctx.a.craneId, type: "BOOKED", status: "COMPLETED", enquiryLineId: done.id, startDate: inDays(-90), endDate: inDays(-60) },
        { craneId: ctx.a.craneId, type: "BOOKED", status: "ACTIVE", enquiryLineId: now.id, startDate: inDays(-5), endDate: inDays(20) },
        { craneId: ctx.a.craneId, type: "BOOKED", status: "RELEASED", enquiryLineId: released.id, startDate: inDays(30), endDate: inDays(40) },
        { craneId: ctx.a.craneId, type: "BOOKED", status: "ACTIVE", enquiryLineId: ended.id, startDate: inDays(-40), endDate: inDays(-30) },
      ],
    });

    const res = await call(app, "GET", `/api/cranes/${ctx.a.craneId}/fulfilled`, {
      token: ctx.adminToken,
    });
    expect(res.status).toBe(200);
    // The ongoing booking is a future reservation now, not past work.
    expect(
      (res.body.enquiries as Array<{ enquiry: { enquiryNo: string; shipToCity: string } }>).map(
        (row) => [row.enquiry.enquiryNo, row.enquiry.shipToCity],
      ),
    ).toEqual([
      ["CR-2026-0104", "Anand"],
      ["CR-2026-0101", "Surat"],
    ]);

    const overview = await call(app, "GET", "/api/cranes/overview", { token: ctx.adminToken });
    const row = (overview.body.cranes as Array<{ id: string; stats: { fulfilled: number } }>).find(
      (c) => c.id === ctx.a.craneId,
    );
    expect(row?.stats.fulfilled).toBe(3);
  });
});

describe("a crane's future reservations", () => {
  async function seed() {
    const enquiry = await appPrisma.enquiry.create({
      data: { enquiryNo: "CR-2026-0201", enquiryDate: new Date(), shipToCity: "Bharuch", siteStateCode: "GJ" },
      select: { id: true },
    });
    const line = await appPrisma.enquiryLineItem.create({
      data: { enquiryId: enquiry.id, lineNo: 1 },
      select: { id: true },
    });
    await appPrisma.reservation.createMany({
      data: [
        { craneId: ctx.a.craneId, type: "BOOKED", status: "COMPLETED", startDate: inDays(-90), endDate: inDays(-60) },
        { craneId: ctx.a.craneId, type: "BOOKED", status: "ACTIVE", enquiryLineId: line.id, startDate: inDays(-5), endDate: inDays(20) },
        { craneId: ctx.a.craneId, type: "BLOCKED", status: "ACTIVE", startDate: inDays(200), endDate: inDays(210) },
        { craneId: ctx.a.craneId, type: "BOOKED", status: "RELEASED", startDate: inDays(30), endDate: inDays(40) },
      ],
    });
  }

  it("lists bookings and blocks from today on, soonest first, with no horizon", async () => {
    await seed();
    const res = await call(app, "GET", `/api/cranes/${ctx.a.craneId}/reservations/upcoming`, {
      token: ctx.salesToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.reservations).toMatchObject([
      { type: "BOOKED", state: "ongoing", enquiry: { enquiryNo: "CR-2026-0201", lineNo: 1 } },
      { type: "BLOCKED", state: "upcoming", enquiry: null, rfq: null },
    ]);
  });

  it("shows the vendor its own crane's reservations, without SML's enquiry", async () => {
    await seed();
    const res = await call(app, "GET", `/api/cranes/${ctx.a.craneId}/reservations/upcoming`, {
      token: ctx.vendorToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.reservations).toHaveLength(2);
    expect(res.body.reservations[0].enquiry).toBeNull();
  });

  it("does not show a vendor another vendor's crane", async () => {
    const res = await call(app, "GET", `/api/cranes/${ctx.b.craneId}/reservations/upcoming`, {
      token: ctx.vendorToken,
    });
    expect(res.status).toBe(404);
  });
});
