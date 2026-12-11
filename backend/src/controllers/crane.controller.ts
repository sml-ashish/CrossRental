import { cityNamesForState } from "../lib/cityList";
import { Request, Response } from "express";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import { AuthedRequest, vendorScopeOf } from "../middleware/auth";
import { validateUpload, validateSpreadsheet, uploadedFile, ACCEPTED_UPLOAD_LABEL, XLSX_MIME } from "../middleware/upload";
import * as cranes from "../services/crane.service";
import * as bulkCranes from "../services/bulkCrane.service";
import {
  checkCraneRequirementDistance,
  checkCraneWindowAvailability,
  craneProfile,
} from "../services/craneProfile.service";
import { previewCraneLocation } from "../services/locationPreview.service";
import { craneFulfilled, craneQuotes, fleetOverview } from "../services/fleetOverview.service";
import { availabilityQuerySchema } from "../validation/availabilityFields";
import type { Actor } from "../services/crane.service";

/**
 * HTTP shaping for fleet management (brief 7.4).
 *
 * No business rules live here. In particular this file does not decide who may
 * see a crane — that is `loadScoped` inside the service, which every read goes
 * through, so there is no route that could accidentally return another vendor's
 * crane.
 */

function actorOf(req: Request): Actor {
  const user = (req as AuthedRequest).user;
  if (!user) throw AppError.unauthorized();
  return { id: user.id, email: user.email, role: user.role, vendorId: user.vendorId };
}

function param(req: Request, key: string): string {
  const value = req.params[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw AppError.badRequest(`Missing ${key}`);
  }
  return value.trim();
}

export const list = asyncHandler(async (req: Request, res: Response) => {
  const query = req.query as Record<string, string | undefined>;
  // vendorScopeOf pins a vendor to their own rows and lets an internal reader
  // narrow with ?vendorId=, returning null for "every approved vendor".
  const rows = await cranes.listCranes(query, actorOf(req), vendorScopeOf(req));
  res.json({ cranes: rows });
});

export const detail = asyncHandler(async (req: Request, res: Response) => {
  res.json({ crane: await cranes.getCraneDetail(actorOf(req), param(req, "craneId")) });
});

/** Bookings and blocks from today on, for both crane pages (a vendor: its own crane only). */
export const upcomingReservations = asyncHandler(async (req: Request, res: Response) => {
  res.json(await cranes.craneUpcomingReservations(actorOf(req), param(req, "craneId")));
});

/** BPD 6.11: the crane detail screen's calendar, flags and transport guess. */
export const profile = asyncHandler(async (req: Request, res: Response) => {
  res.json({ profile: await craneProfile(actorOf(req), param(req, "craneId")) });
});

/**
 * The request window's plain availability answer for one crane and one
 * requirement. The server owns the hire window, so a month is never shortened
 * to 30 days here and the inclusive end date cannot be lost.
 */
export const availability = asyncHandler(async (req: Request, res: Response) => {
  const query = availabilityQuerySchema.parse(req.query);
  res.json({
    availability: await checkCraneWindowAvailability(actorOf(req), param(req, "craneId"), query),
  });
});

/**
 * The request window's road distance, measured through the same route pipeline
 * as discovery. The client never calculates its own straight line.
 */
export const distance = asyncHandler(async (req: Request, res: Response) => {
  const query = availabilityQuerySchema.parse(req.query);
  res.json({
    distance: await checkCraneRequirementDistance(actorOf(req), param(req, "craneId"), query),
  });
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json({ crane: await cranes.createCrane(req.body, actorOf(req)) });
});

/**
 * Bulk upload: a vendor to its own fleet, sales and admin to the chosen vendor. `dryRun=true` validates the sheet and returns
 * the same per-row report without writing anything.
 */
export const bulkImport = asyncHandler(async (req: Request, res: Response) => {
  const file = validateSpreadsheet(uploadedFile(req));
  const vendorId =
    typeof req.body?.vendorId === "string" ? (req.body.vendorId as string) : "";
  const dryRun = req.query["dryRun"] === "true";
  const result = await bulkCranes.importCranes({
    actor: actorOf(req),
    vendorId,
    buffer: file.buffer,
    dryRun,
  });
  res.status(dryRun ? 200 : 201).json(result);
});

/** The `.xlsx` template, with dropdowns for the reference lists. */
export const bulkTemplate = asyncHandler(async (req: Request, res: Response) => {
  const buffer = await bulkCranes.craneImportTemplate(actorOf(req));
  res.setHeader("Content-Type", XLSX_MIME);
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="crossrentel-crane-upload.xlsx"',
  );
  res.setHeader("Content-Length", String(buffer.length));
  res.send(buffer);
});

/**
 * Previews the fields a pasted Google Maps link can fill (brief 6.3).
 *
 * Read-only: the vendor reviews the suggestion and the normal create/update
 * call still validates and stores it. No crane is touched, so there is no
 * vendor scope to enforce beyond the write capability on the route.
 */
export const locationPreview = asyncHandler(async (req: Request, res: Response) => {
  const link = typeof req.body?.link === "string" ? (req.body.link as string) : "";
  res.json({ location: await previewCraneLocation(link) });
});

export const cities = (req: Request, res: Response): void => {
  const state = typeof req.query["state"] === "string" ? req.query["state"].trim().toUpperCase() : "";
  res.json({ cities: cityNamesForState(state) });
};

export const update = asyncHandler(async (req: Request, res: Response) => {
  res.json({
    crane: await cranes.updateCrane(param(req, "craneId"), req.body, actorOf(req)),
  });
});

/** The one-step status and location change from brief 7.4. */
export const quickUpdate = asyncHandler(async (req: Request, res: Response) => {
  res.json({
    crane: await cranes.quickUpdateCrane(param(req, "craneId"), req.body, actorOf(req)),
  });
});

/** "Duplicate this crane" returns a prefill; the vendor still submits a form. */
export const duplicatePrefill = asyncHandler(async (req: Request, res: Response) => {
  res.json({ prefill: await cranes.duplicateCranePrefill(actorOf(req), param(req, "craneId")) });
});

/** "Confirm still accurate" — refreshes the timestamp, changes no data. */
export const confirmAccurate = asyncHandler(async (req: Request, res: Response) => {
  res.json({ crane: await cranes.confirmCraneAccurate(param(req, "craneId"), actorOf(req)) });
});

export const deactivate = asyncHandler(async (req: Request, res: Response) => {
  res.json({ crane: await cranes.deactivateCrane(param(req, "craneId"), actorOf(req)) });
});

export const reactivate = asyncHandler(async (req: Request, res: Response) => {
  res.json({ crane: await cranes.reactivateCrane(param(req, "craneId"), actorOf(req)) });
});

export const uploadChart = asyncHandler(async (req: Request, res: Response) => {
  const file = validateUpload(req.file ?? undefined);
  if (!file) {
    throw AppError.badRequest(`Attach a ${ACCEPTED_UPLOAD_LABEL} load chart`);
  }
  res.status(201).json({
    crane: await cranes.uploadLoadChart(param(req, "craneId"), file, actorOf(req)),
  });
});

/** Copies another crane's load chart onto this one (used by "duplicate this crane"). */
export const copyChart = asyncHandler(async (req: Request, res: Response) => {
  const sourceCraneId = (req.body as { sourceCraneId?: unknown } | undefined)?.sourceCraneId;
  if (typeof sourceCraneId !== "string" || sourceCraneId.trim() === "") {
    throw AppError.badRequest("sourceCraneId is required");
  }
  res.status(201).json({
    crane: await cranes.copyLoadChart(param(req, "craneId"), sourceCraneId.trim(), actorOf(req)),
  });
});

export const downloadChart = asyncHandler(async (req: Request, res: Response) => {
  const file = await cranes.readLoadChart(actorOf(req), param(req, "craneId"));
  res.setHeader("Content-Type", file.mimeType);
  res.setHeader("Content-Length", String(file.buffer.length));
  res.setHeader("Content-Disposition", `attachment; filename="${file.fileName.replace(/"/g, "")}"`);
  res.send(file.buffer);
});

/** Brief 6.4's review path. No UI yet, but the endpoint exists so it is real. */
export const setApproval = asyncHandler(async (req: Request, res: Response) => {
  res.json({
    crane: await cranes.setCraneApproval(param(req, "craneId"), req.body, actorOf(req)),
  });
});
/** The Fleet screen's list: every approved vendor's cranes with their quote counts. */
export const overview = asyncHandler(async (req: Request, res: Response) => {
  res.json(await fleetOverview(req.query, actorOf(req)));
});

/** One crane's live quotations across RFQs. */
export const quotes = asyncHandler(async (req: Request, res: Response) => {
  res.json(await craneQuotes(param(req, "craneId"), actorOf(req)));
});

/** The enquiries this crane has served. */
export const fulfilled = asyncHandler(async (req: Request, res: Response) => {
  res.json(await craneFulfilled(param(req, "craneId"), actorOf(req)));
});
