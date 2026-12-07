import "dotenv/config";
import { Prisma } from "../generated/prisma/client";
import { prisma } from "./database";

/**
 * Demo data for the vendor quote comparison on My fleet (local testing only).
 *
 *   npx ts-node -T src/lib/seedVendorQuotesDemo.ts           # add / refresh
 *   npx ts-node -T src/lib/seedVendorQuotesDemo.ts --remove  # take it out
 *
 * Gives Eastern Lifters (demo), vendor5@example.com, two cranes quoted on
 * several Open RFQs: SML counters to accept, an accepted counter, two RFQs
 * needing a crane on overlapping dates, and a blocked period. Writes straight
 * to the database, so no email is sent. Every run first deletes what an
 * earlier run added (RFQ-2026-0901..0904 and the one blocked period) and
 * touches nothing else.
 */

const VENDOR_NAME = "Eastern Lifters (demo)";
const RFQ_NUMBERS = ["RFQ-2026-0901", "RFQ-2026-0902", "RFQ-2026-0903", "RFQ-2026-0904"];
const BLOCK = { serial: "DEMO-EL-0112", start: new Date("2027-02-20"), end: new Date("2027-02-28") };

async function remove() {
  const rfqs = await prisma.rfq.findMany({
    where: { rfqNumber: { in: RFQ_NUMBERS } },
    select: { id: true },
  });
  const ids = rfqs.map((r) => r.id);
  await prisma.quotation.deleteMany({ where: { rfqId: { in: ids } } });
  await prisma.quoteThread.deleteMany({ where: { rfqId: { in: ids } } });
  await prisma.rfqVendorRecipient.deleteMany({ where: { rfqId: { in: ids } } });
  await prisma.auditLog.deleteMany({ where: { entity: "rfq", entityId: { in: ids } } });
  await prisma.rfq.deleteMany({ where: { id: { in: ids } } });
  await prisma.reservation.deleteMany({
    where: {
      crane: { serialRegistrationNo: BLOCK.serial },
      type: "BLOCKED",
      startDate: BLOCK.start,
      endDate: BLOCK.end,
    },
  });
}

interface Offer {
  by: "VENDOR" | "SML";
  rate: number;
}

async function main() {
  await remove();
  if (process.argv.includes("--remove")) {
    console.log("Removed the vendor quotes demo data.");
    return;
  }

  const vendor = await prisma.vendor.findFirstOrThrow({
    where: { name: VENDOR_NAME },
    select: { id: true, users: { where: { role: "vendor_user" }, select: { email: true } } },
  });
  const cranes = Object.fromEntries(
    (
      await prisma.crane.findMany({
        where: { vendorId: vendor.id, serialRegistrationNo: { in: ["DEMO-EL-0104", "DEMO-EL-0112", "DEMO-EL-0101"] } },
        select: { id: true, serialRegistrationNo: true },
      })
    ).map((c) => [c.serialRegistrationNo, c.id]),
  ) as Record<string, string>;

  // Every demo RFQ copies RFQ-2026-0006's requirement and terms, so all
  // required fields are real, then gets its own number, site and dates.
  const template = await prisma.rfq.findUniqueOrThrow({ where: { rfqNumber: "RFQ-2026-0006" } });
  const {
    id: _id,
    rfqNumber: _n,
    enquiryLineId: _l,
    createdAt: _c,
    updatedAt: _u,
    cancelledAt: _ca,
    cancelReason: _cr,
    commercialTermsExtra,
    ...base
  } = template;

  async function rfq(
    rfqNumber: string,
    site: string,
    // Each site's own state: the copied template's state (Maharashtra) would
    // print "Jamnagar, Maharashtra".
    siteStateCode: string,
    start: string,
    durationValue: number,
    durationUnit: "DAYS" | "MONTHS",
    quotes: Array<{ serial: string; offers: Offer[]; accepted?: boolean }>,
  ) {
    const created = await prisma.rfq.create({
      data: {
        ...base,
        commercialTermsExtra: commercialTermsExtra ?? Prisma.JsonNull,
        rfqNumber,
        enquiryLineId: null,
        enquiryNo: "DEMO-QUOTES",
        lineNo: rfqNumber.slice(-2),
        siteLocation: site,
        siteStateCode,
        requiredStartDate: new Date(start),
        startDateTbc: false,
        durationValue,
        durationUnit,
        status: "OPEN",
        sentAt: new Date(),
      },
      select: { id: true },
    });
    await prisma.rfqVendorRecipient.create({
      data: {
        rfqId: created.id,
        vendorId: vendor.id,
        emails: vendor.users.map((u) => u.email),
        whatsappPhones: [],
        candidateSnapshot: { cranes: quotes.map((q) => ({ craneId: cranes[q.serial] })) },
      },
    });

    for (const quote of quotes) {
      const craneId = cranes[quote.serial]!;
      const last = quote.offers[quote.offers.length - 1]!;
      const thread = await prisma.quoteThread.create({
        data: {
          rfqId: created.id,
          vendorId: vendor.id,
          craneId,
          version: quote.offers.length + (quote.accepted ? 1 : 0),
          status: quote.accepted
            ? "VENDOR_ACCEPTED"
            : last.by === "SML"
              ? "WAITING_FOR_VENDOR"
              : "WAITING_FOR_SML",
        },
        select: { id: true },
      });
      const periods = durationValue;
      const basis = durationUnit === "DAYS" ? "PER_DAY" : "PER_MONTH";
      for (const [index, offer] of quote.offers.entries()) {
        await prisma.quotation.create({
          data: {
            rfqId: created.id,
            vendorId: vendor.id,
            craneId,
            threadId: thread.id,
            version: index + 1,
            isLatest: index === quote.offers.length - 1,
            offeredBy: offer.by,
            rentalRate: offer.rate,
            rateBasis: basis,
            mobilisationCharges: 75_000,
            demobilisationCharges: 75_000,
            totalQuotedValue: offer.rate * periods + 150_000,
            availabilityConfirmed: true,
            acceptsCommercialTerms: true,
            submittedAt: new Date(Date.now() - (quote.offers.length - index) * 86_400_000),
          },
        });
      }
    }
  }

  // DEMO-EL-0104 (400 t): three RFQs; 0901 and 0902 overlap.
  // DEMO-EL-0112 (450 t): two RFQs; 0903 hits a blocked period and overlaps 0901.
  // DEMO-EL-0101 (600 t): one RFQ, no clash.
  await rfq("RFQ-2026-0901", "Jamnagar", "GJ", "2027-01-11", 2, "MONTHS", [
    { serial: "DEMO-EL-0104", offers: [{ by: "VENDOR", rate: 950_000 }] },
    { serial: "DEMO-EL-0112", offers: [{ by: "VENDOR", rate: 1_100_000 }, { by: "SML", rate: 1_020_000 }] },
  ]);
  await rfq("RFQ-2026-0902", "Dahej", "GJ", "2027-02-01", 45, "DAYS", [
    { serial: "DEMO-EL-0104", offers: [{ by: "VENDOR", rate: 34_000 }, { by: "SML", rate: 31_500 }] },
  ]);
  await rfq("RFQ-2026-0903", "Mundra", "GJ", "2027-02-15", 1, "MONTHS", [
    {
      serial: "DEMO-EL-0112",
      offers: [{ by: "VENDOR", rate: 1_050_000 }, { by: "SML", rate: 1_000_000 }],
      accepted: true,
    },
  ]);
  await rfq("RFQ-2026-0904", "Kakinada", "AP", "2027-05-03", 3, "MONTHS", [
    { serial: "DEMO-EL-0104", offers: [{ by: "VENDOR", rate: 980_000 }] },
    { serial: "DEMO-EL-0101", offers: [{ by: "VENDOR", rate: 1_450_000 }] },
  ]);

  await prisma.reservation.create({
    data: {
      craneId: cranes[BLOCK.serial]!,
      type: "BLOCKED",
      status: "ACTIVE",
      startDate: BLOCK.start,
      endDate: BLOCK.end,
    },
  });

  console.log(`Added the vendor quotes demo data. Sign in as ${vendor.users.map((u) => u.email).join(", ")}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
