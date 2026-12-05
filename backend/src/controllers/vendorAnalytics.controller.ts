import { Request, Response } from "express";
import { z } from "zod";
import type { AuthedRequest } from "../middleware/auth";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import {
  vendorAnalyticsAttention,
  vendorAnalyticsHistory,
  vendorAnalyticsSummary,
  type VendorAnalyticsInput,
  type VendorHistoryInput,
} from "../services/vendorAnalytics.service";

/**
 * /api/vendor/analytics — the vendor's own performance.
 *
 * The controller validates query filters and turns calendar days into a
 * half-open UTC period. It never reads a vendor id: the service takes that from
 * the authenticated user, so no filter can widen the scope.
 */

const dayField = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date")
  .optional();

const baseSchema = z.object({
  from: dayField,
  to: dayField,
  outcome: z.enum(["WON", "LOST", "OPEN", "MISSED"]).optional(),
  granularity: z.enum(["week", "month"]).default("week"),
});

const historySchema = baseSchema.extend({
  q: z.string().trim().max(100).optional(),
  sort: z
    .enum(["invitedAt", "rfqNumber", "quotedValue", "awardedValue", "tatHours", "outcome"])
    .default("invitedAt"),
  direction: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

function parseDay(value: string): Date {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw AppError.badRequest(`"${value}" is not a valid calendar date`);
  }
  return date;
}

function periodOf(req: Request): VendorAnalyticsInput {
  const query = baseSchema.parse(req.query ?? {});
  const actor = (req as AuthedRequest).user;
  if (!actor) throw AppError.unauthorized();

  const to = query.to ? parseDay(query.to) : new Date();
  to.setUTCHours(23, 59, 59, 999);

  const from = query.from ? parseDay(query.from) : new Date(to.getTime());
  if (!query.from) from.setUTCDate(from.getUTCDate() - 29);
  from.setUTCHours(0, 0, 0, 0);

  if (from.getTime() > to.getTime()) {
    throw AppError.badRequest("The start date must be on or before the end date");
  }

  return {
    from,
    to,
    outcome: query.outcome,
    granularity: query.granularity,
    actor: { id: actor.id, role: actor.role, vendorId: actor.vendorId },
  };
}

function historyInput(req: Request): VendorHistoryInput {
  const query = historySchema.parse(req.query ?? {});
  return {
    ...periodOf(req),
    search: query.q,
    sort: query.sort,
    direction: query.direction,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export const summary = asyncHandler(async (req: Request, res: Response) => {
  res.json(await vendorAnalyticsSummary(periodOf(req)));
});

export const attention = asyncHandler(async (req: Request, res: Response) => {
  res.json(await vendorAnalyticsAttention(periodOf(req)));
});

export const history = asyncHandler(async (req: Request, res: Response) => {
  res.json(await vendorAnalyticsHistory(historyInput(req)));
});
