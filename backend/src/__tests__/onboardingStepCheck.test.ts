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
} from "./harness";
import { INTERNAL_USERS } from "./fixtures";

/**
 * "Next" on the vendor registration form: each step is checked with the submit
 * rules before the vendor moves on, and only that step's problems are reported.
 * Nothing is saved by the check. All values are fabricated.
 */

vi.mock("../lib/mailer", () => ({
  sendMail: vi.fn(async () => ({ sent: true })),
}));

let app: Express;
let token: string;
let invitationId: string;

beforeAll(async () => {
  useTestDatabase();
  const { createApp } = await import("../index");
  app = createApp();
});

beforeEach(async () => {
  await resetTestDatabase();
  const fixtures = await seedIsolationFixtures();
  const admin = await internalToken(fixtures.adminId, INTERNAL_USERS.admin, "admin_user");
  const res = await call(app, "POST", "/api/vendors/invitations", {
    token: admin,
    body: { name: "Step Check Cranes", email: "steps@example.com", contactNumber: "9820011223" },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  token = res.body.token as string;
  invitationId = res.body.invitationId as string;
});

afterAll(async () => {
  await disconnectTestDatabases();
  await clearTestUploads();
});

/** The whole form as the page sends it: the company step filled, the rest blank. */
function form(overrides: Record<string, unknown> = {}) {
  return {
    name: "Step Check Cranes Pvt Ltd",
    natureOfCompany: "PRIVATE_LTD",
    addressLine1: "14 Harbour Road",
    addressLine2: "",
    city: "Ahmedabad",
    district: "Ahmedabad",
    stateCode: "GJ",
    pincode: "380001",
    telephone: "+91 79 4000 1200",
    fax: "",
    email: "owner@example.com",
    weeklyOffDays: "",
    companySize: "",
    pan: "",
    tan: "",
    gstRegistered: false,
    gstn: "",
    gstRegistrationType: "",
    gstr1FilingFrequency: "",
    cin: "",
    msmeRegistered: false,
    tdsLowerDeduction: false,
    operatingRegions: [],
    contacts: [],
    bankAccountHolderName: "",
    bankName: "",
    bankBranch: "",
    bankAccountType: "",
    bankAccountNo: "",
    bankIfsc: "",
    bankMicr: "",
    fleetSummary: "",
    codeOfConductAccepted: false,
    declarationName: "",
    declarationDesignation: "",
    declarationDate: "",
    communicationNotes: "",
    ...overrides,
  };
}

function check(step: string, body: Record<string, unknown>) {
  return call(app, "POST", `/api/onboarding/invitation/${token}/check/${step}`, { body });
}

const paths = (res: { body: { details?: Array<{ path: string }> } }) =>
  (res.body.details ?? []).map((d) => d.path.split(".")[0]);

describe("checking one step of the registration form", () => {
  it("passes a complete step even though the later steps are still blank, and saves nothing", async () => {
    const res = await check("company", form());
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const invitation = await appPrisma.vendorInvitation.findUniqueOrThrow({
      where: { id: invitationId },
      select: { vendorId: true },
    });
    expect(invitation.vendorId).toBeNull();
  });

  it("reports only the problems on the step being left", async () => {
    const res = await check("company", form({ city: "", pincode: "12" }));
    expect(res.status).toBe(400);
    expect(new Set(paths(res))).toEqual(new Set(["city", "pincode"]));
  });

  it("applies the cross-field rules of that step", async () => {
    const res = await check("registration", form({ pan: "AABCO1234K", gstRegistered: true }));
    expect(res.status).toBe(400);
    expect(paths(res)).toEqual(expect.arrayContaining(["gstn", "gstRegistrationType"]));
    expect(paths(res).every((p) => ["gstn", "gstRegistrationType"].includes(p!))).toBe(true);
  });

  it("passes the registration step for a vendor that is not GST registered", async () => {
    const res = await check("registration", form({ pan: "AABCO1234K" }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it("stops the documents step until the required files are uploaded", async () => {
    const res = await check("documents", form({ fleetSummary: "Crawler cranes, 100 to 250 t, fleet of 8." }));
    expect(res.status).toBe(400);
    expect(new Set(paths(res))).toEqual(new Set(["documents"]));
  });

  it("refuses an unknown step", async () => {
    const res = await check("nonsense", form());
    expect(res.status).toBe(400);
  });
});
