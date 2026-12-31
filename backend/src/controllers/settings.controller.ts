import { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import { prisma } from "../lib/database";
import type { AuthedRequest } from "../middleware/auth";
import type { Actor } from "../services/rfq.service";
import { getSettings, setSetting } from "../utils/settings";
import {
  isMasterListKey,
  getMasterLists,
  setMasterList,
} from "../utils/masterLists";
import {
  createMobilisationRate,
  listEmailTemplates,
  listMobilisationRates,
  updateEmailTemplate,
  updateMobilisationRate,
} from "../services/configuration.service";
import { createApiKey, listApiKeys, revokeApiKey, setApiKeyActive } from "../services/apiKey.service";

function actorOf(req: Request): Actor {
  const user = (req as AuthedRequest).user;
  if (!user) throw AppError.unauthorized();
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    vendorId: user.vendorId,
    crAccess: user.crAccess,
    vpAccess: user.vpAccess,
    isDeveloper: user.isDeveloper,
  };
}

/**
 * SML-side configuration additions (brief 6.4 and the phase A plan).
 *
 * The day basis decides how a quoted month converts into days for every
 * quotation total, so changing it is an accounting decision — admin-only, and
 * logged through the setting's `updatedBy`. Reading it guards the same way:
 * sales does not need it, and the form hints explain the behaviour instead.
 */

const updateSchema = z
  .object({
    rateDayBasis: z.enum(["CALENDAR_DAYS", "WORKING_DAYS_PER_MONTH"]).optional(),
    // P5 alert settings and retention.
    alertBookingLeadDays: z.number().int().min(1).max(90).optional(),
    alertEmailsEnabled: z.boolean().optional(),
    reportRetentionMonths: z.number().int().min(1).max(600).optional(),
    // Offer rate guard rails, per basis (₹). min must not exceed max; the
    // refinement below enforces that across the pair.
    rateMinPerDay: z.number().min(0).optional(),
    rateMaxPerDay: z.number().min(0).optional(),
    rateMinPerMonth: z.number().min(0).optional(),
    rateMaxPerMonth: z.number().min(0).optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: "Nothing to change",
  })
  .refine(
    (body) =>
      !(
        (body.rateMinPerDay !== undefined && body.rateMaxPerDay !== undefined && body.rateMinPerDay > body.rateMaxPerDay) ||
        (body.rateMinPerMonth !== undefined && body.rateMaxPerMonth !== undefined && body.rateMinPerMonth > body.rateMaxPerMonth)
      ),
    { message: "The minimum rate cannot exceed the maximum" },
  );

/**
 * The full configurable surface. Admin-only: these values change every
 * quotation and alert the portal produces.
 */
export const show = asyncHandler(async (_req: Request, res: Response) => {
  const settings = await getSettings();
  res.json({ settings });
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  const body = updateSchema.parse(req.body);
  const updatedBy = actorOf(req).id;

  if (body.rateDayBasis !== undefined) {
    await setSetting("RATE_DAY_BASIS", body.rateDayBasis, updatedBy);
  }
  if (body.alertBookingLeadDays !== undefined) {
    await setSetting("ALERT_BOOKING_LEAD_DAYS", String(body.alertBookingLeadDays), updatedBy);
  }
  if (body.alertEmailsEnabled !== undefined) {
    await setSetting("ALERT_EMAILS_ENABLED", String(body.alertEmailsEnabled), updatedBy);
  }
  if (body.reportRetentionMonths !== undefined) {
    await setSetting("REPORT_RETENTION_MONTHS", String(body.reportRetentionMonths), updatedBy);
  }
  if (body.rateMinPerDay !== undefined) {
    await setSetting("RATE_MIN_PER_DAY", String(body.rateMinPerDay), updatedBy);
  }
  if (body.rateMaxPerDay !== undefined) {
    await setSetting("RATE_MAX_PER_DAY", String(body.rateMaxPerDay), updatedBy);
  }
  if (body.rateMinPerMonth !== undefined) {
    await setSetting("RATE_MIN_PER_MONTH", String(body.rateMinPerMonth), updatedBy);
  }
  if (body.rateMaxPerMonth !== undefined) {
    await setSetting("RATE_MAX_PER_MONTH", String(body.rateMaxPerMonth), updatedBy);
  }

  res.json({ settings: await getSettings() });
});

const masterListSchema = z.object({
  values: z.array(z.string()),
});

/** Admin-editable master lists. Reading is admin-only too. */
export const showMasterLists = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ masterLists: await getMasterLists() });
});

export const updateMasterList = asyncHandler(async (req: Request, res: Response) => {
  const name = req.params.name ?? "";
  if (!isMasterListKey(name)) throw AppError.badRequest(`Unknown master list: ${name}`);
  const { values } = masterListSchema.parse(req.body);
  const saved = await setMasterList(name, values, actorOf(req).id);
  res.json({ name, values: saved });
});

// --- P5 configuration tables ------------------------------------------------

const rateCreateSchema = z.object({
  craneTypeCode: z.string().trim().min(1),
  capacityMinT: z.number().min(0),
  capacityMaxT: z.number().min(0).nullable(),
  ratePerKm: z.number().min(0),
});

const rateUpdateSchema = z
  .object({
    capacityMinT: z.number().min(0).optional(),
    capacityMaxT: z.number().min(0).nullable().optional(),
    ratePerKm: z.number().min(0).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: "Nothing to change",
  });

export const showMobilisationRates = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ rates: await listMobilisationRates() });
});

export const createRate = asyncHandler(async (req: Request, res: Response) => {
  const body = rateCreateSchema.parse(req.body);
  const rate = await createMobilisationRate(body, actorOf(req));
  res.status(201).json({ rate });
});

export const updateRate = asyncHandler(async (req: Request, res: Response) => {
  const body = rateUpdateSchema.parse(req.body);
  const rate = await updateMobilisationRate(req.params.id ?? "", body, actorOf(req));
  res.json({ rate });
});

const templateSchema = z.object({
  subject: z.string().trim().min(1).max(300),
  bodyHtml: z.string().min(1),
});

export const showEmailTemplates = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ templates: await listEmailTemplates() });
});

export const updateTemplate = asyncHandler(async (req: Request, res: Response) => {
  const body = templateSchema.parse(req.body);
  const template = await updateEmailTemplate(req.params.key ?? "", body, actorOf(req));
  res.json({ template });
});

// --- API keys for other systems --------------------------------------------

export const showApiKeys = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ keys: await listApiKeys() });
});

export const createKey = asyncHandler(async (req: Request, res: Response) => {
  const created = await createApiKey((req.body as { name?: unknown } | undefined)?.name, actorOf(req));
  res.status(201).json(created);
});

const keyUpdateSchema = z.object({ isActive: z.boolean() });

export const updateKey = asyncHandler(async (req: Request, res: Response) => {
  const { isActive } = keyUpdateSchema.parse(req.body);
  res.json({ key: await setApiKeyActive(req.params.id ?? "", isActive, actorOf(req)) });
});

export const deleteKey = asyncHandler(async (req: Request, res: Response) => {
  await revokeApiKey(req.params.id ?? "", actorOf(req));
  res.json({ ok: true });
});

// --- Integration audit log ---------------------------------------------------

const INTEGRATION_ENTITIES = ["salesforce_event", "salesforce_ingestion", "api_key"] as const;

export const showIntegrationAudit = asyncHandler(async (req: Request, res: Response) => {
  const entity = typeof req.query.entity === "string" ? req.query.entity : null;
  const where = entity && INTEGRATION_ENTITIES.includes(entity as (typeof INTEGRATION_ENTITIES)[number])
    ? { entity }
    : { entity: { in: [...INTEGRATION_ENTITIES] } };
  const rows = await prisma.auditLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true,
      entity: true,
      entityId: true,
      action: true,
      newValue: true,
      actorName: true,
      actorRole: true,
      createdAt: true,
    },
  });
  res.json({ entries: rows });
});
