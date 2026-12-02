import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { getSettings } from "../utils/settings";
import type { AuthedRequest } from "../middleware/auth";
import { adminAlerts, salesAlerts, type AlertItem } from "./alert.service";

/**
 * P5 role dashboards (BPD 6.2).
 *
 * The sales dashboard is operational: counters that link straight into the
 * filtered list. The management dashboard is the read-only aggregate view with
 * filters; it only reports enquiries by their state's configured region. Both
 * are computed on demand from the same rows the rest of the portal writes.
 */

export interface SalesDashboard {
  counts: {
    newEnquiries: number;
    pendingSourcing: number;
    rfqSent: number;
    quotesReceived: number;
    finalised: number;
    lostEnquiries: number;
    overdueRfqs: number;
    expiringQuotations: number;
    needsAction: number;
  };
  linesAtEachStage: Record<string, number>;
  thresholds: {
    alertRfqSlaHours: number;
    alertQuotationExpiryDays: number;
  };
  alerts: AlertItem[];
}

const PENDING_STAGES = ["NEW", "AVAILABILITY_CHECK", "VENDOR_SHORTLISTED"] as const;
const SENT_STAGES = ["RFQ_SENT", "AWAITING_QUOTES"] as const;
const QUOTE_STAGES = ["QUOTES_RECEIVED", "UNDER_EVALUATION"] as const;
const FINAL_STAGES = ["VENDOR_FINALISED", "BOOKED", "FULFILLED_INTERNALLY"] as const;

export async function salesDashboard(): Promise<SalesDashboard> {
  const settings = await getSettings();
  const now = new Date();
  const expiryBefore = new Date(
    now.getTime() + settings.alertQuotationExpiryDays * 86_400_000,
  );

  const [
    newEnquiries,
    lostEnquiries,
    stageGroups,
    overdueRfqs,
    expiringQuotations,
    alerts,
  ] = await Promise.all([
    prisma.enquiry.count({ where: { overallStatus: "RECEIVED_PENDING_SOURCING" } }),
    prisma.enquiry.count({ where: { overallStatus: "LOST" } }),
    prisma.enquiryLineItem.groupBy({ by: ["trailStatus"], _count: { _all: true } }),
    prisma.quoteThread.count({
      where: {
        status: "WAITING_FOR_VENDOR",
        quotations: { none: {} },
        rfq: {
          status: { in: ["OPEN", "AWARDED"] },
          sentAt: {
            not: null,
            lt: new Date(now.getTime() - settings.alertRfqSlaHours * 3_600_000),
          },
        },
      },
    }),
    prisma.quotation.count({
      where: {
        isLatest: true,
        status: "SUBMITTED",
        validityDate: { gte: now, lte: expiryBefore },
      },
    }),
    salesAlerts(),
  ]);

  const stage = new Map(
    stageGroups.map((row) => [String(row.trailStatus), row._count._all]),
  );
  const sum = (keys: readonly string[]) =>
    keys.reduce((total, key) => total + (stage.get(key) ?? 0), 0);

  const pendingSourcing = sum(PENDING_STAGES);
  const rfqSent = sum(SENT_STAGES);
  const quotesReceived = sum(QUOTE_STAGES);
  const finalised = sum(FINAL_STAGES);
  const silentLines = alerts.filter((alert) => alert.kind === "NO_VENDOR_RESPONSE").length;

  return {
    counts: {
      newEnquiries,
      pendingSourcing,
      rfqSent,
      quotesReceived,
      finalised,
      lostEnquiries,
      overdueRfqs,
      expiringQuotations,
      needsAction: overdueRfqs + expiringQuotations + silentLines,
    },
    linesAtEachStage: Object.fromEntries(stage),
    thresholds: {
      alertRfqSlaHours: settings.alertRfqSlaHours,
      alertQuotationExpiryDays: settings.alertQuotationExpiryDays,
    },
    alerts,
  };
}

// --- Management ------------------------------------------------------------

export interface ManagementFilters {
  from?: Date;
  to?: Date;
  region?: string;
  craneCategory?: string;
  /** Sales reports are scoped to the user who created the enquiry; admin/management see all. */
  ownerId?: string;
}

export interface ManagementDashboard {
  filters: {
    from: string | null;
    to: string | null;
    region: string | null;
    craneCategory: string | null;
  };
  metrics: {
    enquiriesProcessed: number;
    linesProcessed: number;
    lostEnquiries: number;
    cancelledLines: number;
    lostOpportunityRate: number | null;
    vendorParticipationRate: number | null;
    rfqResponseRate: number | null;
    averageResponseTimeHours: number | null;
    rfqTurnaroundFirstHours: number | null;
    rfqTurnaroundLastHours: number | null;
    submittedQuotations: number;
    awardedQuotations: number;
    quotationConversionRate: number | null;
    averageMobilisationDistanceKm: number | null;
    averageTransportCost: number | null;
  };
  byRegion: Array<{ region: string | null; count: number }>;
  options: {
    regions: string[];
    craneCategories: Array<{ code: string; name: string }>;
  };
}

function percentage(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}

export async function managementDashboard(
  filters: ManagementFilters,
): Promise<ManagementDashboard> {
  const where = {
    ...(filters.from || filters.to
      ? {
          enquiryDate: {
            ...(filters.from ? { gte: filters.from } : {}),
            ...(filters.to ? { lte: filters.to } : {}),
          },
        }
      : {}),
    ...(filters.region ? { siteState: { is: { region: filters.region } } } : {}),
    ...(filters.ownerId ? { createdById: filters.ownerId } : {}),
  };

  const lineWhere = {
    enquiry: { is: where },
    ...(filters.craneCategory ? { craneTypeCode: filters.craneCategory } : {}),
  };

  const threadWhere = {
    rfq: {
      is: {
        enquiryLine: { is: lineWhere },
      },
    },
  };

  const [
    enquiriesProcessed,
    linesProcessed,
    lostEnquiries,
    cancelledLines,
    totalThreads,
    respondedThreads,
    quotedRows,
    rfqs,
    selectedQuotations,
    quotationStatuses,
    byStateCode,
    states,
    craneCategories,
  ] = await Promise.all([
    prisma.enquiry.count({ where }),
    prisma.enquiryLineItem.count({ where: lineWhere }),
    prisma.enquiry.count({ where: { ...where, overallStatus: "LOST" } }),
    prisma.enquiryLineItem.count({
      where: { ...lineWhere, trailStatus: "CANCELLED" },
    }),
    prisma.quoteThread.count({ where: threadWhere }),
    prisma.quoteThread.count({
      where: { ...threadWhere, quotations: { some: {} } },
    }),
    prisma.quotation.findMany({
      where: {
        isLatest: true,
        rfq: {
          is: {
            sentAt: { not: null },
            enquiryLine: { is: lineWhere },
          },
        },
      },
      select: {
        rfqId: true,
        submittedAt: true,
        rfq: { select: { sentAt: true } },
      },
      take: 10_000,
    }),
    prisma.rfq.findMany({
      where: {
        sentAt: { not: null },
        enquiryLine: { is: lineWhere },
      },
      select: { id: true, threads: { select: { id: true } } },
      take: 10_000,
    }),
    prisma.quotation.findMany({
      where: {
        isLatest: true,
        status: "AWARDED",
        rfq: { is: { enquiryLine: { is: lineWhere } } },
      },
      select: {
        distanceToSiteKm: true,
        mobilisationCharges: true,
        demobilisationCharges: true,
      },
      take: 10_000,
    }),
    prisma.quotation.groupBy({
      by: ["status"],
      where: {
        isLatest: true,
        rfq: { is: { enquiryLine: { is: lineWhere } } },
      },
      _count: { _all: true },
    }),
    // The enquiry no longer stores a region. The state's configured region is
    // the single source of truth, so group by state and fold into regions here.
    prisma.enquiry.groupBy({
      by: ["siteStateCode"],
      where,
      _count: { _all: true },
    }),
    prisma.state.findMany({ select: { code: true, region: true } }),
    prisma.craneType.findMany({
      select: { code: true, name: true },
      orderBy: { sortOrder: "asc" },
    }),
  ]);

  const responseHours = quotedRows
    .map((row) => {
      const sentAt = row.rfq.sentAt;
      if (!sentAt) return null;
      return (row.submittedAt.getTime() - sentAt.getTime()) / 3_600_000;
    })
    .filter((value): value is number => value !== null && value >= 0);

  const turnaroundByRfq = new Map<string, number[]>();
  for (const row of quotedRows) {
    const sentAt = row.rfq.sentAt;
    if (!sentAt) continue;
    const hours = (row.submittedAt.getTime() - sentAt.getTime()) / 3_600_000;
    if (hours < 0) continue;
    const list = turnaroundByRfq.get(row.rfqId) ?? [];
    list.push(hours);
    turnaroundByRfq.set(row.rfqId, list);
  }
  const firstResponses = [...turnaroundByRfq.values()].map((values) => Math.min(...values));
  const lastResponses = [...turnaroundByRfq.values()].map((values) => Math.max(...values));

  const submittedQuotations = quotationStatuses
    .filter((row) => row.status !== "WITHDRAWN")
    .reduce((total, row) => total + row._count._all, 0);
  const selectedQuotationCount = quotationStatuses
    .filter((row) => row.status === "AWARDED")
    .reduce((total, row) => total + row._count._all, 0);

  const distances = selectedQuotations
    .map((row) => (row.distanceToSiteKm === null ? null : Number(row.distanceToSiteKm)))
    .filter((value): value is number => value !== null);

  const transportCosts = selectedQuotations.map(
    (row) => Number(row.mobilisationCharges) + Number(row.demobilisationCharges),
  );

  const rfqsWithQuotes = rfqs.filter((rfq) => rfq.threads.length > 0).length;

  const regionByState = new Map(states.map((state) => [state.code, state.region ?? null]));
  const regionCounts = new Map<string | null, number>();
  for (const row of byStateCode) {
    const region = regionByState.get(row.siteStateCode) ?? null;
    regionCounts.set(region, (regionCounts.get(region) ?? 0) + row._count._all);
  }
  const byRegion = [...regionCounts.entries()]
    .map(([region, count]) => ({ region, count }))
    .sort((a, b) => b.count - a.count);
  const regions = [...new Set(states.map((state) => state.region).filter((r): r is string => Boolean(r)))]
    .sort((a, b) => a.localeCompare(b));

  return {
    filters: {
      from: filters.from ? filters.from.toISOString() : null,
      to: filters.to ? filters.to.toISOString() : null,
      region: filters.region ?? null,
      craneCategory: filters.craneCategory ?? null,
    },
    metrics: {
      enquiriesProcessed,
      linesProcessed,
      lostEnquiries,
      cancelledLines,
      // Lost opportunity: share of enquiries marked LOST in the period.
      lostOpportunityRate: percentage(lostEnquiries, enquiriesProcessed),
      vendorParticipationRate: percentage(respondedThreads, totalThreads),
      rfqResponseRate: percentage(rfqsWithQuotes, rfqs.length),
      averageResponseTimeHours: mean(responseHours),
      rfqTurnaroundFirstHours: mean(firstResponses),
      rfqTurnaroundLastHours: mean(lastResponses),
      submittedQuotations,
      awardedQuotations: selectedQuotationCount,
      quotationConversionRate: percentage(selectedQuotationCount, submittedQuotations),
      averageMobilisationDistanceKm: mean(distances),
      averageTransportCost: mean(transportCosts),
    },
    byRegion,
    options: { regions, craneCategories },
  };
}

/** The management view is read-only; a write must never reach it. */
export function assertManagementReadOnly(actor: AuthedRequest["user"]): void {
  if (actor.role === "management_viewer") {
    throw AppError.forbidden("Management Viewer accounts are read-only");
  }
}

