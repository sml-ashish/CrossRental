import { Prisma } from "../generated/prisma/client";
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

/** Full crane label for WhatsApp cards: never truncates the make or model. */
export function fullCraneLabel(crane: {
  craneCode?: string | null;
  make: string;
  model: string;
  capacityT: unknown;
}): string {
  const name = `${crane.make ?? ""} ${crane.model ?? ""}`.trim();
  return [crane.craneCode || null, name || null, `${Number(crane.capacityT)}T`]
    .filter(Boolean)
    .join(" ");
}

const vendorCounterInclude = {
  quotations: { orderBy: { version: "desc" as const }, take: 1 },
  crane: {
    select: {
      id: true,
      craneCode: true,
      make: true,
      model: true,
      capacityT: true,
      currentStatus: true,
      loadChartFileRef: true,
      loadChartFileName: true,
      typeOfCrane: { select: { name: true } },
    },
  },
  rfq: {
    select: {
      id: true,
      rfqNumber: true,
      status: true,
      startDateTbc: true,
      requiredStartDate: true,
      durationValue: true,
      durationUnit: true,
    },
  },
} satisfies Prisma.QuoteThreadInclude;

export type VendorCounterThread = Prisma.QuoteThreadGetPayload<{ include: typeof vendorCounterInclude }>;

export type VendorCounterCheck =
  | { ok: true; thread: VendorCounterThread; quote: VendorCounterThread["quotations"][number]; craneLabel: string }
  | { ok: false; reason: string; terminal: boolean };

/**
 * Single database-backed validator for every counter button and prompt.
 *
 * Deliberately never reads `WhatsAppConversation` state or a clock TTL: a counter
 * button stays valid as long as this thread belongs to this vendor's open RFQ,
 * is still `WAITING_FOR_VENDOR` on an SML counter, and (when the button carries a
 * counter `quotationId`) that counter is still the latest offer on the thread.
 */
export async function validateVendorCounter(
  threadId: string,
  vendorId: string,
  quotationId?: string,
): Promise<VendorCounterCheck> {
  if (!threadId || !vendorId) {
    return {
      ok: false,
      terminal: false,
      reason: 'That counter link could not be read. Reply "menu" to see your open RFQs and counters.',
    };
  }

  const thread = await prisma.quoteThread.findUnique({
    where: { id: threadId },
    include: vendorCounterInclude,
  });
  if (!thread || thread.vendorId !== vendorId) {
    return {
      ok: false,
      terminal: true,
      reason: 'That counter was not sent to you. Reply "menu" to see your own open RFQs and counters.',
    };
  }

  const recipient = await prisma.rfqVendorRecipient.findFirst({
    where: { rfqId: thread.rfqId, vendorId },
    select: { id: true },
  });
  if (!recipient) {
    return {
      ok: false,
      terminal: true,
      reason: 'This RFQ was not sent to your account, so this counter is not active for you. Reply "menu" for options.',
    };
  }

  if (thread.rfq.status !== "OPEN") {
    const rfqReason =
      thread.rfq.status === "AWARDED"
        ? "This RFQ has already been awarded"
        : thread.rfq.status === "CANCELLED"
          ? "SML has cancelled this RFQ"
          : thread.rfq.status === "EXPIRED"
            ? "This RFQ has expired"
            : "This RFQ is closed";
    return {
      ok: false,
      terminal: true,
      reason: `${rfqReason}, so this counter can no longer be actioned.`,
    };
  }

  if (thread.status === "VENDOR_ACCEPTED" || thread.status === "AWARDED") {
    return {
      ok: false,
      terminal: true,
      reason: "You have already accepted SML's counter for this crane. It is with SML for the award decision.",
    };
  }
  if (thread.status === "CLOSED") {
    return {
      ok: false,
      terminal: true,
      reason:
        thread.closedReason === "DECLINED_BY_VENDOR"
          ? "You have already declined SML's counter for this crane, so it is no longer active."
          : "This crane quote has been closed, so SML's counter is no longer active.",
    };
  }

  const latest = thread.quotations[0];
  if (thread.status !== "WAITING_FOR_VENDOR" || latest?.offeredBy !== "SML") {
    if (latest?.offeredBy === "VENDOR" || thread.status === "WAITING_FOR_SML") {
      return {
        ok: false,
        terminal: true,
        reason: "Your revised offer is with SML now, so there is no SML counter waiting for your response on this crane.",
      };
    }
    return {
      ok: false,
      terminal: true,
      reason: "There is no counter from SML waiting for your response on this crane right now.",
    };
  }

  if (quotationId && latest.id !== quotationId) {
    return {
      ok: false,
      terminal: false,
      reason: "That counter was replaced by a newer one. Please review SML's latest counter below.",
    };
  }

  return {
    ok: true,
    thread,
    quote: latest,
    craneLabel: fullCraneLabel(thread.crane),
  };
}
