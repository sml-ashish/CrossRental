import { describe, expect, it } from "vitest";
import { formatRfqDetails, formatRfqListRow, type FormattableRfq } from "./whatsappFormat.service";

const RFQ: FormattableRfq = {
  rfqNumber: "RFQ-2026-0001",
  craneType: "CC",
  craneTypeRef: { name: "CC" },
  capacityT: "300.00",
  quantity: 1,
  siteLocation: "pune",
  siteStateCode: "MH",
  siteState: { name: "Maharashtra" },
  sitePincode: "411001",
  requiredStartDate: new Date("2026-12-21T00:00:00.000Z"),
  startDateTbc: false,
  durationValue: "90.00",
  durationUnit: "DAYS",
  includedLineFields: [
    "liftLoadT",
    "liftHeightM",
    "otCharges",
    "dieselScope",
    "workingHoursShift",
    "insuranceTerms",
  ],
  liftLoadT: "20.00",
  liftHeightM: "12.50",
  otCharges: "Double OT after 8 hrs",
  dieselScope: "SML to supply diesel",
  workingHoursShift: "8 hrs per shift",
  insuranceTerms: "Comprehensive",
  // Present on the row but NOT selected by SML — must not appear in WhatsApp.
  applicationDescription: "Internal-only application text",
  supportCrane: "Internal-only support crane",
  paymentTerms: "45 days from invoice",
  mobilisationTerms: "Mob and demob billed separately",
  smlContactName: "SML Desk",
  smlContactMobile: "+91 98220 00000",
  commercialTermsExtra: { additionalManpowerScope: "Internal-only manpower" },
};

describe("WhatsApp RFQ list and requirement formatting", () => {
  it("formats a vendor-friendly list row with code, capacity, site, friendly date and duration", () => {
    const row = formatRfqListRow(RFQ, 1);
    expect(row.title).toBe("RFQ-2026-0001");
    expect(row.description).toBe("CC · 300T · 21 Dec 2026 · 90 days · Pune, Maharashtra");
    expect(row.description.length).toBeLessThanOrEqual(72);
    expect(row.title.length).toBeLessThanOrEqual(24);
    expect(row.textLine).toBe(`1. RFQ-2026-0001 · ${row.description}`);
  });

  it("uses Date TBC when the start date is not fixed and clips long rows to 72 chars", () => {
    const long = {
      ...RFQ,
      startDateTbc: true,
      siteLocation: "A very long industrial site name in a distant district",
      siteState: { name: "Maharashtra" },
    };
    const row = formatRfqListRow(long, 3);
    expect(row.description).toContain("Date TBC");
    expect(row.description.length).toBeLessThanOrEqual(72);
    expect(row.description).not.toMatch(/·\s*$/);
  });

  it("shows core facts, shared line fields, vendor terms and contact — but never unshared fields", () => {
    const details = formatRfqDetails(RFQ);
    expect(details).toContain("RFQ: RFQ-2026-0001");
    expect(details).toContain("Crane: CC · 300 T · Qty 1");
    expect(details).toContain("Site: Pune, Maharashtra · 411001");
    expect(details).toContain("Start: 21 Dec 2026");
    expect(details).toContain("Duration: 90 days");
    expect(details).toContain("Weight to lift: 20 T");
    expect(details).toContain("Lift height: 12.5 m");
    expect(details).toContain("OT charges: Double OT after 8 hrs");
    expect(details).toContain("Diesel scope: SML to supply diesel");
    expect(details).toContain("Working hours / shift: 8 hrs per shift");
    expect(details).toContain("Insurance: Comprehensive");
    expect(details).toContain("Payment terms: 45 days from invoice");
    expect(details).toContain("Mobilisation terms: Mob and demob billed separately");
    expect(details).toContain("SML contact: SML Desk · +91 98220 00000");
    expect(details).not.toContain("Internal-only");
    expect(details.length).toBeLessThanOrEqual(3600);
  });

  it("shows 'To be confirmed' for TBC start dates and nothing extra when no line fields were shared", () => {
    const details = formatRfqDetails({ ...RFQ, startDateTbc: true, includedLineFields: [] });
    expect(details).toContain("Start: To be confirmed");
    expect(details).not.toContain("Weight to lift");
    expect(details).not.toContain("OT charges");
  });
});
