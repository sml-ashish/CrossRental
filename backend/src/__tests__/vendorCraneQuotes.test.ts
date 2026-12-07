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
 * The vendor's own cranes across its live RFQs: the latest offer on each crane
 * quote (its own quote or SML's counter), clash warnings, and accepting an SML
 * counter from the comparison through the existing thread route.
 *
 * Offers are seeded straight onto the threads that sending the RFQ creates:
 * these tests are about what the comparison reads, not the quoting journey.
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
  salesToken: string;
  vendorAToken: string;
  vendorBToken: string;
}

let ctx: Ctx;

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

async function vendorLogin(email: string) {
  const res = await call(app, "POST", "/api/auth/login", {
    body: { email, password: VENDOR_PASSWORD },
  });
  expect(res.status).toBe(200);
  return res.body.token as string;
}

beforeEach(async () => {
  const fixtures = await seedIsolationFixtures();
  ctx = {
    a: fixtures.vendorA,
    b: fixtures.vendorB,
    salesToken: await internalToken(fixtures.salesId, INTERNAL_USERS.sales, "sales_user"),
    vendorAToken: await vendorLogin(VENDOR_USERS.a),
    vendorBToken: await vendorLogin(VENDOR_USERS.b),
  };
});

let seq = 0;

/** An RFQ sent to vendors A and B with each one's crane tagged, so threads exist. */
async function openRfq(startInDays: number) {
  seq += 1;
  const res = await call(app, "POST", "/api/rfqs", {
    token: ctx.salesToken,
    body: {
      enquiryNo: `SP/2026/07${seq}`,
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
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const rfqId = res.body.rfq.id as string;
  const sent = await call(app, "POST", `/api/rfqs/${rfqId}/send`, {
    token: ctx.salesToken,
    body: { vendorIds: [ctx.a.vendorId, ctx.b.vendorId], craneIds: [ctx.a.craneId, ctx.b.craneId] },
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  return { rfqId, rfqNumber: res.body.rfq.rfqNumber as string };
}

async function threadFor(rfqId: string, vendor: SeededVendor) {
  return appPrisma.quoteThread.findFirstOrThrow({
    where: { rfqId, craneId: vendor.craneId },
    select: { id: true },
  });
}

/** Vendor quote (v1), optionally topped by an SML counter (v2). */
async function seedOffers(
  rfqId: string,
  vendor: SeededVendor,
  vendorRate: number,
  smlCounter?: number,
) {
  const thread = await threadFor(rfqId, vendor);
  const base = {
    rfqId,
    vendorId: vendor.vendorId,
    craneId: vendor.craneId,
    threadId: thread.id,
    rateBasis: "PER_MONTH" as const,
    availabilityConfirmed: true,
    acceptsCommercialTerms: true,
  };
  await appPrisma.quotation.create({
    data: {
      ...base,
      version: 1,
      isLatest: smlCounter === undefined,
      offeredBy: "VENDOR",
      rentalRate: vendorRate,
      totalQuotedValue: vendorRate,
    },
  });
  if (smlCounter !== undefined) {
    await appPrisma.quotation.create({
      data: {
        ...base,
        version: 2,
        isLatest: true,
        offeredBy: "SML",
        rentalRate: smlCounter,
        totalQuotedValue: smlCounter,
      },
    });
  }
  await appPrisma.quoteThread.update({
    where: { id: thread.id },
    data: { status: smlCounter === undefined ? "WAITING_FOR_SML" : "WAITING_FOR_VENDOR" },
  });
  return thread.id;
}

async function overview(token = ctx.vendorAToken) {
  const res = await call(app, "GET", "/api/vendor/crane-quotes", { token });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.cranes as Array<{
    crane: { id: string };
    quotes: Array<{
      threadId: string;
      threadVersion: number;
      status: string;
      canAccept: boolean;
      acceptBlockedReason: string | null;
      rfq: { id: string; rfqNumber: string };
      latest: { offeredBy: string; rentalRate: number; dailyRate: number };
      clashes: { booked: { type: string } | null; overlapsWith: string[]; acceptedOverlap: string | null };
    }>;
  }>;
}

describe("vendor crane quotes comparison", () => {
  it("shows the latest offer per RFQ for the vendor's own crane, whoever made it", async () => {
    const r1 = await openRfq(20);
    const r2 = await openRfq(120);
    await seedOffers(r1.rfqId, ctx.a, 300_000);
    await seedOffers(r2.rfqId, ctx.a, 330_000, 310_000);

    const cranes = await overview();
    expect(cranes).toHaveLength(1);
    expect(cranes[0]!.crane.id).toBe(ctx.a.craneId);
    const byRfq = new Map(cranes[0]!.quotes.map((q) => [q.rfq.id, q]));
    expect(byRfq.get(r1.rfqId)).toMatchObject({
      status: "WAITING_FOR_SML",
      canAccept: false,
      latest: { offeredBy: "VENDOR", rentalRate: 300_000, dailyRate: 10_000 },
    });
    expect(byRfq.get(r2.rfqId)).toMatchObject({
      status: "WAITING_FOR_VENDOR",
      canAccept: true,
      latest: { offeredBy: "SML", rentalRate: 310_000 },
    });
    // Far-apart RFQs: no clash.
    expect(byRfq.get(r1.rfqId)!.clashes).toEqual({ booked: null, overlapsWith: [], acceptedOverlap: null });
  });

  it("never shows another vendor's offers", async () => {
    const r1 = await openRfq(20);
    await seedOffers(r1.rfqId, ctx.a, 300_000);
    await seedOffers(r1.rfqId, ctx.b, 250_000);

    const forB = await overview(ctx.vendorBToken);
    expect(forB).toHaveLength(1);
    expect(forB[0]!.crane.id).toBe(ctx.b.craneId);
    expect(forB[0]!.quotes[0]!.latest.rentalRate).toBe(250_000);
  });

  it("flags RFQs that need the crane on overlapping dates, and an existing booking", async () => {
    const r1 = await openRfq(20);
    const r2 = await openRfq(30);
    await seedOffers(r1.rfqId, ctx.a, 300_000);
    await seedOffers(r2.rfqId, ctx.a, 320_000);
    await appPrisma.reservation.create({
      data: {
        craneId: ctx.a.craneId,
        type: "BOOKED",
        status: "ACTIVE",
        startDate: inDays(22),
        endDate: inDays(24),
      },
    });

    const quotes = (await overview())[0]!.quotes;
    const q1 = quotes.find((q) => q.rfq.id === r1.rfqId)!;
    expect(q1.clashes.overlapsWith).toEqual([r2.rfqNumber]);
    expect(q1.clashes.booked).not.toBeNull();
  });

  it("accepts an SML counter from the comparison through the thread route", async () => {
    const r1 = await openRfq(20);
    await seedOffers(r1.rfqId, ctx.a, 330_000, 310_000);
    const before = (await overview())[0]!.quotes[0]!;

    const accepted = await call(app, "POST", `/api/threads/${before.threadId}/accept`, {
      token: ctx.vendorAToken,
      body: { expectedVersion: before.threadVersion },
    });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);

    const after = (await overview())[0]!.quotes[0]!;
    expect(after).toMatchObject({ status: "VENDOR_ACCEPTED", canAccept: false });
  });

  it("lets the vendor accept overlapping counters, since only an award reserves the crane", async () => {
    const r1 = await openRfq(20);
    const r2 = await openRfq(30);
    await seedOffers(r1.rfqId, ctx.a, 330_000, 310_000);
    await seedOffers(r2.rfqId, ctx.a, 340_000, 320_000);
    const first = (await overview())[0]!.quotes.find((q) => q.rfq.id === r1.rfqId)!;
    const accepted = await call(app, "POST", `/api/threads/${first.threadId}/accept`, {
      token: ctx.vendorAToken,
      body: { expectedVersion: first.threadVersion },
    });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);

    const second = (await overview())[0]!.quotes.find((q) => q.rfq.id === r2.rfqId)!;
    expect(second.status).toBe("WAITING_FOR_VENDOR");
    expect(second.canAccept).toBe(true);
    expect(second.acceptBlockedReason).toBeNull();
    // Still pointed out, so the vendor knows both cannot be awarded.
    expect(second.clashes.acceptedOverlap).toBe(r1.rfqNumber);

    const alsoAccepted = await call(app, "POST", `/api/threads/${second.threadId}/accept`, {
      token: ctx.vendorAToken,
      body: { expectedVersion: second.threadVersion },
    });
    expect(alsoAccepted.status, JSON.stringify(alsoAccepted.body)).toBe(200);
  });

  it("will not accept a counter while the crane is blocked on those dates", async () => {
    const r1 = await openRfq(20);
    await seedOffers(r1.rfqId, ctx.a, 330_000, 310_000);
    await appPrisma.reservation.create({
      data: { craneId: ctx.a.craneId, type: "BLOCKED", status: "ACTIVE", startDate: inDays(22), endDate: inDays(24) },
    });

    const quote = (await overview())[0]!.quotes[0]!;
    expect(quote.canAccept).toBe(false);
    expect(quote.clashes.booked?.type).toBe("BLOCKED");
    expect(quote.acceptBlockedReason).toMatch(/blocked/);

    const refused = await call(app, "POST", `/api/threads/${quote.threadId}/accept`, {
      token: ctx.vendorAToken,
      body: { expectedVersion: quote.threadVersion },
    });
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
  });

  it("leaves out cranes with no offer yet and closed or awarded quotes", async () => {
    const r1 = await openRfq(20);
    const r2 = await openRfq(120);
    // r1: thread exists (tagged) but no offer. r2: offer, then closed.
    const closed = await seedOffers(r2.rfqId, ctx.a, 300_000);
    await appPrisma.quoteThread.update({ where: { id: closed }, data: { status: "CLOSED" } });
    expect(r1.rfqId).toBeTruthy();
    expect(await overview()).toEqual([]);
  });

  it("counts Available cranes within 50 t on the RFQ list, free for the whole hire period", async () => {
    const extra = (capacityT: number, currentStatus: "AVAILABLE" | "RESERVED", serial: string) =>
      appPrisma.crane.create({
        data: {
          vendorId: ctx.a.vendorId,
          serialRegistrationNo: serial,
          typeOfCraneCode: "CRAWLER",
          capacityT,
          currentStatus,
          availableFrom: currentStatus === "RESERVED" ? inDays(400) : null,
          currentLocation: "A Yard",
          stateCode: "GJ",
          make: "Demo",
          model: "Model-X",
          yom: 2022,
        },
        select: { id: true },
      });
    const near = await extra(300, "AVAILABLE", "FIT-300"); // within 50 t of 250
    await extra(400, "AVAILABLE", "FIT-400"); // too big
    await extra(250, "RESERVED", "FIT-RES"); // not Available

    const rfq = await openRfq(20); // 250 t crawler, one month
    const day = (offset: number) => new Date(Date.UTC(
      inDays(20).getUTCFullYear(), inDays(20).getUTCMonth(), inDays(20).getUTCDate() + offset,
    ));
    const row = async () => {
      const res = await call(app, "GET", "/api/vendor/rfqs", { token: ctx.vendorAToken });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body.rfqs as Array<{ rfqId: string; matchingCranes: Record<string, unknown> }>).find(
        (r) => r.rfqId === rfq.rfqId,
      )!.matchingCranes;
    };

    // Booked in the middle of the hire, not on the start date: no longer free.
    await appPrisma.reservation.create({
      data: { craneId: ctx.a.craneId, type: "BOOKED", status: "ACTIVE", startDate: day(10), endDate: day(12) },
    });
    expect(await row()).toEqual({ fit: 2, freeForPeriod: 1, nextFreeDate: null });

    // Both fitting cranes held part-way: the earliest whole-period start is reported.
    await appPrisma.reservation.create({
      data: { craneId: near.id, type: "BLOCKED", status: "ACTIVE", startDate: day(5), endDate: day(6) },
    });
    expect(await row()).toEqual({ fit: 2, freeForPeriod: 0, nextFreeDate: day(7).toISOString().slice(0, 10) });
  });

  it("is for vendors only", async () => {
    const res = await call(app, "GET", "/api/vendor/crane-quotes", { token: ctx.salesToken });
    expect(res.status).toBe(403);
  });
});
