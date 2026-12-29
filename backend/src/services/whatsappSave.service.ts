import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { recordAudit } from "./audit.service";
import { createCrane } from "./crane.service";
import { ensureThreadForCrane, previewOffer, appendOffer } from "./thread.service";
import { downloadWhatsAppMedia } from "./whatsapp.service";

/**
 * Single save/validation path for WhatsApp add-crane and quote tasks, whether
 * the inputs arrived inside a Flow or one question at a time in chat.
 *
 * Both modes receive the same field names, go through the portal's zod schemas
 * and services (`createCrane`, `previewOffer`, `appendOffer`), and write the
 * same audit entries. Neither mode sends messages here — callers send one final
 * confirmation after these helpers resolve.
 */

export interface WhatsAppFileRef {
  id: string;
  fileName?: string | null;
  mimeType?: string | null;
}

export interface WhatsAppActor {
  id: string;
  email?: string | null;
  role: string;
  vendorId?: string | null;
}

export type WhatsAppSource = "whatsapp_flow" | "whatsapp_chat";

/**
 * Meta's DocumentPicker / PhotoPicker value arrives in `nfm_reply.response_json`
 * either as an array of `{ id, file_name, mime_type, sha256 }` or as a JSON
 * string of that array when the Flow has no data endpoint.
 */
export function parseFlowFiles(value: unknown): WhatsAppFileRef[] {
  if (value === undefined || value === null || value === "") return [];
  let parsed: unknown = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => ({
      id: String(item.id ?? item.media_id ?? ""),
      fileName: typeof item.file_name === "string" ? item.file_name : null,
      mimeType: typeof item.mime_type === "string" ? item.mime_type : null,
    }))
    .filter((item) => item.id !== "");
}

/** Maps a Flow completion payload to the same camelCase shape the chat wizard collects. */
export function normalizeAddCraneFlowPayload(flow: Record<string, any>, vendorId: string) {
  const optionalString = (value: unknown) => {
    const text = String(value ?? "").trim();
    return text === "" ? undefined : text;
  };
  return {
    typeOfCraneCode: String(flow.typeOfCraneCode ?? "").trim(),
    make: String(flow.make ?? "").trim(),
    model: String(flow.model ?? "").trim(),
    capacityT: flow.capacityT,
    mainBoomM: flow.mainBoomM,
    yom: flow.yom,
    serialRegistrationNo: String(flow.serialRegistrationNo ?? "").trim(),
    currentStatus: optionalString(flow.currentStatus) ?? undefined,
    availableFrom: optionalString(flow.availableFrom) ?? null,
    // Location is collected inside the Flow in this order: state, city, pincode.
    stateCode: String(flow.stateCode ?? "").trim().toUpperCase(),
    currentLocation: String(flow.currentLocation ?? "").trim(),
    pincode: optionalString(flow.pincode) ?? null,
    vendorId,
  };
}

/** Maps a Flow completion payload to the portal's `previewOfferSchema` shape. */
export function normalizeQuoteFlowPayload(flow: Record<string, any>) {
  const optionalString = (value: unknown) => {
    const text = String(value ?? "").trim();
    return text === "" ? undefined : text;
  };
  const charge = (value: unknown) => {
    const text = String(value ?? "").trim();
    return text === "" ? 0 : text;
  };
  return {
    rentalRate: flow.rentalRate,
    rateBasis: optionalString(flow.rateBasis) ?? "PER_MONTH",
    mobilisationCharges: charge(flow.mobilisationCharges),
    demobilisationCharges: charge(flow.demobilisationCharges),
    taxBasis: optionalString(flow.taxBasis) ?? "EXCLUSIVE_OF_GST",
    availabilityConfirmed: optionalString(flow.availabilityConfirmed) ?? "true",
    availableFrom: optionalString(flow.availableFrom) ?? null,
    deviationText: optionalString(flow.deviationText) ?? null,
    message: optionalString(flow.message) ?? null,
    onBehalfOfVendor: false,
  };
}

/** User-facing message from an AppError's field details (never a stack trace). */
export function friendlyError(err: any, fallback = "Something went wrong."): string {
  return err?.details?.[0]?.message || err?.message || fallback;
}

/** Downloads and stores one WhatsApp media id as the crane's load chart. */
export async function storeLoadChartForCrane(
  craneId: string,
  file: WhatsAppFileRef,
  actor: WhatsAppActor,
  source: WhatsAppSource,
): Promise<boolean> {
  const stored = await downloadWhatsAppMedia(file.id, file.fileName);
  if (!stored) return false;
  await prisma.crane.update({
    where: { id: craneId },
    data: {
      loadChartFileRef: stored.fileRef,
      loadChartFileName: stored.fileName,
      loadChartMimeType: stored.mimeType,
      loadChartSizeBytes: stored.sizeBytes,
    },
  });
  await recordAudit({
    action: "whatsapp.load_chart_uploaded",
    entity: "crane",
    entityId: craneId,
    actor: actor as any,
    newValue: { source, fileName: stored.fileName, mimeType: stored.mimeType, sizeBytes: stored.sizeBytes },
  }).catch(() => null);
  return true;
}

export async function saveCraneFromWhatsApp(input: {
  payload: Record<string, unknown>;
  loadChart?: WhatsAppFileRef | null;
  actor: WhatsAppActor;
  vendorId: string;
  phone: string;
  source: WhatsAppSource;
}) {
  // Same zod validation, geocoding, crane-code allocation and audit as the portal.
  const crane = await createCrane(input.payload as any, input.actor as any);
  let loadChartStored = false;
  if (input.loadChart) {
    loadChartStored = await storeLoadChartForCrane(crane.id, input.loadChart, input.actor, input.source);
  }
  await recordAudit({
    action: "whatsapp.crane_created",
    entity: "crane",
    entityId: crane.id,
    actor: input.actor as any,
    newValue: { source: input.source, phone: input.phone, loadChartStored },
  }).catch(() => null);
  return { crane, loadChartStored };
}

export async function submitQuoteFromWhatsApp(input: {
  rfqId: string;
  craneId: string;
  offer: Record<string, unknown>;
  loadChart?: WhatsAppFileRef | null;
  actor: WhatsAppActor;
  vendorId: string;
  source: WhatsAppSource;
}) {
  const crane = await prisma.crane.findFirst({
    where: { id: input.craneId, vendorId: input.vendorId },
    select: { id: true, craneCode: true, make: true, model: true, loadChartFileRef: true },
  });
  if (!crane) throw new Error("Crane not found in your fleet.");

  // A vendor's offer requires a load chart on file (thread.service.ts). Uploads
  // picked inside the Flow/chat are saved before previewOffer/appendOffer so the
  // task finishes in one mode with no follow-up in the other.
  if (input.loadChart) {
    await storeLoadChartForCrane(crane.id, input.loadChart, input.actor, input.source);
  }

  await ensureThreadForCrane(input.rfqId, input.vendorId, crane.id);
  const thread = await prisma.quoteThread.findUnique({
    where: { rfqId_vendorId_craneId: { rfqId: input.rfqId, vendorId: input.vendorId, craneId: crane.id } },
    select: {
      id: true,
      version: true,
      status: true,
      quotations: { orderBy: { version: "desc" }, take: 1, select: { offeredBy: true } },
    },
  });
  if (!thread) throw new Error("Quote thread not found.");
  const action = thread.quotations[0]?.offeredBy === "VENDOR" ? "update_offer" : "send_quote";
  const preview: any = await previewOffer(thread.id, input.actor as any, input.offer);
  await appendOffer(thread.id, input.actor as any, action as any, {
    ...input.offer,
    source: "WHATSAPP",
    expectedVersion: thread.version,
    acknowledgeWarnings: true,
  });
  return {
    action,
    craneLabel: crane.craneCode ?? `${crane.make} ${crane.model}`,
    total: preview?.result?.totalQuotedValue ?? preview?.totalQuotedValue,
    warnings: (preview?.result?.warnings ?? preview?.warnings ?? []) as Array<{ message: string }>,
    source: input.source,
  };
}

export async function recordRfqNotAvailable(input: {
  rfqId: string;
  vendorId: string;
  reason: string;
  actor: WhatsAppActor;
  source: WhatsAppSource;
}) {
  // Permission gate: only an open RFQ addressed to this vendor can be declined.
  const rfq = await prisma.rfq.findFirst({
    where: { id: input.rfqId, status: "OPEN", recipients: { some: { vendorId: input.vendorId } } },
    select: { id: true },
  });
  if (!rfq) throw new AppError("That RFQ is not open to your vendor account.", 404, "NOT_FOUND");
  const reason = input.reason.trim() || "Not available";
  await prisma.rfqVendorResponse.upsert({
    where: { rfqId_vendorId_status: { rfqId: input.rfqId, vendorId: input.vendorId, status: "NOT_AVAILABLE" } },
    create: { rfqId: input.rfqId, vendorId: input.vendorId, status: "NOT_AVAILABLE", reason, channel: "WHATSAPP", createdById: input.actor.id },
    update: { reason, createdById: input.actor.id },
  } as any).catch(async () => {
    await prisma.rfqVendorResponse.create({
      data: { rfqId: input.rfqId, vendorId: input.vendorId, status: "NOT_AVAILABLE", reason, channel: "WHATSAPP", createdById: input.actor.id },
    } as any).catch(() => null);
  });
  await recordAudit({
    action: "whatsapp.rfq_not_available",
    entity: "rfq",
    entityId: input.rfqId,
    actor: input.actor as any,
    newValue: { vendorId: input.vendorId, reason, channel: input.source },
  }).catch(() => null);
  return reason;
}
