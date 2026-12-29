import { Prisma } from "../generated/prisma/client";
import type { Request } from "express";
import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { findListedCity, toStateCode } from "../lib/cityList";
import { nextEnquiryNumber } from "./enquiryNumber.service";
import { recordAudit } from "./audit.service";
import { advanceLine, recomputeRollup } from "./enquiryTrail.service";
import { EnquiryLineTrailStatus } from "../generated/prisma/client";
import { authenticateApiKey, type ApiCaller } from "./apiKey.service";

/**
 * Inbound Salesforce integration: Salesforce pushes enquiries (as
 * Opportunities with OpportunityLineItems) to POST /api/integrations/enquiries.
 *
 * Authentication uses the portal's API-key system (apiKey.service): an admin
 * creates a key in Settings and gives it to Salesforce, which sends it in the
 * X-API-Key header. Each Opportunity's Id is stored as
 * salesforceOpportunityId (unique).
 *
 * **Re-push behaviour:** when the same Opportunity Id arrives again, new line
 * items (by Salesforce line Id) are added to the existing enquiry; lines whose
 * Id is already present are skipped. A pure retry with no new lines returns
 * `"existing"`; one with new lines returns `"updated"` with `added`/`skipped`
 * counts.
 *
 * Field mapping (Salesforce API name → column):
 *   Header: Id→salesforceOpportunityId, SM_Crane_Overtime_Charges__c→otCharges,
 *     SM_Working_Days__c→workingDaysPerMonth (string "26" parsed to int),
 *     SM_Supply_of_Manpower__c→additionalManpowerScope,
 *     SM_Support_Crane_Scope__c→supportCraneScope,
 *     SM_Steel_Mats_Plates__c→steelMatsGroundPrepScope,
 *     SM_Ground_preparation__c→groundPreparationScope,
 *     Crane_Age_Criteria__c→craneAgeCriteria, Insurance__c→insuranceTerms,
 *     ROW__c→rowScope, SM_SP_Remarks__c→specialRemarks,
 *     SM_ShippingCity__c→shipToCity, SM_ShippingState__c→siteStateCode
 *     (state name resolved to its code). SM_HLS_Remarks__c is ignored.
 *   Line: Id→salesforceLineItemId, Crane_Action__c→(create/delete directive),
 *     SM_Crane_Model__c→craneModel,
 *     SM_Material_Description__c→applicationDescription,
 *     SM_Configuration__c→craneConfiguration, SM_Crane_Type__c→craneTypeCode,
 *     SM_Capacity_MT__c→capacityT, SLPL_Height_m__c→liftHeightM,
 *     SLPL_Weight_MT__c→liftLoadT, SM_UoM__c→uom,
 *     SM_Start_Date__c→requiredStartDate, SM_End_Date__c→requiredEndDate,
 *     SM_Shift__c→shift, SM_Working_Hours__c→workingHoursPerDay,
 *     SM_Diesel_Scope__c→dieselScope. durationValue/durationUnit are derived
 *     from start + end + UoM so RFQ raising keeps working.
 */

// --- payload types ----------------------------------------------------------

interface SalesforceLineItem {
  Id?: string;
  Crane_Action__c?: string | null;
  SM_Crane_Model__c?: string | null;
  SM_Material_Description__c?: string | null;
  SM_Configuration__c?: string | null;
  SM_Crane_Type__c?: string | null;
  SM_Capacity_MT__c?: number | null;
  SLPL_Height_m__c?: number | null;
  SLPL_Weight_MT__c?: number | null;
  SM_UoM__c?: string | null;
  SM_Start_Date__c?: string | null;
  SM_End_Date__c?: string | null;
  SM_Shift__c?: string | null;
  SM_Working_Hours__c?: number | null;
  SM_Diesel_Scope__c?: string | null;
}

interface SalesforceOpportunity {
  Id?: string;
  SM_Crane_Overtime_Charges__c?: string | null;
  SM_Working_Days__c?: string | number | null;
  SM_Supply_of_Manpower__c?: string | null;
  SM_Support_Crane_Scope__c?: string | null;
  SM_Steel_Mats_Plates__c?: string | null;
  SM_Ground_preparation__c?: string | null;
  Crane_Age_Criteria__c?: string | null;
  Insurance__c?: string | null;
  ROW__c?: string | null;
  SM_SP_Remarks__c?: string | null;
  SM_ShippingCity__c?: string | null;
  SM_ShippingState__c?: string | null;
  OpportunityLineItems?: SalesforceLineItem[];
}

export interface IngestResult {
  opportunityId: string;
  status: "created" | "existing" | "updated" | "error";
  enquiryId?: string;
  enquiryNo?: string;
  /** Lines added to an existing enquiry (status "updated"). */
  added?: number;
  /** Lines cancelled on an existing enquiry (status "updated"). */
  cancelled?: number;
  /** Lines skipped because they already exist (status "updated"). */
  skipped?: number;
  /** Structured field-level errors for Salesforce to act on. */
  errors?: Array<{ field: string; message: string }>;
  /** Human-readable summary of all errors. */
  error?: string;
}

// --- helpers ----------------------------------------------------------------

function str(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseDate(value: unknown): Date | null {
  const text = str(value);
  if (!text) return null;
  const date = new Date(`${text}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Maps a Salesforce UoM ("MONTH", "DAYS") to our DurationUnit enum. */
function durationUnitOf(uom: string | null): "DAYS" | "MONTHS" | null {
  if (!uom) return null;
  const key = uom.trim().toUpperCase();
  if (key === "MONTH" || key === "MONTHS") return "MONTHS";
  if (key === "DAY" || key === "DAYS") return "DAYS";
  return null;
}

/** Line-level action directive from Salesforce. Case-insensitive. */
type CraneAction = "create" | "delete" | null;

function craneActionOf(value: string | null | undefined): CraneAction {
  const text = str(value);
  if (!text) return null;
  const key = text.toLowerCase();
  if (key === "delete") return "delete";
  if (key === "create") return "create";
  return null;
}

/**
 * Derives the duration from the required start and end dates. MONTHS counts
 * the calendar months touched, inclusively (1 Jan → 31 Mar = 3); DAYS counts
 * calendar days inclusively. Returns null when either date is missing.
 */
function deriveDuration(
  start: Date | null,
  end: Date | null,
  unit: "DAYS" | "MONTHS" | null,
): { durationValue: number | null; durationUnit: "DAYS" | "MONTHS" | null } {
  if (!start || !end || !unit || end < start) {
    return { durationValue: null, durationUnit: unit };
  }
  if (unit === "MONTHS") {
    const months =
      (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
      (end.getUTCMonth() - start.getUTCMonth()) +
      1;
    return { durationValue: months, durationUnit: unit };
  }
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  return { durationValue: days, durationUnit: unit };
}

// --- main -------------------------------------------------------------------

/**
 * Ingests one Salesforce push. Authenticates the caller's API key (401 on a
 * bad or missing key); per-opportunity failures are collected in the result
 * rather than failing the whole batch.
 */
export async function ingestSalesforceEnquiries(req: Request): Promise<{ results: IngestResult[] }> {
  const caller = await authenticateApiKey(req);

  const body = req.body as { Opportunities?: SalesforceOpportunity[] } | null;
  const opportunities = Array.isArray(body?.Opportunities) ? body.Opportunities : [];
  if (opportunities.length === 0) {
    throw AppError.badRequest("The payload does not contain an Opportunities array");
  }

  const results: IngestResult[] = [];
  for (const opportunity of opportunities) {
    results.push(await ingestOne(opportunity, caller));
  }
  return { results };
}

async function ingestOne(opportunity: SalesforceOpportunity, caller: ApiCaller): Promise<IngestResult> {
  const opportunityId = str(opportunity.Id) ?? "(missing Id)";
  try {
    // --- find existing enquiry (with its lines) --------------------------------
    const existing =
      opportunityId !== "(missing Id)"
        ? await prisma.enquiry.findUnique({
            where: { salesforceOpportunityId: opportunityId },
            include: {
              lines: {
                select: { id: true, lineNo: true, salesforceLineItemId: true, trailStatus: true },
              },
            },
          })
        : null;

    // --- header resolution ----------------------------------------------------
    const fieldErrors: Array<{ field: string; message: string }> = [];

    const stateCode = toStateCode(opportunity.SM_ShippingState__c);
    if (!stateCode) {
      fieldErrors.push({
        field: "SM_ShippingState__c",
        message: `Unknown state: ${opportunity.SM_ShippingState__c ?? "(missing)"}`,
      });
    }
    const city = stateCode
      ? findListedCity(stateCode, opportunity.SM_ShippingCity__c)
      : null;
    if (stateCode && !city) {
      fieldErrors.push({
        field: "SM_ShippingCity__c",
        message: `City "${opportunity.SM_ShippingCity__c ?? "(missing)"}" is not a listed town in ${stateCode}`,
      });
    }

    const lines = opportunity.OpportunityLineItems ?? [];
    if (lines.length === 0) {
      fieldErrors.push({
        field: "OpportunityLineItems",
        message: "The opportunity has no line items",
      });
    }

    // Validate crane types and required line fields before writing anything.
    const craneTypeCodes = [...new Set(lines.map((line) => str(line.SM_Crane_Type__c)).filter((c): c is string => Boolean(c)))];
    if (craneTypeCodes.length > 0) {
      const known = await prisma.craneType.findMany({
        where: { code: { in: craneTypeCodes } },
        select: { code: true },
      });
      const knownCodes = new Set(known.map((row) => row.code));
      const unknown = craneTypeCodes.filter((code) => !knownCodes.has(code));
      for (const code of unknown) {
        fieldErrors.push({
          field: "SM_Crane_Type__c",
          message: `Unknown crane type: ${code}`,
        });
      }
    }

    // Validate required line fields.
    lines.forEach((line, index) => {
      const prefix = `OpportunityLineItems[${index}]`;
      if (!str(line.SM_Crane_Type__c)) {
        fieldErrors.push({ field: `${prefix}.SM_Crane_Type__c`, message: "Crane type is required" });
      }
      if (num(line.SM_Capacity_MT__c) === null) {
        fieldErrors.push({ field: `${prefix}.SM_Capacity_MT__c`, message: "Capacity is required" });
      }
      if (!parseDate(line.SM_Start_Date__c)) {
        fieldErrors.push({ field: `${prefix}.SM_Start_Date__c`, message: `Invalid start date: ${line.SM_Start_Date__c ?? "(missing)"}` });
      }
      if (!parseDate(line.SM_End_Date__c)) {
        fieldErrors.push({ field: `${prefix}.SM_End_Date__c`, message: `Invalid end date: ${line.SM_End_Date__c ?? "(missing)"}` });
      }
    });

    if (fieldErrors.length > 0) {
      await recordAudit({
        entity: "salesforce_ingestion",
        entityId: opportunityId,
        action: "failed",
        newValue: {
          salesforceOpportunityId: opportunityId,
          apiKey: caller.keyName,
          errors: fieldErrors,
        },
        actor: caller.actor,
      });
      return {
        opportunityId,
        status: "error",
        errors: fieldErrors,
        error: fieldErrors.map((e) => `${e.field}: ${e.message}`).join("; "),
      };
    }

    // After the early return above, stateCode and city are guaranteed valid.
    if (!stateCode || !city) {
      return {
        opportunityId,
        status: "error",
        errors: [{ field: "(server)", message: "Internal: state/city resolved to null unexpectedly" }],
        error: "Internal: state/city resolved to null unexpectedly",
      };
    }

    // --- line mapping ----------------------------------------------------------
    const mappedLines = lines.map((line, index) => {
      const start = parseDate(line.SM_Start_Date__c);
      const end = parseDate(line.SM_End_Date__c);
      const unit = durationUnitOf(str(line.SM_UoM__c));
      const { durationValue, durationUnit } = deriveDuration(start, end, unit);
      return {
        lineNo: index + 1,
        salesforceLineItemId: str(line.Id),
        action: craneActionOf(line.Crane_Action__c),
        craneTypeCode: str(line.SM_Crane_Type__c),
        craneModel: str(line.SM_Crane_Model__c),
        applicationDescription: str(line.SM_Material_Description__c),
        craneConfiguration: str(line.SM_Configuration__c),
        capacityT: num(line.SM_Capacity_MT__c),
        liftHeightM: num(line.SLPL_Height_m__c),
        liftLoadT: num(line.SLPL_Weight_MT__c),
        uom: str(line.SM_UoM__c),
        requiredStartDate: start,
        requiredEndDate: end,
        durationValue,
        durationUnit,
        shift: str(line.SM_Shift__c),
        workingHoursPerDay: num(line.SM_Working_Hours__c),
        dieselScope: str(line.SM_Diesel_Scope__c),
      };
    });

    // --- existing enquiry: add new lines, cancel deleted ones -------------------
    if (existing) {
      const existingBySfId = new Map(
        existing.lines
          .filter((l) => l.salesforceLineItemId)
          .map((l) => [l.salesforceLineItemId as string, l]),
      );

      const toCreate: Array<(typeof mappedLines)[number]> = [];
      const toCancel: Array<{ lineId: string; sfId: string }> = [];
      let skipped = 0;

      for (const line of mappedLines) {
        const sfId = line.salesforceLineItemId;
        const existingLine = sfId ? existingBySfId.get(sfId) : undefined;

        if (line.action === "delete") {
          // Delete directive: cancel the existing line; skip if not found.
          if (existingLine && existingLine.trailStatus !== EnquiryLineTrailStatus.CANCELLED) {
            toCancel.push({ lineId: existingLine.id, sfId: sfId as string });
          } else {
            skipped += 1;
          }
          continue;
        }

        // Create (or no action): add if new, skip if already present.
        if (existingLine) {
          skipped += 1;
        } else {
          toCreate.push(line);
        }
      }

      if (toCreate.length === 0 && toCancel.length === 0) {
        // Pure retry — nothing to add or cancel.
        await recordAudit({
          entity: "salesforce_ingestion",
          entityId: opportunityId,
          action: "existing",
          newValue: {
            enquiryNo: existing.enquiryNo,
            salesforceOpportunityId: opportunityId,
            apiKey: caller.keyName,
            note: "Idempotent retry — all line items already ingested",
          },
          actor: caller.actor,
        });
        return {
          opportunityId,
          status: "existing",
          enquiryId: existing.id,
          enquiryNo: existing.enquiryNo,
        };
      }

      // Assign the next sequential line numbers for new lines.
      const maxLineNo = existing.lines.reduce((max, l) => Math.max(max, l.lineNo), 0);
      const linesToCreate = toCreate.map((l, i) => ({
        lineNo: maxLineNo + i + 1,
        salesforceLineItemId: l.salesforceLineItemId,
        craneTypeCode: l.craneTypeCode,
        craneModel: l.craneModel,
        applicationDescription: l.applicationDescription,
        craneConfiguration: l.craneConfiguration,
        capacityT: l.capacityT,
        liftHeightM: l.liftHeightM,
        liftLoadT: l.liftLoadT,
        uom: l.uom,
        requiredStartDate: l.requiredStartDate,
        requiredEndDate: l.requiredEndDate,
        durationValue: l.durationValue,
        durationUnit: l.durationUnit,
        shift: l.shift,
        workingHoursPerDay: l.workingHoursPerDay,
        dieselScope: l.dieselScope,
        enquiryId: existing.id,
      }));

      if (linesToCreate.length > 0) {
        await prisma.enquiryLineItem.createMany({ data: linesToCreate });
      }

      // Cancel lines flagged for deletion.
      const cancelledSfIds: string[] = [];
      for (const { lineId, sfId } of toCancel) {
        await advanceLine(lineId, EnquiryLineTrailStatus.CANCELLED, null, {
          reason: "Salesforce requested deletion (Crane_Action__c = delete)",
          source: "salesforce",
        });
        cancelledSfIds.push(sfId);
      }

      await recordAudit({
        entity: "salesforce_ingestion",
        entityId: opportunityId,
        action: "updated",
        newValue: {
          enquiryId: existing.id,
          enquiryNo: existing.enquiryNo,
          salesforceOpportunityId: opportunityId,
          apiKey: caller.keyName,
          added: linesToCreate.length,
          cancelled: toCancel.length,
          skipped,
          addedLineIds: linesToCreate.map((l) => l.salesforceLineItemId).filter(Boolean),
          cancelledLineIds: cancelledSfIds,
        },
        actor: caller.actor,
      });
      await recomputeRollup(existing.id, null);

      return {
        opportunityId,
        status: "updated",
        enquiryId: existing.id,
        enquiryNo: existing.enquiryNo,
        added: linesToCreate.length,
        cancelled: toCancel.length,
        skipped,
      };
    }

    // --- new enquiry: create with all lines (excluding delete directives) -------
    // A line flagged "delete" on a brand-new enquiry is skipped — there is
    // nothing to delete yet.
    const createLines = mappedLines
      .filter((l) => l.action !== "delete")
      .map(({ action: _action, ...rest }) => rest);
    if (createLines.length === 0) {
      return {
        opportunityId,
        status: "error",
        errors: [{ field: "OpportunityLineItems", message: "All line items are marked for deletion" }],
        error: "All line items are marked for deletion",
      };
    }

    const workingDays = num(opportunity.SM_Working_Days__c);
    const enquiryNo = await nextEnquiryNumber();
    const row = await prisma.enquiry.create({
      data: {
        enquiryNo,
        salesforceOpportunityId: opportunityId !== "(missing Id)" ? opportunityId : null,
        enquiryDate: new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })}T00:00:00.000Z`),
        shipToCity: city.name,
        siteStateCode: stateCode,
        otCharges: str(opportunity.SM_Crane_Overtime_Charges__c),
        workingDaysPerMonth: workingDays !== null ? Math.trunc(workingDays) : null,
        additionalManpowerScope: str(opportunity.SM_Supply_of_Manpower__c),
        supportCraneScope: str(opportunity.SM_Support_Crane_Scope__c),
        steelMatsGroundPrepScope: str(opportunity.SM_Steel_Mats_Plates__c),
        groundPreparationScope: str(opportunity.SM_Ground_preparation__c),
        craneAgeCriteria: str(opportunity.Crane_Age_Criteria__c),
        insuranceTerms: str(opportunity.Insurance__c),
        rowScope: str(opportunity.ROW__c),
        specialRemarks: str(opportunity.SM_SP_Remarks__c),
        lines: { create: createLines },
      },
      select: { id: true, enquiryNo: true },
    });

    await recordAudit({
      entity: "salesforce_ingestion",
      entityId: opportunityId,
      action: "created",
      newValue: {
        enquiryId: row.id,
        enquiryNo: row.enquiryNo,
        source: "salesforce",
        salesforceOpportunityId: opportunityId,
        apiKey: caller.keyName,
        lines: createLines.length,
        skippedDelete: mappedLines.length - createLines.length,
      },
      actor: caller.actor,
    });
    await recomputeRollup(row.id, null);

    return { opportunityId, status: "created", enquiryId: row.id, enquiryNo: row.enquiryNo };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected error";
    await recordAudit({
      entity: "salesforce_ingestion",
      entityId: opportunityId,
      action: "error",
      newValue: {
        salesforceOpportunityId: opportunityId,
        apiKey: caller.keyName,
        error: message,
      },
      actor: caller.actor,
    });
    return {
      opportunityId,
      status: "error",
      errors: [
        {
          field: "(server)",
          message,
        },
      ],
      error: message,
    };
  }
}
