import crypto from "crypto";
import { prisma } from "../lib/database";
import { env } from "../config/env";
import { VENDOR_SELECTABLE_STATUSES, CRANE_STATUS_LABELS } from "../lib/craneStatus";
import { quoteBlockers } from "./quotation.service";
import { withinBestFitCapacity } from "./candidate.service";
import { findOverlappingReservation, reservationWindowForRfq } from "./reservations.service";
import { mergeTaggedCraneIds } from "./rfq-snapshot";
import { formatQuoteCraneRow } from "./whatsappFormat.service";

export function createFlowToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}
export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function issueFlowToken(input: { vendorId: string; phone: string; rfqId?: string | null; purpose: "add_crane" | "quote"; ttlMinutes?: number }) {
  const token = createFlowToken();
  const expiresAt = new Date(Date.now() + (input.ttlMinutes ?? 60) * 60 * 1000);
  await prisma.whatsAppFlowToken.create({
    data: { tokenHash: hashToken(token), vendorId: input.vendorId, rfqId: input.rfqId ?? null, phone: input.phone, purpose: input.purpose, expiresAt },
  });
  return { token, expiresAt };
}

export async function consumeFlowToken(token: string, expected: { vendorId?: string; phone?: string; purpose?: string; rfqId?: string | null }) {
  const row = await prisma.whatsAppFlowToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row) return null;
  if (row.usedAt || row.expiresAt < new Date()) return null;
  if (expected.vendorId && row.vendorId !== expected.vendorId) return null;
  if (expected.phone && row.phone !== expected.phone) return null;
  if (expected.purpose && row.purpose !== expected.purpose) return null;
  if (expected.rfqId !== undefined && row.rfqId !== expected.rfqId) return null;
  await prisma.whatsAppFlowToken.update({ where: { id: row.id }, data: { usedAt: new Date() } });
  return row;
}

export async function getAddCraneFlowData() {
  const [types, states] = await Promise.all([
    prisma.craneType.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } }),
    prisma.state.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const statuses = VENDOR_SELECTABLE_STATUSES.map((s) => ({ id: s, title: CRANE_STATUS_LABELS[s] ?? s }));
  return {
    crane_types: types.map((t) => ({ id: t.code, title: t.name })),
    states: states.map((s) => ({ id: s.code, title: s.name })),
    statuses,
  };
}

export function flowConfigured(kind: "add_crane" | "quote") {
  return kind === "add_crane" ? Boolean(env.whatsapp.addCraneFlowId) : Boolean(env.whatsapp.quoteFlowId);
}

/**
 * The crane list a quote Flow (template button or interactive message) receives,
 * plus a fresh single-use `flow_token`.
 *
 * Reuses the portal's own quote rules: only the requested crane type, no status
 * blockers (`quoteBlockers`), and no ACTIVE reservation overlapping the RFQ's
 * window (`findOverlappingReservation`). Suggested/tagged cranes come first,
 * followed by the vendor's other eligible cranes, capped at Meta's 29-row list
 * limit with `not_available` appended.
 */
/**
 * Portal-eligible cranes for one RFQ × vendor, formatted for quote pickers.
 * Shared by Flow and chat so both use the exact same eligibility and ordering.
 */
export async function buildQuoteCraneOptions(input: {
  vendorId: string;
  rfqId: string;
}) {
  const rfq = await prisma.rfq.findFirst({
    where: { id: input.rfqId, status: "OPEN", recipients: { some: { vendorId: input.vendorId } } },
    select: {
      id: true,
      rfqNumber: true,
      craneType: true,
      craneTypeRef: { select: { name: true } },
      capacityT: true,
      requiredStartDate: true,
      startDateTbc: true,
      durationValue: true,
      durationUnit: true,
    },
  });
  if (!rfq) return null;

  const recipient = await prisma.rfqVendorRecipient.findUnique({
    where: { rfqId_vendorId: { rfqId: input.rfqId, vendorId: input.vendorId } },
    select: { candidateSnapshot: true },
  });
  const taggedIds = new Set(mergeTaggedCraneIds(recipient?.candidateSnapshot, []));

  // Same capacity rule as the portal's matchFleet: a missing capacity means
  // "any tonnage of this type"; otherwise the crane must have capacity
  // ≥ (required − 50 T), with no upper bound.
  const requiredCapacity =
    rfq.capacityT === null || rfq.capacityT === undefined || !Number.isFinite(Number(rfq.capacityT))
      ? null
      : Number(rfq.capacityT);

  const cranes = await prisma.crane.findMany({
    where: {
      vendorId: input.vendorId,
      isActive: true,
      typeOfCraneCode: rfq.craneType,
    },
    select: {
      id: true,
      craneCode: true,
      make: true,
      model: true,
      capacityT: true,
      currentStatus: true,
      availableFrom: true,
      loadChartFileRef: true,
      typeOfCraneCode: true,
      typeOfCrane: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  const window = reservationWindowForRfq(rfq as any);
  const eligible: typeof cranes = [];
  for (const crane of cranes) {
    if (requiredCapacity !== null && !withinBestFitCapacity(requiredCapacity, Number(crane.capacityT))) continue;
    if (quoteBlockers(rfq as any, crane as any).length > 0) continue;
    if (window) {
      const clash = await findOverlappingReservation(crane.id, window.start, window.end);
      if (clash) continue;
    }
    eligible.push(crane);
  }

  const sorted = eligible.sort(
    (a, b) => Number(taggedIds.has(b.id)) - Number(taggedIds.has(a.id)),
  );
  const eligibleOptions = sorted.map((crane) => ({
    id: crane.id,
    ...formatQuoteCraneRow(crane as any, { tagged: taggedIds.has(crane.id), maxTitle: 30, maxDescription: 300 }),
  }));
  const suggestedOption = eligibleOptions.find((option) => sorted.find((c) => c.id === option.id) && taggedIds.has(option.id)) ?? null;
  return { eligibleOptions, suggestedOption, rfq };
}

export async function buildQuoteFlowCraneList(input: {
  vendorId: string;
  phone: string;
  rfqId: string;
}) {
  const built = await buildQuoteCraneOptions({ vendorId: input.vendorId, rfqId: input.rfqId });
  if (!built) return null;
  const { token } = await issueFlowToken({
    vendorId: input.vendorId,
    phone: input.phone,
    rfqId: input.rfqId,
    purpose: "quote",
  });
  // Flow dropdowns are capped at 30 rows (29 cranes + "Not available"); chat
  // uses the full eligibleOptions list with paging.
  const craneList = [
    ...built.eligibleOptions.slice(0, 29),
    { id: "not_available", title: "Not available", description: "I cannot quote this RFQ" },
  ];
  return { token, craneList, ...built };
}
