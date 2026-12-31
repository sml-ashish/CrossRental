import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import { recordAudit, diff } from "./audit.service";

/**
 * P5 admin configuration that is more than a single setting value.
 *
 * Three tables are editable here without a deploy:
 * - `mobilisation_rates` — the per-km assumptions the estimator uses.
 * - `email_templates` — the wording of every transactional email.
 *
 * Every write is audited. Bank details never pass through this service.
 */

export interface MobilisationRateRow {
  id: string;
  craneTypeCode: string;
  craneTypeName: string;
  capacityMinT: number;
  capacityMaxT: number | null;
  ratePerKm: number;
  isActive: boolean;
}

function toRateRow(row: {
  id: string;
  craneTypeCode: string;
  capacityMinT: unknown;
  capacityMaxT: unknown;
  ratePerKm: unknown;
  isActive: boolean;
  craneType: { name: string };
}): MobilisationRateRow {
  return {
    id: row.id,
    craneTypeCode: row.craneTypeCode,
    craneTypeName: row.craneType.name,
    capacityMinT: Number(row.capacityMinT),
    capacityMaxT: row.capacityMaxT === null ? null : Number(row.capacityMaxT),
    ratePerKm: Number(row.ratePerKm),
    isActive: row.isActive,
  };
}

const RATE_INCLUDE = { craneType: { select: { name: true } } } as const;

export async function listMobilisationRates(): Promise<MobilisationRateRow[]> {
  const rows = await prisma.mobilisationRate.findMany({
    include: RATE_INCLUDE,
    orderBy: [{ craneTypeCode: "asc" }, { capacityMinT: "asc" }],
  });
  return rows.map(toRateRow);
}

export async function createMobilisationRate(
  input: {
    craneTypeCode: string;
    capacityMinT: number;
    capacityMaxT: number | null;
    ratePerKm: number;
  },
  actor: { id: string; email: string; role: any; vendorId: string | null; crAccess?: boolean; vpAccess?: boolean; isDeveloper?: boolean; },
): Promise<MobilisationRateRow> {
  const craneType = await prisma.craneType.findUnique({
    where: { code: input.craneTypeCode },
    select: { code: true },
  });
  if (!craneType) throw AppError.badRequest("Unknown crane category");

  const created = await prisma.mobilisationRate.create({
    data: {
      craneTypeCode: input.craneTypeCode,
      capacityMinT: input.capacityMinT,
      capacityMaxT: input.capacityMaxT,
      ratePerKm: input.ratePerKm,
    },
    include: RATE_INCLUDE,
  });

  await recordAudit({
    entity: "MobilisationRate",
    entityId: created.id,
    action: "MOBILISATION_RATE_CREATED",
    newValue: {
      craneTypeCode: created.craneTypeCode,
      capacityMinT: Number(created.capacityMinT),
      capacityMaxT: created.capacityMaxT === null ? null : Number(created.capacityMaxT),
      ratePerKm: Number(created.ratePerKm),
    },
    actor,
  });

  return toRateRow(created);
}

export async function updateMobilisationRate(
  id: string,
  input: {
    capacityMinT?: number;
    capacityMaxT?: number | null;
    ratePerKm?: number;
    isActive?: boolean;
  },
  actor: { id: string; email: string; role: any; vendorId: string | null; crAccess?: boolean; vpAccess?: boolean; isDeveloper?: boolean; },
): Promise<MobilisationRateRow> {
  const before = await prisma.mobilisationRate.findUnique({ where: { id } });
  if (!before) throw AppError.notFound("Mobilisation rate not found");

  const after = await prisma.mobilisationRate.update({
    where: { id },
    data: {
      ...(input.capacityMinT !== undefined ? { capacityMinT: input.capacityMinT } : {}),
      ...(input.capacityMaxT !== undefined ? { capacityMaxT: input.capacityMaxT } : {}),
      ...(input.ratePerKm !== undefined ? { ratePerKm: input.ratePerKm } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    },
    include: RATE_INCLUDE,
  });

  const change = diff(
    {
      capacityMinT: Number(before.capacityMinT),
      capacityMaxT: before.capacityMaxT === null ? null : Number(before.capacityMaxT),
      ratePerKm: Number(before.ratePerKm),
      isActive: before.isActive,
    },
    {
      capacityMinT: Number(after.capacityMinT),
      capacityMaxT: after.capacityMaxT === null ? null : Number(after.capacityMaxT),
      ratePerKm: Number(after.ratePerKm),
      isActive: after.isActive,
    },
    ["capacityMinT", "capacityMaxT", "ratePerKm", "isActive"],
  );
  if (change) {
    await recordAudit({
      entity: "MobilisationRate",
      entityId: id,
      action: "MOBILISATION_RATE_UPDATED",
      ...change,
      actor,
    });
  }

  return toRateRow(after);
}

export interface EmailTemplateRow {
  key: string;
  subject: string;
  bodyHtml: string;
  updatedAt: Date;
}

export async function listEmailTemplates(): Promise<EmailTemplateRow[]> {
  return prisma.emailTemplate.findMany({
    select: { key: true, subject: true, bodyHtml: true, updatedAt: true },
    orderBy: { key: "asc" },
  });
}

export async function updateEmailTemplate(
  key: string,
  input: { subject: string; bodyHtml: string },
  actor: { id: string; email: string; role: any; vendorId: string | null; crAccess?: boolean; vpAccess?: boolean; isDeveloper?: boolean; },
): Promise<EmailTemplateRow> {
  const before = await prisma.emailTemplate.findUnique({ where: { key } });
  if (!before) throw AppError.notFound("Email template not found");

  const after = await prisma.emailTemplate.update({
    where: { key },
    data: { subject: input.subject, bodyHtml: input.bodyHtml, updatedBy: actor.id },
    select: { key: true, subject: true, bodyHtml: true, updatedAt: true },
  });

  await recordAudit({
    entity: "EmailTemplate",
    entityId: key,
    action: "EMAIL_TEMPLATE_UPDATED",
    oldValue: { subject: before.subject },
    newValue: { subject: after.subject },
    actor,
  });

  return after;
}
