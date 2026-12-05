import { Request, Response } from "express";
import { z } from "zod";
import type { RfqStatus } from "../generated/prisma/client";
import type { AuthedRequest } from "../middleware/auth";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import {
  analyticsConversion,
  analyticsLost,
  analyticsNegotiation,
  analyticsSalesUsers,
  analyticsSummary,
  analyticsTat,
  analyticsVendors,
  type AnalyticsInput,
  analyticsCoverage,
} from "../services/analytics.service";

/**
 * /api/analytics — RFQ conversion, vendor and negotiation analytics.
 *
 * The controller validates the query string and turns calendar days into a
 * half-open UTC period. Scoping (sales sees only their own RFQs) lives in the
 * service so every endpoint shares the same rule.
 */

const dayField = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date")
  .optional();

const querySchema = z.object({
  from: dayField,
  to: dayField,
  vendorId: z.string().uuid().optional(),
  salesUserId: z.string().uuid().optional(),
  category: z.string().trim().min(1).max(60).optional(),
  status: z.enum(["DRAFT", "OPEN", "AWARDED", "CANCELLED"]).optional(),
  granularity: z.enum(["day", "week", "month"]).default("week"),
  compare: z.preprocess(
    (value) => value === true || value === "true" || value === "1",
    z.boolean(),
  ),
});

function parseDay(value: string): Date {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw AppError.badRequest(`"${value}" is not a valid calendar date`);
  }
  return date;
}

function inputFor(req: Request): AnalyticsInput {
  const query = querySchema.parse(req.query ?? {});
  const actor = (req as AuthedRequest).user;
  if (!actor) throw AppError.unauthorized();

  const to = query.to ? parseDay(query.to) : new Date();
  to.setUTCHours(23, 59, 59, 999);

  const from = query.from ? parseDay(query.from) : new Date(to.getTime());
  if (!query.from) {
    from.setUTCDate(from.getUTCDate() - 29);
  }
  from.setUTCHours(0, 0, 0, 0);

  if (from.getTime() > to.getTime()) {
    throw AppError.badRequest("The start date must be on or before the end date");
  }

  return {
    from,
    to,
    vendorId: query.vendorId,
    salesUserId: query.salesUserId,
    category: query.category,
    status: query.status as RfqStatus | undefined,
    granularity: query.granularity,
    compare: query.compare,
    actor: { id: actor.id, role: actor.role },
  };
}

export const summary = asyncHandler(async (req: Request, res: Response) => {
  res.json(await analyticsSummary(inputFor(req)));
});

export const conversion = asyncHandler(async (req: Request, res: Response) => {
  res.json(await analyticsConversion(inputFor(req)));
});

export const vendors = asyncHandler(async (req: Request, res: Response) => {
  res.json(await analyticsVendors(inputFor(req)));
});

export const coverage = asyncHandler(async (req: Request, res: Response) => {
  res.json(await analyticsCoverage(inputFor(req)));
});

export const tat = asyncHandler(async (req: Request, res: Response) => {
  res.json(await analyticsTat(inputFor(req)));
});

export const lost = asyncHandler(async (req: Request, res: Response) => {
  res.json(await analyticsLost(inputFor(req)));
});

export const negotiation = asyncHandler(async (req: Request, res: Response) => {
  res.json(await analyticsNegotiation(inputFor(req)));
});

export const salesUsers = asyncHandler(async (req: Request, res: Response) => {
  res.json(await analyticsSalesUsers(inputFor(req)));
});
