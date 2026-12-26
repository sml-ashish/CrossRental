import { prisma } from "../lib/database";
import { env } from "../config/env";
import type { Prisma } from "../generated/prisma/client";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import { recordAudit } from "./audit.service";
import {
  closeOpenThreadsForRfq,
  ensureThreadsForRfq,
  notifyThreadsClosed,
} from "./thread.service";
import { nextRfqNumber } from "./rfqNumber.service";
import { mergeTaggedCraneIds, taggedCraneIdsOf } from "./rfq-snapshot";
import { candidatesForRfq, daysSince, type CandidateCrane } from "./candidate.service";
import { getSettings } from "../utils/settings";
import { invalidateDistancesFrom } from "./distance.service";
import { onRfqSent } from "./enquiryTrail.service";
import { tryGeocode, isInsideIndia, type GeoPoint } from "../lib/geo";
import {
  RFQ_LINE_FIELD_SELECT,
  RFQ_HEADER_TERMS_SELECT,
  mergeLineFieldSelection,
} from "../lib/rfq-line-fields";
import { sendTemplate } from "./email.service";
import { emailReplyBlock, replyAddressFor } from "./replyAddress.service";
import {
  formatCapacityT,
  formatCraneTypeLabel,
  formatDate,
  formatDateTime,
  formatItemReference,
} from "../lib/emailFormat";
import {
  isWhatsAppConfigured,
  normaliseWhatsAppNumber,
  sendWhatsAppTemplate,
} from "./whatsapp.service";
import {
  createRfqSchema,
  updateRfqSchema,
  sendRfqSchema,
  cancelRfqSchema,
  confirmSitePinSchema,
  listRfqsQuerySchema,
  listApprovedVendorsQuerySchema,
  candidateQuerySchema,
  type CreateRfqInput,
  type UpdateRfqInput,
  type SendRfqInput,
  type CancelRfqInput,
  type ConfirmSitePinInput,
  type ListRfqsQuery,
  type ListApprovedVendorsQuery,
  type CandidateQuery,
} from "../validation/rfqFields";
import type { RfqLineFieldKey } from "../validation/enquiryFields";
import {
  CoordinateSource,
  DistanceMethod,
  DurationUnit,
  EnquiryLineTrailStatus,
  MessageChannel,
  OfferParty,
  OnboardingStatus,
  RfqStatus,
  ThreadStatus,
} from "../generated/prisma/client";

/**
 * Internal RFQ creation, dispatch and tracking (brief 7.9, with the rules of 6.7).
 *
 * Four things shape this file.
 *
 * **Only internal users get here.** Every function requires `rfq:create`,
 * `rfq:dispatch` or `rfq:track`, which no vendor role holds. The vendor inbox
 * (M5) reads recipients, not this file — a vendor never receives an `Rfq` by id,
 * they receive their own `RfqVendorRecipient` scoped by their token.
 *
 * **Recipient addresses are resolved here, never taken from the client.** Brief
 * 6.7 restricts recipients to approved vendors with an active user, so
 * `vendorIds` go in and that vendor's own active addresses come out. A client
 * that posts an arbitrary address list is ignored, because otherwise the RFQ —
 * which carries the requirement, the deadline and the customer's terms — could
 * be mailed to anyone.
 *
 * **One bad address does not sink the send.** Every recipient is attempted even
 * if an earlier one fails, and the RFQ is still marked Sent because it *was*
 * dispatched. Individual mail outcomes live in EmailLog; the recipient row only
 * records who was selected and how they responded.
 *
 * **Snapshots are never recomputed.** Brief 6.9 stores the candidates and
 * distances shown at send time, because cranes move and re-deriving them later
 * would quietly rewrite history about what a vendor was offered.
 */

export interface Actor {
  id: string;
  email: string;
  role: AuthedRequest["user"]["role"];
  vendorId: string | null;
}

function auditActor(actor: Actor): AuthedRequest["user"] {
  return {
    id: actor.id,
    email: actor.email,
    role: actor.role,
    vendorId: actor.vendorId,
  } as AuthedRequest["user"];
}

/** Every RFQ function is internal-only; this makes that explicit in one place. */
function assertInternal(actor: Actor): void {
  if (actor.role !== "admin_user" && actor.role !== "sales_user") {
    throw AppError.forbidden("Only SML staff can work with RFQs");
  }
}

const RFQ_SELECT = {
  id: true,
  rfqNumber: true,
  enquiryNo: true,
  lineNo: true,
  enquiryLineId: true,
  craneType: true,
  capacityT: true,
  capacityNote: true,
  applicationDescription: true,
  loadDescription: true,
  includedLineFields: true,
  mainBoomM: true,
  jibLengthM: true,
  liftLoadT: true,
  liftHeightM: true,
  workingRadiusM: true,
  fixedJibM: true,
  luffingJibM: true,
  windJibM: true,
  startDateTbc: true,
  workingDaysPerMonth: true,
  quantity: true,
  siteLocation: true,
  siteStateCode: true,
  sitePincode: true,
  siteLatitude: true,
  siteLongitude: true,
  siteCoordinateSource: true,
  requiredStartDate: true,
  durationValue: true,
  durationUnit: true,
  configuration: true,
  otCharges: true,
  breakdownTerms: true,
  dieselScope: true,
  workingHoursShift: true,
  craneAgeCriteriaYears: true,
  accommodationConveyance: true,
  paymentTerms: true,
  mobilisationTerms: true,
  supportCrane: true,
  steelMatsGroundPrep: true,
  ehsHrRequirements: true,
  insuranceTerms: true,
  extensionClause: true,
  notes: true,
  commercialTermsExtra: true,
  smlContactName: true,
  smlContactMobile: true,
  smlContactEmail: true,
  status: true,
  cancelledAt: true,
  cancelReason: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  sentAt: true,
  channels: true,
  siteState: { select: { name: true } },
  craneTypeRef: { select: { name: true } },
  createdBy: { select: { id: true, email: true, fullName: true } },
} as const;

type RfqRow = {
  id: string;
  rfqNumber: string;
  enquiryLineId: string | null;
  includedLineFields: RfqLineFieldKey[];
  capacityT: unknown;
  siteLatitude: unknown;
  siteLongitude: unknown;
  sitePincode: string | null;
  siteCoordinateSource: CoordinateSource | null;
  siteLocation: string;
  siteStateCode: string;
  requiredStartDate: Date;
  status: string;
};

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** View shape for the tracking list. Decimals become numbers; nothing else changes. */
export function toRfqView(row: Record<string, unknown>) {
  return {
    ...row,
    capacityT: num(row.capacityT) ?? 0,
    mainBoomM: num(row.mainBoomM),
    jibLengthM: num(row.jibLengthM),
    liftLoadT: num(row.liftLoadT),
    liftHeightM: num(row.liftHeightM),
    workingRadiusM: num(row.workingRadiusM),
    fixedJibM: num(row.fixedJibM),
    luffingJibM: num(row.luffingJibM),
    windJibM: num(row.windJibM),
    durationValue: num(row.durationValue) ?? 0,
    siteLatitude: num(row.siteLatitude),
    siteLongitude: num(row.siteLongitude),
    siteLocationUnverified:
      num(row.siteLatitude) === null || num(row.siteLongitude) === null,
  };
}

/**
 * Resolve the job-site pin (brief 6.9).
 *
 * A pin supplied by the caller wins outright — either one the sales user
 * confirmed, or one inherited from the source enquiry's already-geocoded site.
 * A fresh lookup must not overwrite either. Otherwise the site is geocoded, and
 * a failure is not fatal: the RFQ saves without coordinates and the picker says
 * distances are unavailable until someone confirms the pin.
 */
async function resolveSite(input: {
  siteLocation: string;
  siteStateCode: string;
  sitePincode: string | null;
  siteLatitude?: number | null;
  siteLongitude?: number | null;
  /**
   * Set when the pin was inherited from another record (an enquiry line's
   * geocoded site) rather than confirmed by the user on this RFQ. Keeps the
   * provenance instead of relabelling a provider pin as `manual`.
   */
  siteCoordinateSource?: CoordinateSource | null;
  stateName: string;
}): Promise<{
  siteLatitude: number | null;
  siteLongitude: number | null;
  siteCoordinateSource: CoordinateSource | null;
}> {
  if (input.siteLatitude != null && input.siteLongitude != null) {
    return {
      siteLatitude: input.siteLatitude,
      siteLongitude: input.siteLongitude,
      siteCoordinateSource: input.siteCoordinateSource ?? CoordinateSource.manual,
    };
  }

  const result = await tryGeocode({
    location: input.siteLocation,
    state: input.stateName,
    pincode: input.sitePincode,
  });

  if (!result.ok)
    return {
      siteLatitude: null,
      siteLongitude: null,
      siteCoordinateSource: null,
    };

  // The schema stores *how* the point was obtained, not which vendor supplied it:
  // anything a provider returned is `auto`, anything a human confirmed is
  // `manual`. Crane.geocodedBy carries the provider name; the RFQ header has no
  // such column, so the distinction that matters here is human versus machine.
  return {
    siteLatitude: result.point.lat,
    siteLongitude: result.point.lng,
    siteCoordinateSource: CoordinateSource.auto,
  };
}

/**
 * The commercial-terms and SML-contact columns (brief 5.4).
 *
 * Extracted because create and update were writing the same fields twice, and
 * a list that appears twice is a list that will drift: the day a term is added
 * to the schema, one copy is missed and the field silently stops being editable
 * on drafts.
 */
function termColumns(input: CreateRfqInput | UpdateRfqInput) {
  return {
    otCharges: input.otCharges,
    breakdownTerms: input.breakdownTerms,
    dieselScope: input.dieselScope,
    workingHoursShift: input.workingHoursShift,
    craneAgeCriteriaYears: input.craneAgeCriteriaYears,
    accommodationConveyance: input.accommodationConveyance,
    paymentTerms: input.paymentTerms,
    mobilisationTerms: input.mobilisationTerms,
    supportCrane: input.supportCrane,
    steelMatsGroundPrep: input.steelMatsGroundPrep,
    ehsHrRequirements: input.ehsHrRequirements,
    insuranceTerms: input.insuranceTerms,
    extensionClause: input.extensionClause,
    notes: input.notes,
    commercialTermsExtra: (input.commercialTermsExtra ??
      undefined) as Prisma.InputJsonValue | undefined,
    smlContactName: input.smlContactName,
    smlContactMobile: input.smlContactMobile,
    smlContactEmail: input.smlContactEmail,
  };
}

/** The crane type must exist, or the candidate picker silently matches nothing. */
async function assertCraneType(code: string): Promise<void> {
  const found = await prisma.craneType.findUnique({
    where: { code },
    select: { code: true },
  });
  if (!found) {
    throw AppError.badRequest(`"${code}" is not a known crane type`);
  }
}

async function stateNameOf(code: string): Promise<string> {
  const state = await prisma.state.findUnique({
    where: { code },
    select: { name: true },
  });
  if (!state) throw AppError.badRequest(`"${code}" is not a known state`);
  return state.name;
}

// --- create / update ------------------------------------------------------

/**
 * Resolve the enquiry line an RFQ is being raised against.
 *
 * Returns the enquiry number and line number *from the line itself*, so the two
 * snapshot columns can never drift from the line they claim to belong to. A
 * cancelled line is refused here as well as in the workspace UI: the trail has
 * already ended, and an RFQ against it would be untraceable.
 */
async function lineIdentityOf(enquiryLineId: string) {
  const line = await prisma.enquiryLineItem.findUnique({
    where: { id: enquiryLineId },
    select: {
      lineNo: true,
      cancelledAt: true,
      trailStatus: true,
      enquiry: { select: { enquiryNo: true } },
    },
  });
  if (!line) throw AppError.badRequest("That enquiry item does not exist");
  if (line.cancelledAt) {
    throw AppError.badRequest(
      "That enquiry item is cancelled — raise the RFQ from an active item",
    );
  }
  // Sourcing has ended for these; a new RFQ would reopen a closed trail.
  if (
    line.trailStatus === EnquiryLineTrailStatus.VENDOR_FINALISED ||
    line.trailStatus === EnquiryLineTrailStatus.BOOKED ||
    line.trailStatus === EnquiryLineTrailStatus.CLOSED ||
    line.trailStatus === EnquiryLineTrailStatus.FULFILLED_INTERNALLY
  ) {
    throw AppError.badRequest(
      "That enquiry item is already finalised — raise the RFQ from an item still in sourcing",
    );
  }
  return {
    enquiryNo: line.enquiry.enquiryNo,
    lineNo: String(line.lineNo),
  };
}

/**
 * The one RFQ per line rule. A cancelled RFQ is history, not a live sourcing
 * action: it never blocks a replacement, and it never changes the line. Only
 * DRAFT, OPEN and AWARDED RFQs hold the line.
 */
async function findLiveRfqForLine(enquiryLineId: string) {
  return prisma.rfq.findFirst({
    where: { enquiryLineId, status: { not: RfqStatus.CANCELLED } },
    select: { rfqNumber: true },
  });
}

export async function createRfq(
  raw: unknown,
  actor: Actor,
  options: { siteCoordinateSource?: CoordinateSource | null } = {},
) {
  assertInternal(actor);
  const input: CreateRfqInput = createRfqSchema.parse(raw);
  await assertCraneType(input.craneType);

  // An RFQ raised from an enquiry line copies the enquiry's site — city, state,
  // PIN and map pin — so the two can never drift apart. The caller's own site
  // fields are ignored for a line-linked RFQ.
  let siteInput = input;
  if (input.enquiryLineId) {
    const line = await prisma.enquiryLineItem.findUnique({
      where: { id: input.enquiryLineId },
      select: {
        enquiry: {
          select: {
            shipToCity: true,
            siteStateCode: true,
          },
        },
      },
    });
    const enquiry = line?.enquiry;
    if (enquiry) {
      // The enquiry copies only the city and state. It no longer carries a PIN
      // or map pin, so the RFQ resolves its own site point from the city via
      // the geocoder / city-centre fallbacks (or a pin the caller supplied).
      siteInput = {
        ...input,
        siteLocation: enquiry.shipToCity,
        siteStateCode: enquiry.siteStateCode,
      };
    }
  }
  const stateName = await stateNameOf(siteInput.siteStateCode);

  // The line is the source of truth when supplied; the legacy SAP pair is only
  // a fallback for callers that arrive without a native line.
  const identity = input.enquiryLineId
    ? await lineIdentityOf(input.enquiryLineId)
    : { enquiryNo: input.enquiryNo, lineNo: input.lineNo };
  if (!identity.enquiryNo || !identity.lineNo) {
    throw AppError.badRequest("Choose the enquiry item this RFQ is for");
  }
  if (input.enquiryLineId) {
    const existing = await findLiveRfqForLine(input.enquiryLineId);
    if (existing) {
      throw AppError.conflict(
        `This enquiry item already has ${existing.rfqNumber}. Open that RFQ instead of raising another.`,
      );
    }
  }

  const site = await resolveSite({
    siteLocation: siteInput.siteLocation,
    siteStateCode: siteInput.siteStateCode,
    sitePincode: siteInput.sitePincode,
    siteLatitude: siteInput.siteLatitude ?? null,
    siteLongitude: siteInput.siteLongitude ?? null,
    siteCoordinateSource: options.siteCoordinateSource,
    stateName,
  });

  const rfqNumber = await nextRfqNumber();

  // Annotated rather than inlined: this payload mixes scalar foreign keys with
  // plain columns, and Prisma resolves an inline literal against its
  // checked/unchecked XOR, which reports keys the payload legitimately has.
  const data: Prisma.RfqUncheckedCreateInput = {
    rfqNumber,
    enquiryNo: identity.enquiryNo,
    lineNo: identity.lineNo,
    enquiryLineId: input.enquiryLineId ?? null,
    craneType: input.craneType,
    capacityT: input.capacityT,
    capacityNote: input.capacityNote,
    applicationDescription: input.applicationDescription,
    loadDescription: input.loadDescription,
    includedLineFields: input.includedLineFields ?? [],
    mainBoomM: input.mainBoomM ?? null,
    jibLengthM: input.jibLengthM ?? null,
    liftLoadT: input.liftLoadT ?? null,
    liftHeightM: input.liftHeightM ?? null,
    workingRadiusM: input.workingRadiusM ?? null,
    fixedJibM: input.fixedJibM ?? null,
    luffingJibM: input.luffingJibM ?? null,
    windJibM: input.windJibM ?? null,
    startDateTbc: input.startDateTbc,
    workingDaysPerMonth: input.workingDaysPerMonth ?? null,
    quantity: input.quantity,
    siteLocation: siteInput.siteLocation,
    siteStateCode: siteInput.siteStateCode,
    sitePincode: siteInput.sitePincode,
    siteLatitude: site.siteLatitude,
    siteLongitude: site.siteLongitude,
    siteCoordinateSource: site.siteCoordinateSource,
    requiredStartDate: input.requiredStartDate,
    durationValue: input.durationValue,
    durationUnit: input.durationUnit,
    configuration: input.configuration,
    status: RfqStatus.DRAFT,
    createdById: actor.id,
    ...termColumns(input),
  };

  const row = await prisma.rfq.create({ data, select: RFQ_SELECT });

  await recordAudit({
    entity: "rfq",
    entityId: row.id,
    action: "create",
    newValue: { rfqNumber, status: RfqStatus.DRAFT },
    actor: auditActor(actor),
  });

  return toRfqView(row);
}

export async function updateRfq(rfqId: string, raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input: UpdateRfqInput = updateRfqSchema.parse(raw);
  const existing = await loadRfq(rfqId);

  // Only a draft is editable. Once sent, the requirement is in vendor inboxes and
  // changing it silently would invalidate quotations already being prepared.
  if (existing.status !== RfqStatus.DRAFT) {
    throw AppError.conflict(
      existing.status === RfqStatus.AWARDED
        ? "This RFQ has been awarded, so it can no longer be edited."
        : existing.status === RfqStatus.CANCELLED
          ? "This RFQ is cancelled, so it can no longer be edited."
          : "This RFQ has been sent to vendors, so it can no longer be edited. Cancel it and raise a new one.",
    );
  }

  await assertCraneType(input.craneType);
  const stateName = await stateNameOf(input.siteStateCode);

  // Re-geocode when the site text moved and the user supplied no new pin, keeping
  // the same precedence as M3's crane rule.
  const siteChanged =
    input.siteLocation !== existing.siteLocation ||
    input.siteStateCode !== existing.siteStateCode ||
    input.sitePincode !== existing.sitePincode;
  const hasNewPin = input.siteLatitude != null && input.siteLongitude != null;
  const site =
    siteChanged && !hasNewPin
      ? await resolveSite({
          siteLocation: input.siteLocation,
          siteStateCode: input.siteStateCode,
          sitePincode: input.sitePincode,
          stateName,
        })
      : hasNewPin
        ? await resolveSite({
            siteLocation: input.siteLocation,
            siteStateCode: input.siteStateCode,
            sitePincode: input.sitePincode,
            siteLatitude: input.siteLatitude,
            siteLongitude: input.siteLongitude,
            stateName,
          })
        : {
            siteLatitude: num(existing.siteLatitude),
            siteLongitude: num(existing.siteLongitude),
            siteCoordinateSource: existing.siteCoordinateSource,
          };

  // The site moved, so every distance cached from the *old* pin is now wrong,
  // and any distance already cached from the new pin may predate the move.
  if (siteChanged) {
    const oldLat = num(existing.siteLatitude);
    const oldLng = num(existing.siteLongitude);
    const oldPoint: GeoPoint | null =
      oldLat !== null && oldLng !== null ? { lat: oldLat, lng: oldLng } : null;
    const newPoint: GeoPoint | null =
      site.siteLatitude !== null && site.siteLongitude !== null
        ? { lat: site.siteLatitude, lng: site.siteLongitude }
        : null;

    for (const point of [oldPoint, newPoint]) {
      if (point) await invalidateDistancesFrom(point);
    }
  }

  // Annotated rather than inlined: this payload mixes scalar foreign keys with
  // plain columns, and Prisma's `Update | UncheckedUpdate` overload union then
  // resolves the object literal to a type missing keys it genuinely has.
  const data: Prisma.RfqUncheckedUpdateInput = {
    // `enquiryNo`/`lineNo` are a snapshot of the line and are not editable.
    craneType: input.craneType,
    capacityT: input.capacityT,
    capacityNote: input.capacityNote,
    applicationDescription: input.applicationDescription,
    loadDescription: input.loadDescription,
    mainBoomM: input.mainBoomM ?? null,
    jibLengthM: input.jibLengthM ?? null,
    startDateTbc: input.startDateTbc,
    workingDaysPerMonth: input.workingDaysPerMonth ?? null,
    quantity: input.quantity,
    siteLocation: input.siteLocation,
    siteStateCode: input.siteStateCode,
    sitePincode: input.sitePincode,
    siteLatitude: site.siteLatitude,
    siteLongitude: site.siteLongitude,
    siteCoordinateSource: site.siteCoordinateSource,
    requiredStartDate: input.requiredStartDate,
    durationValue: input.durationValue,
    durationUnit: input.durationUnit,
    configuration: input.configuration,
    ...termColumns(input),
  };

  // The selection is part of the draft, not of the sent requirement. A full
  // form save from an older client that omits it keeps the stored choice.
  const includedLineFields = input.includedLineFields ?? existing.includedLineFields ?? [];
  data.includedLineFields = includedLineFields;

  // When the picker changed, re-apply it to the line-derived values. Newly
  // included fields take the line's value; deselected fields are cleared, so a
  // removed requirement cannot keep reaching the vendor through a stale form.
  if (input.includedLineFields !== undefined && existing.enquiryLineId) {
    const line = await prisma.enquiryLineItem.findUnique({
      where: { id: existing.enquiryLineId },
      select: {
        ...RFQ_LINE_FIELD_SELECT,
        // The terms and scopes are read from the enquiry header.
        enquiry: { select: RFQ_HEADER_TERMS_SELECT },
      },
    });
    if (!line) throw AppError.badRequest("That enquiry item no longer exists");
    const source = { ...line, ...line.enquiry } as Record<string, unknown>;
    Object.assign(
      data,
      mergeLineFieldSelection(source, input, includedLineFields),
    );
  }

  const row = await prisma.rfq.update({
    where: { id: rfqId },
    data,
    select: RFQ_SELECT,
  });

  await recordAudit({
    entity: "rfq",
    entityId: rfqId,
    action: "update",
    actor: auditActor(actor),
    // A site move is the change sales most often asks about afterwards, so it
    // carries the before/after instead of a bare "update".
    ...(siteChanged
      ? {
          oldValue: {
            siteLocation: existing.siteLocation,
            siteStateCode: existing.siteStateCode,
            sitePincode: existing.sitePincode,
          },
          newValue: {
            siteLocation: input.siteLocation,
            siteStateCode: input.siteStateCode,
            sitePincode: input.sitePincode,
          },
        }
      : {}),
  });

  return toRfqView(row);
}

/** Confirming the job-site pin without touching the rest of the RFQ (brief 6.9). */
export async function confirmSitePin(
  rfqId: string,
  raw: unknown,
  actor: Actor,
) {
  assertInternal(actor);
  const input: ConfirmSitePinInput = confirmSitePinSchema.parse(raw);
  const existing = await loadRfq(rfqId);

  const row = await prisma.rfq.update({
    where: { id: rfqId },
    data: {
      siteLatitude: input.siteLatitude,
      siteLongitude: input.siteLongitude,
      siteCoordinateSource: CoordinateSource.manual,
    },
    select: RFQ_SELECT,
  });

  // The site moved, so anything cached from the old pin is now meaningless.
  const oldLat = num(existing.siteLatitude);
  const oldLng = num(existing.siteLongitude);
  const previous: GeoPoint | null =
    oldLat !== null && oldLng !== null ? { lat: oldLat, lng: oldLng } : null;

  for (const point of [
    previous,
    { lat: input.siteLatitude, lng: input.siteLongitude } as GeoPoint,
  ]) {
    if (point) await invalidateDistancesFrom(point);
  }

  await recordAudit({
    entity: "rfq",
    entityId: rfqId,
    action: "confirm_site_pin",
    oldValue: {
      siteLatitude: num(existing.siteLatitude),
      siteLongitude: num(existing.siteLongitude),
    },
    newValue: {
      siteLatitude: input.siteLatitude,
      siteLongitude: input.siteLongitude,
    },
    actor: auditActor(actor),
  });

  return toRfqView(row);
}

// --- reads ---------------------------------------------------------------

export async function listRfqs(rawQuery: unknown, actor: Actor) {
  assertInternal(actor);
  const query: ListRfqsQuery = listRfqsQuerySchema.parse(rawQuery ?? {});

  // Counts come from quote threads, not from the old recipient response flags:
  // a vendor quoting two cranes is still one responding vendor.
  const rows = await prisma.rfq.findMany({
    where: {
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { rfqNumber: { contains: query.search, mode: "insensitive" } },
              { enquiryNo: { contains: query.search, mode: "insensitive" } },
              { siteLocation: { contains: query.search, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    select: {
      ...RFQ_SELECT,
      _count: { select: { recipients: true, threads: true, quotations: true } },
      recipients: {
        select: {
          id: true,
          vendorId: true,
          firstViewedAt: true,
          vendor: { select: { name: true } },
        },
      },
      threads: {
        select: {
          vendorId: true,
          status: true,
          vendor: { select: { name: true } },
          // All offers, not just the latest: a quote awaiting SML is only a
          // counter-offer when SML has countered that thread at least once.
          // Value, time and status feed "best quote" and "last activity".
          quotations: {
            select: {
              offeredBy: true,
              isLatest: true,
              version: true,
              totalQuotedValue: true,
              submittedAt: true,
              status: true,
              statusChangedAt: true,
            },
          },
        },
      },
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });

  return rows.map((row) => {
    // The one status shown beside a vendor is the one that most needs reading:
    // an accepted counter beats an ordinary SML turn, which beats everything
    // else the vendor's other cranes may be doing.
    const statusPriority = (status: ThreadStatus): number => {
      if (status === ThreadStatus.VENDOR_ACCEPTED) return 4;
      if (status === ThreadStatus.WAITING_FOR_SML) return 3;
      if (status === ThreadStatus.WAITING_FOR_VENDOR) return 2;
      if (status === ThreadStatus.AWARDED) return 1;
      return 0;
    };
    const vendorStatus = new Map<string, ThreadStatus>();
    for (const thread of row.threads) {
      const current = vendorStatus.get(thread.vendorId);
      if (!current || statusPriority(thread.status) > statusPriority(current)) {
        vendorStatus.set(thread.vendorId, thread.status);
      }
    }
    const quotedVendors = new Set(
      row.threads
        .filter((thread) =>
          thread.quotations.some((offer) => offer.offeredBy === OfferParty.VENDOR),
        )
        .map((thread) => thread.vendorId),
    );
    const awaitingVendorThreads = row.threads.filter(
      (thread) => thread.status === ThreadStatus.WAITING_FOR_VENDOR,
    );
    const awaitingSmlThreads = row.threads.filter(
      (thread) =>
        thread.status === ThreadStatus.WAITING_FOR_SML ||
        thread.status === ThreadStatus.VENDOR_ACCEPTED,
    );
    // Two different reasons a vendor owes a move: they have not quoted at all,
    // or SML has countered and the vendor has not answered yet.
    const awaitingVendorFirstQuoteCount = awaitingVendorThreads.filter((thread) => {
      const latest = thread.quotations.find((offer) => offer.isLatest);
      return latest?.offeredBy !== OfferParty.SML;
    }).length;
    // Three different reasons a quote sits with SML: the vendor's own quote,
    // the vendor's answer to an SML counter, or a counter the vendor accepted
    // and SML still has to award.
    const awaitingSmlAcceptedCount = awaitingSmlThreads.filter(
      (thread) => thread.status === ThreadStatus.VENDOR_ACCEPTED,
    ).length;
    const awaitingSmlCounterCount = awaitingSmlThreads.filter(
      (thread) =>
        thread.status === ThreadStatus.WAITING_FOR_SML &&
        thread.quotations.some((offer) => offer.offeredBy === OfferParty.SML),
    ).length;

    // Best quote. Once a crane quote is awarded, the price that counts is the
    // awarded one (often SML's counter the vendor accepted), so awarded RFQs
    // show the awarded total. Otherwise it is the lowest live price, one per
    // crane quote: a counter the vendor accepted, else the vendor's most recent
    // offer unless it was withdrawn or rejected.
    const awardedOffers = row.threads.flatMap((thread) =>
      thread.quotations
        .filter((offer) => offer.status === "AWARDED")
        .map((offer) => ({ total: Number(offer.totalQuotedValue), vendorName: thread.vendor.name })),
    );
    const liveOffers = row.threads.flatMap((thread) => {
      const newest = [...thread.quotations].sort(
        (a, b) => b.submittedAt.getTime() - a.submittedAt.getTime(),
      );
      if (thread.status === ThreadStatus.VENDOR_ACCEPTED && newest[0]) {
        return [{ total: Number(newest[0].totalQuotedValue), vendorName: thread.vendor.name }];
      }
      const latest = newest.find((offer) => offer.offeredBy === OfferParty.VENDOR);
      if (!latest || latest.status === "WITHDRAWN" || latest.status === "REJECTED") return [];
      return [{ total: Number(latest.totalQuotedValue), vendorName: thread.vendor.name }];
    });
    const cheapest = liveOffers.reduce<(typeof liveOffers)[number] | null>(
      (best, offer) => (best === null || offer.total < best.total ? offer : best),
      null,
    );
    const bestQuote =
      awardedOffers.length > 0
        ? {
            total: awardedOffers.reduce((sum, offer) => sum + offer.total, 0),
            vendorName: [...new Set(awardedOffers.map((offer) => offer.vendorName))].join(", "),
            liveQuotes: awardedOffers.length,
            awarded: true,
          }
        : cheapest
          ? { total: cheapest.total, vendorName: cheapest.vendorName, liveQuotes: liveOffers.length, awarded: false }
          : null;

    // Last activity: the newest thing that happened on the RFQ, in words.
    type Activity = { at: Date; text: string; by: "vendor" | "sml" | "system" };
    const activity: Activity[] = [{ at: row.createdAt, text: "RFQ created", by: "sml" }];
    if (row.sentAt) {
      const count = row.recipients.length;
      activity.push({ at: row.sentAt, text: `Sent to ${count} vendor${count === 1 ? "" : "s"}`, by: "sml" });
    }
    for (const recipient of row.recipients) {
      if (recipient.firstViewedAt) {
        activity.push({ at: recipient.firstViewedAt, text: `${recipient.vendor.name} opened the RFQ`, by: "vendor" });
      }
    }
    for (const thread of row.threads) {
      const vendor = thread.vendor.name;
      for (const offer of thread.quotations) {
        if (offer.offeredBy === OfferParty.SML) {
          activity.push({ at: offer.submittedAt, text: `SML sent a counter to ${vendor}`, by: "sml" });
        } else {
          activity.push({
            at: offer.submittedAt,
            text: offer.version > 1 ? `${vendor} revised their quote` : `${vendor} sent a quote`,
            by: "vendor",
          });
        }
        if (offer.statusChangedAt) {
          const word =
            offer.status === "AWARDED"
              ? `${vendor} was awarded`
              : offer.status === "REJECTED"
                ? `${vendor}'s quote was rejected`
                : offer.status === "WITHDRAWN"
                  ? `${vendor} withdrew their quote`
                  : null;
          if (word) {
            activity.push({ at: offer.statusChangedAt, text: word, by: offer.status === "WITHDRAWN" ? "vendor" : "sml" });
          }
        }
      }
    }
    if (row.cancelledAt) activity.push({ at: row.cancelledAt, text: "RFQ cancelled", by: "sml" });
    const latestActivity = activity.reduce((a, b) => (b.at > a.at ? b : a));

    return {
      ...toRfqView(row),
      bestQuote,
      lastActivity: {
        at: latestActivity.at.toISOString(),
        text: latestActivity.text,
        by: latestActivity.by,
      },
      recipientCount: row.recipients.length,
      threadCount: row._count.threads,
      quotationCount: row._count.quotations,
      quotedCount: quotedVendors.size,
      pendingCount: awaitingVendorThreads.length,
      awaitingVendorFirstQuoteCount,
      awaitingVendorCounterCount: awaitingVendorThreads.length - awaitingVendorFirstQuoteCount,
      awaitingSmlCount: awaitingSmlThreads.length,
      awaitingSmlFirstQuoteCount:
        awaitingSmlThreads.length - awaitingSmlCounterCount - awaitingSmlAcceptedCount,
      awaitingSmlCounterCount,
      awaitingSmlAcceptedCount,
      recipients: row.recipients.map((recipient) => ({
        recipientId: recipient.id,
        vendorId: recipient.vendorId,
        vendorName: recipient.vendor.name,
        threadStatus: vendorStatus.get(recipient.vendorId) ?? null,
      })),
    };
  });
}

async function loadRfq(rfqId: string): Promise<RfqRow> {
  const row = await prisma.rfq.findUnique({
    where: { id: rfqId },
    select: {
      id: true,
      rfqNumber: true,
      enquiryLineId: true,
      capacityT: true,
      siteLatitude: true,
      siteLongitude: true,
      siteLocation: true,
      siteStateCode: true,
      requiredStartDate: true,
      status: true,
      siteState: { select: { name: true } },
    },
  });
  if (!row) throw AppError.notFound("That RFQ does not exist");
  return row as unknown as RfqRow;
}

/**
 * How far one crane has got on the line's RFQ. `asked` is still waiting for the
 * vendor's quote (the only state a reminder is for); `closed` ended without a
 * quote (declined, or the thread was closed).
 */
export type LineCraneRfqState = "asked" | "quoted" | "awarded" | "closed";

export interface LineRfqCoverage {
  /** The line's live (not cancelled) RFQ; null when none has been raised. */
  rfq: { id: string; rfqNumber: string; status: RfqStatus } | null;
  /** Vendors already on that RFQ, with the cranes each was asked to quote. */
  recipients: Array<{ vendorId: string; taggedCraneIds: string[]; lastRemindedAt: string | null }>;
  /** Every crane already asked on that RFQ, and how far it has got. */
  cranes: Array<{
    craneId: string;
    vendorId: string;
    serialRegistrationNo: string;
    craneCode: string;
    state: LineCraneRfqState;
  }>;
}

/**
 * What a line's RFQ already covers, for Find cranes (one RFQ per line).
 *
 * Find cranes adds cranes to the line's existing RFQ instead of raising a
 * second one, so it needs to know which vendors are already on it and which
 * cranes were already asked: those are skipped rather than asked twice. A crane
 * counts as asked when it is tagged on its vendor's request or has a quote
 * thread; quoted once an offer exists on that thread; awarded once the thread is.
 */
export async function lineRfqCoverage(lineId: string, actor: Actor): Promise<LineRfqCoverage> {
  assertInternal(actor);
  const rfq = await prisma.rfq.findFirst({
    where: { enquiryLineId: lineId, status: { not: RfqStatus.CANCELLED } },
    select: {
      id: true,
      rfqNumber: true,
      status: true,
      recipients: { select: { vendorId: true, candidateSnapshot: true } },
      threads: {
        select: {
          craneId: true,
          vendorId: true,
          status: true,
          _count: { select: { quotations: true } },
        },
      },
    },
  });
  if (!rfq) return { rfq: null, recipients: [], cranes: [] };

  const reminded = await lastRemindersFor(rfq.id);
  const recipients = rfq.recipients.map((recipient) => ({
    vendorId: recipient.vendorId,
    taggedCraneIds: taggedCraneIdsOf(recipient.candidateSnapshot),
    lastRemindedAt: reminded.get(recipient.vendorId)?.toISOString() ?? null,
  }));

  const cranes = new Map<string, Omit<LineRfqCoverage["cranes"][number], "serialRegistrationNo" | "craneCode">>();
  for (const recipient of recipients) {
    for (const craneId of recipient.taggedCraneIds) {
      cranes.set(craneId, { craneId, vendorId: recipient.vendorId, state: "asked" });
    }
  }
  for (const thread of rfq.threads) {
    const state: LineCraneRfqState =
      thread.status === ThreadStatus.AWARDED
        ? "awarded"
        : thread._count.quotations > 0
          ? "quoted"
          : thread.status === ThreadStatus.CLOSED
            ? "closed"
            : "asked";
    cranes.set(thread.craneId, { craneId: thread.craneId, vendorId: thread.vendorId, state });
  }

  // Serials so the screen can say which crane a vendor was already asked for.
  const serials = new Map(
    (
      await prisma.crane.findMany({
        where: { id: { in: [...cranes.keys()] } },
        select: { id: true, craneCode: true, serialRegistrationNo: true },
      })
    ).map((crane) => [crane.id, crane]),
  );

  return {
    rfq: { id: rfq.id, rfqNumber: rfq.rfqNumber, status: rfq.status },
    recipients,
    cranes: [...cranes.values()].map((crane) => ({
      ...crane,
      serialRegistrationNo: serials.get(crane.craneId)?.serialRegistrationNo ?? "Unknown crane",
      craneCode: serials.get(crane.craneId)?.craneCode ?? "",
    })),
  };
}

/** A vendor can be reminded once per this many hours on one RFQ. */
export const REMINDER_COOLDOWN_HOURS = 24;

/** When each vendor on an RFQ was last reminded successfully (from the audit trail). */
async function lastRemindersFor(rfqId: string): Promise<Map<string, Date>> {
  const rows = await prisma.auditLog.findMany({
    where: { entity: "rfq", entityId: rfqId, action: "remind" },
    select: { newValue: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  const last = new Map<string, Date>();
  for (const row of rows) {
    const value = row.newValue as { vendorId?: unknown; sent?: unknown } | null;
    if (typeof value?.vendorId !== "string" || value.sent !== true) continue;
    if (!last.has(value.vendorId)) last.set(value.vendorId, row.createdAt);
  }
  return last;
}

/**
 * Remind one vendor on an RFQ about the cranes it has not quoted yet.
 *
 * Only for a Draft or Open RFQ, only for a vendor already on it, and only about
 * cranes still waiting for that vendor (no offer, thread not closed or
 * awarded). One reminder per vendor per `REMINDER_COOLDOWN_HOURS`, so the
 * button cannot be used to spam a vendor. Recorded in the RFQ's history as
 * `remind`; a reminder no address accepted does not start the cooldown.
 */
export async function remindVendor(
  rfqId: string,
  vendorId: string,
  actor: Actor,
): Promise<{ sent: boolean; craneIds: string[]; remindedAt: string }> {
  assertInternal(actor);
  const rfq = await loadRfq(rfqId);
  if (rfq.status !== RfqStatus.DRAFT && rfq.status !== RfqStatus.OPEN) {
    throw AppError.conflict(
      `${rfq.rfqNumber} is ${rfq.status.toLowerCase()}; reminders only go out on a Draft or Open RFQ`,
    );
  }

  const recipient = await prisma.rfqVendorRecipient.findUnique({
    where: { rfqId_vendorId: { rfqId, vendorId } },
    select: { vendorId: true },
  });
  if (!recipient) throw AppError.notFound("That vendor is not on this RFQ");

  const waiting = await prisma.quoteThread.findMany({
    where: {
      rfqId,
      vendorId,
      status: { notIn: [ThreadStatus.AWARDED, ThreadStatus.CLOSED] },
      quotations: { none: {} },
    },
    select: {
      craneId: true,
      crane: {
        select: { craneCode: true, serialRegistrationNo: true, capacityT: true, make: true, model: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  if (waiting.length === 0) {
    throw AppError.conflict("This vendor has quoted or closed every crane it was asked for, so there is nothing to remind it about");
  }

  const last = (await lastRemindersFor(rfqId)).get(vendorId);
  if (last && Date.now() - last.getTime() < REMINDER_COOLDOWN_HOURS * 3_600_000) {
    const next = new Date(last.getTime() + REMINDER_COOLDOWN_HOURS * 3_600_000);
    throw AppError.conflict(
      `This vendor was already reminded on ${formatDateTime(last)}. You can remind it again after ${formatDateTime(next)}.`,
    );
  }

  const [target] = await resolveRecipients([vendorId], [MessageChannel.EMAIL]);
  const full = await loadRfqForMail(rfqId);
  const portalBase = env.appUrl;
  const craneList = waiting
    .map(({ crane }) => {
      const makeModel = [crane.make, crane.model].filter(Boolean).join(" ");
      return `- ${crane.craneCode} · ${crane.serialRegistrationNo} (${formatCapacityT(Number(crane.capacityT))}${makeModel ? `, ${makeModel}` : ""})`;
    })
    .join("\n");
  const vars = {
    ...invitationVars(full, rfqId, portalBase),
    vendorName: target!.vendorName,
    craneList,
  };

  let sent = false;
  for (const address of target!.emails) {
    try {
      const attempt = await sendTemplate({
        to: address,
        template: "rfq_quote_reminder",
        entity: "rfq",
        entityId: rfqId,
        vars,
        replyTo: replyAddressFor(rfqId, vendorId),
        appendText: emailReplyBlock(),
      });
      if (attempt.sent) sent = true;
    } catch {
      // Logged by the mailer; the next address is still tried.
    }
  }

  const craneIds = waiting.map((thread) => thread.craneId);
  await recordAudit({
    entity: "rfq",
    entityId: rfqId,
    action: "remind",
    newValue: { vendorId, vendorIds: [vendorId], craneIds, sent },
    actor: auditActor(actor),
  });

  return { sent, craneIds, remindedAt: new Date().toISOString() };
}

/** Full detail for the tracking screen: recipients and their quote threads. */
export async function getRfqDetail(rfqId: string, actor: Actor) {
  assertInternal(actor);

  const rfq = await prisma.rfq.findUnique({
    where: { id: rfqId },
    select: {
      ...RFQ_SELECT,
      recipients: {
        select: {
          id: true,
          vendorId: true,
          emails: true,
          whatsappPhones: true,
          firstViewedAt: true,
          candidateSnapshot: true,
          vendor: { select: { name: true, onboardingStatus: true } },
        },
        orderBy: { createdAt: "asc" },
      },
      attachments: {
        select: { id: true, fileName: true, mimeType: true, sizeBytes: true },
      },
    },
  });
  if (!rfq) throw AppError.notFound("That RFQ does not exist");

  const threads = await prisma.quoteThread.findMany({
    where: { rfqId },
    select: {
      id: true,
      vendorId: true,
      craneId: true,
      status: true,
      closedReason: true,
      version: true,
      updatedAt: true,
      vendor: { select: { name: true } },
      crane: {
        select: {
          serialRegistrationNo: true,
          craneCode: true,
          typeOfCraneCode: true,
          capacityT: true,
          currentLocation: true,
        },
      },
      _count: { select: { quotations: true } },
      // The standing offer's author, so a counter waiting on the vendor reads
      // "Countered" rather than "Awaiting quote".
      quotations: {
        where: { isLatest: true },
        select: { offeredBy: true },
        take: 1,
      },
    },
    orderBy: [{ vendor: { name: "asc" } }, { createdAt: "asc" }],
  });
  const reminded = await lastRemindersFor(rfqId);

  // Invitation email outcomes per recipient, from EmailLog. The recipient row
  // itself stores no delivery state; a failed send must still be visible on the
  // Vendors tab instead of reading "Not opened yet". Addresses are matched in
  // JS (lowercased) because the column comparison is case-sensitive.
  const inviteLogs = await prisma.emailLog.findMany({
    where: {
      entity: "rfq",
      entityId: rfqId,
      template: "rfq_invitation",
      direction: "OUTBOUND",
    },
    orderBy: { createdAt: "desc" },
    select: { toEmail: true, status: true, error: true },
  });
  const inviteByEmail = new Map<string, Array<{ status: string; error: string | null }>>();
  for (const log of inviteLogs) {
    const key = log.toEmail.toLowerCase();
    const list = inviteByEmail.get(key) ?? [];
    list.push({ status: log.status, error: log.error });
    inviteByEmail.set(key, list);
  }

  const vendorResponses = await prisma.rfqVendorResponse.findMany({
    where: { rfqId },
    orderBy: { createdAt: 'desc' },
    select: { vendorId: true, status: true, reason: true, channel: true, createdAt: true },
  });
  const responseByVendor = new Map<string, (typeof vendorResponses)[number]>();
  for (const r of vendorResponses) if (!responseByVendor.has(r.vendorId)) responseByVendor.set(r.vendorId, r);

  const waDeliveries = await prisma.whatsAppMessageDelivery.findMany({
    where: { rfqId },
    orderBy: { updatedAt: 'desc' },
    select: { vendorId: true, status: true, error: true, updatedAt: true, toPhone: true },
  }).catch(() => []);
  const waByVendor = new Map<string, any>();
  for (const d of waDeliveries as any[]) if (d.vendorId && !waByVendor.has(d.vendorId)) waByVendor.set(d.vendorId, d);

  return {
    ...toRfqView(rfq),
    recipients: rfq.recipients.map((recipient) => {
      // Delivered when any of the vendor's addresses got a SENT invitation;
      // failed when invitations were attempted but none was sent.
      let inviteDelivery: "delivered" | "failed" | "unknown" = "unknown";
      let inviteError: string | null = null;
      const attempts = recipient.emails.flatMap((email) => inviteByEmail.get(email.toLowerCase()) ?? []);
      if (attempts.some((a) => a.status === "SENT")) {
        inviteDelivery = "delivered";
      } else if (attempts.length > 0) {
        inviteDelivery = "failed";
        inviteError = attempts.find((a) => a.error)?.error ?? null;
      }
      return {
        recipientId: recipient.id,
        vendorId: recipient.vendorId,
        vendorName: recipient.vendor.name,
        vendorOnboardingStatus: recipient.vendor.onboardingStatus,
        emails: recipient.emails,
        whatsappPhones: recipient.whatsappPhones,
        firstViewedAt: recipient.firstViewedAt,
        candidateSnapshot: recipient.candidateSnapshot,
        vendorResponse: (() => { const r = responseByVendor.get(recipient.vendorId); return r ? { status: r.status, reason: r.reason, channel: r.channel, createdAt: r.createdAt.toISOString() } : null; })(),
        whatsappDelivery: (() => { const d = waByVendor.get(recipient.vendorId); return d ? { status: d.status, error: d.error, updatedAt: d.updatedAt.toISOString(), toPhone: d.toPhone } : null; })(),
        taggedCraneIds: taggedCraneIdsOf(recipient.candidateSnapshot),
        lastRemindedAt: reminded.get(recipient.vendorId)?.toISOString() ?? null,
        inviteDelivery,
        inviteError,
      };
    }),
    threads: threads.map((thread) => ({
      threadId: thread.id,
      vendorId: thread.vendorId,
      vendorName: thread.vendor.name,
      craneId: thread.craneId,
      craneSerial: thread.crane.serialRegistrationNo,
      craneCode: thread.crane.craneCode,
      craneLabel: `${thread.crane.typeOfCraneCode} · ${formatCapacityT(Number(thread.crane.capacityT))} · ${thread.crane.currentLocation}`,
      status: thread.status,
      closedReason: thread.closedReason,
      // Who put the standing offer on the thread: a counter still waiting on
      // the vendor reads "Countered", not "Awaiting quote".
      latestOfferedBy: thread.quotations[0]?.offeredBy ?? null,
      version: thread.version,
      offerCount: thread._count.quotations,
      lastActivityAt: thread.updatedAt,
    })),
    attachments: rfq.attachments,
    quotations: await listQuotationsForRfq(rfqId),
  };
}

/**
 * Received quotations (brief 7.9, read-only).
 *
 * Written to be correct before anything writes to it: M5 will populate this and
 * the shape must not change afterwards, because the comparison screens will
 * read the same fields.
 */
async function listQuotationsForRfq(rfqId: string) {
  const rows = await prisma.quotation.findMany({
    where: { rfqId },
    select: {
      id: true,
      threadId: true,
      vendorId: true,
      version: true,
      isLatest: true,
      craneId: true,
      offeredBy: true,
      message: true,
      onBehalfOfVendor: true,
      channel: true,
      rentalRate: true,
      rateBasis: true,
      mobilisationCharges: true,
      demobilisationCharges: true,
      taxBasis: true,
      totalQuotedValue: true,
      calculationNote: true,
      availabilityConfirmed: true,
      availableFrom: true,
      acceptsCommercialTerms: true,
      deviationText: true,
      remarks: true,
      distanceToSiteKm: true,
      distanceMethod: true,
      warnings: true,
      source: true,
      status: true,
      submittedAt: true,
      vendor: { select: { name: true } },
      crane: {
        select: {
          make: true,
          model: true,
          capacityT: true,
          typeOfCrane: { select: { name: true } },
        },
      },
    },
    orderBy: [{ submittedAt: "desc" }],
  });

  return rows.map((r) => ({
    quotationId: r.id,
    threadId: r.threadId,
    vendorId: r.vendorId,
    vendorName: r.vendor.name,
    version: r.version,
    isLatest: r.isLatest,
    craneId: r.craneId,
    offeredBy: r.offeredBy,
    message: r.message,
    onBehalfOfVendor: r.onBehalfOfVendor,
    channel: r.channel,
    craneDescription: `${r.crane.typeOfCrane.name} ${formatCapacityT(r.crane.capacityT)} ${r.crane.make} ${r.crane.model}`,
    rentalRate: num(r.rentalRate) ?? 0,
    rateBasis: r.rateBasis,
    mobilisationCharges: num(r.mobilisationCharges) ?? 0,
    demobilisationCharges: num(r.demobilisationCharges) ?? 0,
    taxBasis: r.taxBasis,
    totalQuotedValue: num(r.totalQuotedValue) ?? 0,
    calculationNote: r.calculationNote,
    availabilityConfirmed: r.availabilityConfirmed,
    availableFrom: r.availableFrom?.toISOString() ?? null,
    acceptsCommercialTerms: r.acceptsCommercialTerms,
    deviationText: r.deviationText,
    remarks: r.remarks,
    distanceToSiteKm: num(r.distanceToSiteKm),
    distanceMethod: r.distanceMethod,
    distanceApproximate: r.distanceMethod === DistanceMethod.straight_line,
    warnings: (r.warnings as string[] | null) ?? [],
    source: r.source,
    status: r.status,
    submittedAt: r.submittedAt,
  }));
}

/** Approved vendors with an active user — brief 6.7's recipient rule. */
export async function listApprovedVendors(rawQuery: unknown, actor: Actor) {
  assertInternal(actor);
  const query: ListApprovedVendorsQuery = listApprovedVendorsQuerySchema.parse(
    rawQuery ?? {},
  );

  return prisma.vendor.findMany({
    where: {
      onboardingStatus: OnboardingStatus.APPROVED,
      ...(query.search
        ? {
            OR: [
              {
                name: { contains: query.search, mode: "insensitive" as const },
              },
              {
                email: { contains: query.search, mode: "insensitive" as const },
              },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      name: true,
      email: true,
      users: {
        where: { role: "vendor_user", isActive: true },
        select: { id: true, email: true, fullName: true },
      },
    },
    orderBy: { name: "asc" },
  });
}

// --- dispatch ------------------------------------------------------------

/**
 * Resolve recipient addresses from vendor ids (brief 6.7).
 *
 * Approved status and an active user are re-checked here rather than trusted
 * from the picker: between rendering the candidate list and pressing send, a
 * vendor can lose approval. A vendor with no active user is refused with a reason
 * rather than silently skipped, because "nobody was emailed" is otherwise
 * indistinguishable from "the send failed".
 */
async function resolveRecipients(
  vendorIds: string[],
  channels: MessageChannel[],
): Promise<
  Array<{ vendorId: string; vendorName: string; emails: string[]; phones: string[] }>
> {
  const vendors = await prisma.vendor.findMany({
    where: { id: { in: vendorIds } },
    select: {
      id: true,
      name: true,
      onboardingStatus: true,
      users: {
        where: { role: "vendor_user", isActive: true },
        select: { email: true },
      },
      contacts: {
        select: { mobile: true, isPrimary: true },
      },
    },
  });

  const found = new Map(vendors.map((v) => [v.id, v]));
  const refused: string[] = [];

  const resolved = vendorIds.flatMap((id) => {
    const vendor = found.get(id);
    if (!vendor) {
      refused.push("a selected vendor no longer exists");
      return [];
    }
    if (vendor.onboardingStatus !== OnboardingStatus.APPROVED) {
      refused.push(`${vendor.name ?? "A vendor"} is no longer approved`);
      return [];
    }

    // RFQ emails go to the vendor's active portal users, whose email is the
    // primary contact's in practice.
    const emails = vendor.users.map((u) => u.email);
    if (channels.includes(MessageChannel.EMAIL) && emails.length === 0) {
      refused.push(`${vendor.name ?? "A vendor"} has no active user to email`);
      return [];
    }

    // P6 WhatsApp: the primary contact's mobile, then the vendor's switchboard
    // number. Sent numbers are normalised at send time and stored on the
    // recipient row so a reply can be matched back.
    const phoneSource = vendor.contacts.filter((c) => c.isPrimary && c.mobile);
    const phones = [
      ...new Set(
        phoneSource
          .map((c) => normaliseWhatsAppNumber(c.mobile))
          .filter((phone): phone is string => phone !== null),
      ),
    ];
    if (channels.includes(MessageChannel.WHATSAPP) && phones.length === 0) {
      refused.push(`${vendor.name ?? "A vendor"} has no contact mobile for WhatsApp`);
      return [];
    }

    return [
      {
        vendorId: vendor.id,
        vendorName: vendor.name ?? "Unnamed vendor",
        emails,
        phones,
      },
    ];
  });

  if (refused.length > 0) {
    throw AppError.badRequest(
      `Only approved vendors with an active user can receive an RFQ: ${refused.join("; ")}`,
    );
  }

  return resolved;
}

/** "5 days" / "2 months" — the template's `durationText`. */
function durationText(value: number, unit: string): string {
  const n = Number.isInteger(value) ? String(value) : String(value);
  return unit === DurationUnit.MONTHS
    ? `${n} month${value === 1 ? "" : "s"}`
    : `${n} day${value === 1 ? "" : "s"}`;
}

/** The full row needed to render the enquiry mail, with the state name resolved. */
async function loadRfqForMail(rfqId: string) {
  const row = await prisma.rfq.findUnique({
    where: { id: rfqId },
    select: RFQ_SELECT,
  });
  if (!row) throw AppError.notFound("That RFQ does not exist");
  return row;
}

/**
 * Template variables for `rfq_invitation`, built from the stored RFQ.
 *
 * `requirementLines` lists only what was given, including the optional fields
 * SML chose to send (lift weight and height, working days): blank terms are
 * left out rather than shown as a dash (decided 2026-12-15). The single-field
 * placeholders stay for templates an admin has customised. `contactLines` is
 * the RFQ's SML contact, or the SML user who raised it when none was given.
 */
function invitationVars(
  rfq: Record<string, unknown>,
  rfqId: string,
  portalBase: string,
) {
  const orDash = (v: unknown) =>
    v === null || v === undefined || v === "" ? "—" : String(v);
  return {
    rfqNumber: String(rfq.rfqNumber),
    itemReference: formatItemReference(rfq.enquiryNo as string, rfq.lineNo as string),
    siteLocation: String(rfq.siteLocation),
    siteState: String((rfq.siteState as { name: string }).name),
    craneType: formatCraneTypeLabel((rfq.craneTypeRef as { name: string }).name),
    capacityT: formatCapacityT(num(rfq.capacityT)),
    capacityNote: orDash(rfq.capacityNote),
    applicationDescription: orDash(rfq.applicationDescription),
    loadDescription: orDash(rfq.loadDescription),
    mainBoomText:
      rfq.mainBoomM === null || rfq.mainBoomM === undefined
        ? "—"
        : `${num(rfq.mainBoomM)} m`,
    jibText:
      rfq.jibLengthM === null || rfq.jibLengthM === undefined
        ? "—"
        : `${num(rfq.jibLengthM)} m`,
    quantity: rfq.quantity as number,
    configuration: orDash(rfq.configuration),
    requiredStartDate:
      rfq.startDateTbc === true
        ? "To be confirmed"
        : formatDate(rfq.requiredStartDate as Date),
    durationText: durationText(
      num(rfq.durationValue) ?? 0,
      String(rfq.durationUnit),
    ),
    otCharges: orDash(rfq.otCharges),
    breakdownTerms: orDash(rfq.breakdownTerms),
    dieselScope: orDash(rfq.dieselScope),
    workingHoursShift: orDash(rfq.workingHoursShift),
    craneAgeCriteria:
      rfq.craneAgeCriteriaYears === null ||
      rfq.craneAgeCriteriaYears === undefined
        ? "—"
        : `Up to ${rfq.craneAgeCriteriaYears} years old`,
    accommodationConveyance: orDash(rfq.accommodationConveyance),
    paymentTerms: orDash(rfq.paymentTerms),
    mobilisationTerms: orDash(rfq.mobilisationTerms),
    supportCrane: orDash(rfq.supportCrane),
    steelMatsGroundPrep: orDash(rfq.steelMatsGroundPrep),
    ehsHrRequirements: orDash(rfq.ehsHrRequirements),
    insuranceTerms: orDash(rfq.insuranceTerms),
    extensionClause: orDash(rfq.extensionClause),
    smlContactName: orDash(rfq.smlContactName),
    smlContactMobile: orDash(rfq.smlContactMobile),
    smlContactEmail: orDash(rfq.smlContactEmail),
    requirementLines: requirementLines(rfq),
    contactLines: contactLines(rfq),
    rfqUrl: `${portalBase}/app/rfqs/${rfqId}`,
  };
}

/** "Label: value" for each requirement detail that has a value, one per line. */
function requirementLines(rfq: Record<string, unknown>): string {
  const text = (v: unknown) => (v === null || v === undefined || String(v).trim() === "" ? null : String(v).trim());
  const withUnit = (v: unknown, unit: string) => (num(v) === null || num(v) === undefined ? null : `${num(v)} ${unit}`);
  const rows: Array<[string, string | null]> = [
    ["RFQ number", String(rfq.rfqNumber)],
    ["Enquiry item", formatItemReference(rfq.enquiryNo as string, rfq.lineNo as string)],
    ["Site", `${String(rfq.siteLocation)}, ${String((rfq.siteState as { name: string }).name)}`],
    [
      "Crane requirement",
      `${formatCraneTypeLabel((rfq.craneTypeRef as { name: string }).name)}, ${formatCapacityT(num(rfq.capacityT))}, quantity ${String(rfq.quantity)}`,
    ],
    ["Weight to be lifted", num(rfq.liftLoadT) === null ? null : formatCapacityT(rfq.liftLoadT)],
    ["Height to be lifted", withUnit(rfq.liftHeightM, "m")],
    ["Application", text(rfq.applicationDescription)],
    ["Load", text(rfq.loadDescription)],
    ["Main boom required", withUnit(rfq.mainBoomM, "m")],
    ["Jib length required", withUnit(rfq.jibLengthM, "m")],
    ["Configuration", text(rfq.configuration)],
    ["Tentative deployment", rfq.startDateTbc === true ? "To be confirmed" : formatDate(rfq.requiredStartDate as Date)],
    ["Hiring duration", durationText(num(rfq.durationValue) ?? 0, String(rfq.durationUnit))],
    ["Working days per month", rfq.workingDaysPerMonth ? String(rfq.workingDaysPerMonth) : null],
    ["OT charges", text(rfq.otCharges)],
    ["Breakdown charges", text(rfq.breakdownTerms)],
    ["Diesel scope", text(rfq.dieselScope)],
    ["Working hours / shift", text(rfq.workingHoursShift)],
    ["Crane age criteria", rfq.craneAgeCriteriaYears ? `Up to ${String(rfq.craneAgeCriteriaYears)} years old` : null],
    ["Support crane", text(rfq.supportCrane)],
    ["Steel mats & ground prep", text(rfq.steelMatsGroundPrep)],
    ["EHS / HR", text(rfq.ehsHrRequirements)],
    ["Insurance", text(rfq.insuranceTerms)],
    ["Payment terms", text(rfq.paymentTerms)],
    ["Note from SML", text(rfq.notes)],
  ];
  return rows.filter(([, v]) => v !== null).map(([label, v]) => `${label}: ${v}`).join("\n");
}

/** The SML contact for queries: the RFQ's own, else the user who raised it. */
function contactLines(rfq: Record<string, unknown>): string {
  const creator = rfq.createdBy as { fullName: string | null; email: string } | null | undefined;
  const name = (rfq.smlContactName as string | null) || creator?.fullName || null;
  const mobile = (rfq.smlContactMobile as string | null) || null;
  const email = (rfq.smlContactEmail as string | null) || creator?.email || null;
  const first = [name, mobile].filter(Boolean).join(" — ");
  return [first, email].filter(Boolean).join("\n") || "The SML cross-rental team";
}

/**
 * Compact requirement digest for the WhatsApp template: the same vendor-visible
 * facts as `requirementLines`, condensed to fit Meta's 1024-character body.
 * The sender clips it further if needed; the portal link carries the full RFQ.
 */
function whatsappRequirementDetails(
  rfq: Record<string, unknown>,
  v: ReturnType<typeof invitationVars>,
): string {
  const clean = (value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    const trimmed = String(value).trim().replace(/\s+/g, " ");
    return trimmed === "" || trimmed === "—" ? null : trimmed;
  };
  const liftLoad = num(rfq.liftLoadT);
  const liftHeight = num(rfq.liftHeightM);
  const lift = [
    liftLoad === null ? null : formatCapacityT(liftLoad),
    liftHeight === null ? null : `${liftHeight} m`,
  ]
    .filter(Boolean)
    .join(" · ");
  const boomJibConfig = [
    clean(v.mainBoomText),
    clean(v.jibText),
    clean(v.configuration),
  ]
    .filter(Boolean)
    .join(" · ");
  const rows: Array<[string, string | null]> = [
    ["Site", `${clean(v.siteLocation)}, ${clean(v.siteState)}${clean(rfq.sitePincode) ? ` ${clean(rfq.sitePincode)}` : ""}`],
    ["Crane", `${v.craneType}, ${v.capacityT}, qty ${v.quantity}`],
    ["Lift", lift || null],
    ["Boom / jib / config", boomJibConfig || null],
    ["Application", clean(v.applicationDescription)],
    ["Load", clean(v.loadDescription)],
    ["Start", v.requiredStartDate],
    ["Duration", v.durationText],
    ["Working days/month", clean(rfq.workingDaysPerMonth)],
    ["OT", clean(v.otCharges)],
    ["Breakdown", clean(v.breakdownTerms)],
    ["Diesel", clean(v.dieselScope)],
    ["Hours", clean(v.workingHoursShift)],
    ["Crane age", clean(v.craneAgeCriteria)],
    ["Support crane", clean(v.supportCrane)],
    ["Mats / ground prep", clean(v.steelMatsGroundPrep)],
    ["EHS / HR", clean(v.ehsHrRequirements)],
    ["Insurance", clean(v.insuranceTerms)],
    ["Payment", clean(v.paymentTerms)],
    ["Mobilisation terms", clean(v.mobilisationTerms)],
    ["Accommodation", clean(v.accommodationConveyance)],
    ["Extension", clean(v.extensionClause)],
    ["Note from SML", clean(rfq.notes)],
  ];
  return rows
    .filter(([, value]) => value !== null)
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
}

/**
 * Send an RFQ by email (brief 6.7 dispatch).
 *
 * Every recipient is attempted even if an earlier one fails. The RFQ moves to
 * Open regardless: it was dispatched. Per-message outcomes stay in EmailLog;
 * nothing about delivery is stored on the recipient row.
 */
export async function sendRfq(rfqId: string, raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input: SendRfqInput = sendRfqSchema.parse(raw);
  const rfq = await loadRfq(rfqId);

  if (rfq.status === RfqStatus.CANCELLED) {
    throw AppError.conflict("This RFQ was cancelled and cannot be sent");
  }
  // Awarded means sourcing is finished: more vendors would be invited to quote on
  // something that can no longer take a quote.
  if (rfq.status === RfqStatus.AWARDED) {
    throw AppError.conflict(
      "SML has awarded this RFQ, so it can no longer be sent to more vendors",
    );
  }

  const channels = input.channels as MessageChannel[];
  if (channels.includes(MessageChannel.WHATSAPP) && !isWhatsAppConfigured()) {
    throw AppError.conflict(
      "WhatsApp is not configured on this deployment, so choose email only or ask an admin to finish the WhatsApp setup",
    );
  }

  // A tagged crane whose record has gone stale (not confirmed for
  // staleFlagDays or more) must be reconfirmed by the vendor before the RFQ
  // goes out: its availability and details may be months out of date.
  const taggedIds = input.craneIds ?? [];
  if (taggedIds.length > 0) {
    const settings = await getSettings();
    const tagged = await prisma.crane.findMany({
      where: { id: { in: taggedIds } },
      select: { craneCode: true, statusUpdatedAt: true },
    });
    const stale = tagged
      .map((crane) => ({ code: crane.craneCode, days: daysSince(crane.statusUpdatedAt) }))
      .filter((entry) => entry.days >= settings.staleFlagDays);
    if (stale.length > 0) {
      throw AppError.conflict(
        `${stale.map((entry) => `${entry.code} (not confirmed for ${entry.days} days)`).join(", ")} — ask the vendor to reconfirm ${stale.length === 1 ? "this crane" : "these cranes"} before sending the RFQ`,
      );
    }
  }

  const recipients = await resolveRecipients(input.vendorIds, channels);
  const full = await loadRfqForMail(rfqId);

  const portalBase = env.appUrl;
  const vars = invitationVars(full, rfqId, portalBase);
  // What the sales user chose, per vendor, kept for the RFQ's audit trail.
  const sentTo: Array<{
    vendorId: string;
    vendorName: string;
    craneIds: string[];
  }> = [];
  let sent = 0;
  let skipped = 0;

  // Vendors this RFQ already reached by email, so a second send to a wider list
  // does not mail them again. A vendor whose earlier email failed is not in here,
  // which is what lets "Retry sending" reach it.
  const delivered = new Set(
    (
      await prisma.emailLog.findMany({
        where: {
          entity: "rfq",
          entityId: rfqId,
          template: "rfq_invitation",
          status: "SENT",
          direction: "OUTBOUND",
        },
        select: { toEmail: true },
      })
    ).map((row) => row.toEmail.toLowerCase()),
  );
  const earlier = new Map(
    (
      await prisma.rfqVendorRecipient.findMany({
        where: { rfqId, vendorId: { in: recipients.map((r) => r.vendorId) } },
        select: { vendorId: true, candidateSnapshot: true },
      })
    ).map((row) => [row.vendorId, row.candidateSnapshot] as const),
  );

  for (const recipient of recipients) {
    // Already invited, already reached, and nothing new asked of it: skip it.
    // Tagging a crane it was not asked about before is new, so that goes out.
    if (earlier.has(recipient.vendorId) && recipient.emails.some((a) => delivered.has(a.toLowerCase()))) {
      const askedBefore = new Set(taggedCraneIdsOf(earlier.get(recipient.vendorId)));
      const newlyTagged = (input.craneIds ?? []).length
        ? await prisma.crane
            .findMany({
              where: { id: { in: input.craneIds }, vendorId: recipient.vendorId },
              select: { id: true },
            })
            .then((rows: Array<{ id: string }>) => rows.filter((row) => !askedBefore.has(row.id)))
        : [];
      if (newlyTagged.length === 0) {
        skipped += 1;
        continue;
      }
    }

    let reached = true;
    if (channels.includes(MessageChannel.EMAIL)) {
      for (const address of recipient.emails) {
        try {
          const attempt = await sendTemplate({
            to: address,
            template: "rfq_invitation",
            entity: "rfq",
            entityId: rfqId,
            vars,
            replyTo: replyAddressFor(rfqId, recipient.vendorId),
            appendText: emailReplyBlock(),
          });
          if (!attempt.sent) reached = false;
        } catch {
          reached = false;
        }
      }
    }

    if (channels.includes(MessageChannel.WHATSAPP)) {
      // One message per vendor contact would spam the same office. The first
      // number is the RFQ contact; the row keeps every number for matching.
      for (const phone of recipient.phones.slice(0, 1)) {
        // Phase 3: issue flow token + vendor crane list for the Flow button (stub IDs).
        let flowToken: string | undefined;
        let flowCraneList: Array<{ id: string; title: string; description?: string }> | undefined;
        try {
          const { issueFlowToken } = await import("./whatsappFlow.service");
          const { token } = await issueFlowToken({ vendorId: recipient.vendorId, phone, purpose: "quote", rfqId });
          flowToken = token;
          // Strict spec: tagged/suggested first, then vendor's other eligible cranes of required type.
          const taggedIds = mergeTaggedCraneIds((await prisma.rfqVendorRecipient.findUnique({ where: { rfqId_vendorId: { rfqId, vendorId: recipient.vendorId } }, select: { candidateSnapshot: true } }))?.candidateSnapshot, []);
          const cranes = await prisma.crane.findMany({
            where: { vendorId: recipient.vendorId, isActive: true, typeOfCraneCode: full.craneType },
            select: { id: true, craneCode: true, make: true, model: true, capacityT: true, currentStatus: true, availableFrom: true, loadChartFileRef: true },
            orderBy: { createdAt: "desc" },
            take: 50,
          });
          const taggedSet = new Set(taggedIds);
          const sorted = [...cranes].sort((a,b)=> (taggedSet.has(a.id)?0:1) - (taggedSet.has(b.id)?0:1));
          flowCraneList = [
            ...sorted.map((c) => {
              const base = String(c.craneCode ?? `${c.make} ${c.model}`);
              const title = `${taggedSet.has(c.id) ? 'Suggested: ' : ''}${base}`.slice(0, 30);
              return {
                id: c.id,
                title,
                description: `${c.make} ${c.model} ${c.capacityT}T · ${c.currentStatus}${!c.loadChartFileRef ? ' · load chart missing' : ''}`.slice(0, 300),
              };
            }).slice(0, 29),
            { id: "not_available", title: "Not available", description: "I cannot quote this RFQ" },
          ];
        } catch (e) {
          console.error('[rfq] whatsapp flow token/list failed', e);
        }
        const attempt = await sendWhatsAppTemplate({
          to: phone,
          vendorName: recipient.vendorName,
          rfqNumber: full.rfqNumber,
          itemReference: vars.itemReference,
          requirementDetails: whatsappRequirementDetails(full, vars),
          smlContact: vars.contactLines.replace(/\n/g, " · "),
          portalUrl: String(vars.rfqUrl),
          flowToken,
          flowCraneList,
        });
        if (attempt.sent && attempt.messageId) {
          await prisma.whatsAppMessageDelivery.create({ data: { messageId: attempt.messageId, rfqId, vendorId: recipient.vendorId, toPhone: phone, status: 'sent' } }).catch(() => null);
        } else if (!attempt.sent) {
          reached = false;
          await prisma.whatsAppMessageDelivery.create({ data: { messageId: `failed:${rfqId}:${recipient.vendorId}:${Date.now()}`, rfqId, vendorId: recipient.vendorId, toPhone: phone, status: 'failed', error: attempt.error ?? 'send failed' } }).catch(() => null);
        }
      }
    }

    if (reached) sent += 1;

    // Stored now, never recomputed: cranes move, and re-deriving this later would
    // rewrite what the vendor was actually offered.
    // Tagged cranes: only this vendor's own, and only when the sender tagged.
    // An untagged send (every approved vendor) leaves the list empty, so the
    // vendor quotes any crane of its fleet.
    const taggedCraneIds = (input.craneIds ?? []).length
      ? await prisma.crane
          .findMany({
            where: { id: { in: input.craneIds }, vendorId: recipient.vendorId },
            select: { id: true },
          })
          .then((rows: Array<{ id: string }>) => rows.map((row) => row.id))
      : [];

    // The snapshot is the thread seed: one entry per crane this vendor has been
    // asked to quote. Sending again with more cranes adds to that list; it never
    // drops an earlier tag. `taggedCraneIds` below is only this dispatch, for the
    // audit trail.
    const previous = await prisma.rfqVendorRecipient.findUnique({
      where: { rfqId_vendorId: { rfqId, vendorId: recipient.vendorId } },
      select: { candidateSnapshot: true },
    });
    const mergedCraneIds = mergeTaggedCraneIds(
      previous?.candidateSnapshot,
      taggedCraneIds,
    );
    const snapshot = {
      cranes: mergedCraneIds.map((craneId) => ({ craneId })),
    };

    await prisma.rfqVendorRecipient.upsert({
      where: { rfqId_vendorId: { rfqId, vendorId: recipient.vendorId } },
      create: {
        rfqId,
        vendorId: recipient.vendorId,
        emails: recipient.emails,
        whatsappPhones: recipient.phones,
        candidateSnapshot: snapshot as never,
      },
      update: {
        emails: recipient.emails,
        candidateSnapshot: snapshot as never,
        ...(channels.includes(MessageChannel.WHATSAPP)
          ? { whatsappPhones: recipient.phones }
          : {}),
      },
    });

    sentTo.push({
      vendorId: recipient.vendorId,
      vendorName: recipient.vendorName,
      craneIds: taggedCraneIds,
    });
  }

  await prisma.rfq.update({
    where: { id: rfqId },
    data: {
      // A re-send after an award must not reopen a settled RFQ. An open RFQ
      // stays open; thread statuses carry whose turn it is.
      status: RfqStatus.OPEN,
      sentAt: new Date(),
      channels,
    },
  });

  await ensureThreadsForRfq(rfqId);

  await recordAudit({
    entity: "rfq",
    entityId: rfqId,
    action: "send",
    newValue: {
      vendors: sentTo,
      channels,
      recipients: sentTo.length,
      alreadyInvited: skipped,
    },
    actor: auditActor(actor),
  });

  // P1: dispatching an RFQ raised from an enquiry line moves that line's trail
  // to RFQ Sent. A hand-typed or SAP-fed RFQ has no line and skips this.
  if (rfq.enquiryLineId) {
    await onRfqSent(rfq.enquiryLineId, actor);
  }

  return { sent, skipped };
}

/** Candidate picker for an unsaved or saved RFQ (brief 7.9). */
export async function getCandidates(
  rfqId: string,
  rawQuery: unknown,
  actor: Actor,
) {
  assertInternal(actor);
  const query: CandidateQuery = candidateQuerySchema.parse(rawQuery ?? {});
  const rfq = await prisma.rfq.findUnique({
    where: { id: rfqId },
    select: {
      id: true,
      craneType: true,
      capacityT: true,
      requiredStartDate: true,
      durationValue: true,
      durationUnit: true,
      startDateTbc: true,
      workingDaysPerMonth: true,
      siteLocation: true,
      siteStateCode: true,
      siteLatitude: true,
      siteLongitude: true,
      siteState: { select: { name: true } },
    },
  });
  if (!rfq) throw AppError.notFound("That RFQ does not exist");
  // The Vendors tab asks the same recommendation question as Find cranes:
  // exact type, capacity within the shared 50 t band, and free for the whole
  // hire window. Nearest/Farthest only reorder this set in the browser.
  return candidatesForRfq(
    { ...rfq, site: rfq.siteState },
    { mode: query.mode, availableOnly: true },
  );
}

/**
 * Cancelling (brief 6.7). The reason is required and stored. Only the RFQ and
 * its quote threads end here — the linked enquiry line keeps its own status, so
 * cancelling a line and cancelling an RFQ stay independent actions.
 */
/**
 * The one RFQ cancellation write. Both the single-RFQ action and a bulk enquiry
 * loss call this, so status, thread closure, notices and audit cannot drift.
 */
export async function cancelRfqRecord(
  rfqId: string,
  reason: string,
  actor: Actor,
): Promise<{ status: RfqStatus; notified: number }> {
  await prisma.rfq.update({
    where: { id: rfqId },
    data: {
      status: RfqStatus.CANCELLED,
      cancelledAt: new Date(),
      cancelReason: reason,
    },
  });

  // Closing the quote threads both records why each one ended and gives us the
  // exact set of vendors who should hear about the cancellation.
  let openThreads: Awaited<ReturnType<typeof closeOpenThreadsForRfq>> = [];
  try {
    openThreads = await closeOpenThreadsForRfq(rfqId);
    await notifyThreadsClosed(openThreads, reason);
  } catch (error) {
    console.error("[rfq] quote thread cancellation failed", error);
  }

  await recordAudit({
    entity: "rfq",
    entityId: rfqId,
    action: "cancel",
    newValue: { reason },
    actor: auditActor(actor),
  });

  return {
    status: RfqStatus.CANCELLED,
    notified: new Set(openThreads.map((thread) => thread.vendorId)).size,
  };
}

export async function cancelRfq(rfqId: string, raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input: CancelRfqInput = cancelRfqSchema.parse(raw);
  const rfq = await loadRfq(rfqId);

  if (rfq.status === RfqStatus.CANCELLED) {
    throw AppError.conflict("This RFQ is already cancelled");
  }

  return cancelRfqRecord(rfqId, input.reason, actor);
}

export type { CandidateCrane };



/**
 * Everything that has happened to one RFQ, newest first, so no action is missed:
 *
 *  - audit log rows for the RFQ itself (created, edited, sent, viewed, status
 *    changes, cancelled), its quotations (submitted, revised, marked, awarded,
 *    withdrawn), its quote threads (offers, counters, accept, reject, close),
 *    its crane bookings (blocked, released) and the vendor replies matched to
 *    it (edited, converted, dismissed);
 *  - every email and WhatsApp message sent about it, delivered or failed;
 *  - every vendor reply received for it;
 *  - each quote thread opening, and threads closed by an award or a cancel;
 *  - bookings made by an award and bookings that ran to completion.
 *
 * Vendors are named here so the screen never has to show a bare id.
 */
export async function getRfqAudit(rfqId: string, actor: Actor) {
  assertInternal(actor);

  const rfq = await prisma.rfq.findUnique({ where: { id: rfqId }, select: { id: true } });
  if (!rfq) throw AppError.notFound("RFQ not found");

  const quotations = await prisma.quotation.findMany({
    where: { rfqId },
    select: { id: true, vendorId: true, version: true },
  });
  const quotationById = new Map(quotations.map((quotation) => [quotation.id, quotation]));
  // Offer and thread events are keyed by thread id, so include every thread on
  // this RFQ in the audit read.
  const threads = await prisma.quoteThread.findMany({
    where: { rfqId },
    select: {
      id: true,
      vendorId: true,
      createdAt: true,
      closedAt: true,
      closedReason: true,
      crane: { select: { craneCode: true, serialRegistrationNo: true, capacityT: true } },
    },
  });
  const reservations = await prisma.reservation.findMany({
    where: { rfqId },
    select: {
      id: true,
      type: true,
      status: true,
      startDate: true,
      endDate: true,
      createdAt: true,
      updatedAt: true,
      quotation: { select: { vendorId: true } },
      crane: { select: { craneCode: true, serialRegistrationNo: true, vendorId: true } },
      createdBy: { select: { fullName: true, email: true } },
    },
  });
  const replies = await prisma.inboundReply.findMany({
    where: { rfqId },
    select: {
      id: true,
      vendorId: true,
      channel: true,
      fromAddress: true,
      subject: true,
      bodyText: true,
      receivedAt: true,
    },
  });
  const messageEntities: Prisma.EmailLogWhereInput[] = [
    { entity: "rfq", entityId: rfqId },
    ...(quotations.length > 0
      ? [{ entity: "quotation", entityId: { in: quotations.map((quotation) => quotation.id) } }]
      : []),
    ...(threads.length > 0
      ? [{ entity: "quote_thread", entityId: { in: threads.map((thread) => thread.id) } }]
      : []),
  ];
  const messages = await prisma.emailLog.findMany({
    // Vendor replies are listed from `replies`, so only what SML sent here.
    where: { direction: "OUTBOUND", OR: messageEntities },
    orderBy: { createdAt: "desc" },
    take: 1000,
    select: {
      id: true,
      toEmail: true,
      ccEmail: true,
      template: true,
      subject: true,
      status: true,
      error: true,
      channel: true,
      entity: true,
      entityId: true,
      createdAt: true,
    },
  });

  const rows = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: "rfq", entityId: rfqId },
        ...(quotations.length > 0
          ? [{ entity: "quotation", entityId: { in: quotations.map((quotation) => quotation.id) } }]
          : []),
        ...(threads.length > 0
          ? [{ entity: "quote_thread", entityId: { in: threads.map((thread) => thread.id) } }]
          : []),
        ...(reservations.length > 0
          ? [{ entity: "reservation", entityId: { in: reservations.map((row) => row.id) } }]
          : []),
        ...(replies.length > 0
          ? [{ entity: "inbound_reply", entityId: { in: replies.map((reply) => reply.id) } }]
          : []),
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 2000,
    select: {
      id: true,
      entity: true,
      entityId: true,
      action: true,
      oldValue: true,
      newValue: true,
      actorRole: true,
      actorName: true,
      onBehalfOfVendor: true,
      createdAt: true,
      actor: { select: { fullName: true, email: true } },
    },
  });

  const vendorIds = new Set<string>();
  for (const quotation of quotations) vendorIds.add(quotation.vendorId);
  for (const thread of threads) vendorIds.add(thread.vendorId);
  for (const reply of replies) if (reply.vendorId) vendorIds.add(reply.vendorId);
  for (const row of reservations) if (row.crane?.vendorId) vendorIds.add(row.crane.vendorId);
  for (const row of rows) {
    const value = row.newValue as { vendorId?: unknown; vendorIds?: unknown } | null;
    if (typeof value?.vendorId === "string") vendorIds.add(value.vendorId);
    if (Array.isArray(value?.vendorIds)) {
      for (const id of value.vendorIds) if (typeof id === "string") vendorIds.add(id);
    }
  }
  const vendors = vendorIds.size
    ? await prisma.vendor.findMany({
        where: { id: { in: [...vendorIds] } },
        select: { id: true, name: true },
      })
    : [];
  const vendorNames = Object.fromEntries(
    vendors.map((vendor) => [vendor.id, vendor.name ?? "A vendor"]),
  );

  const logged = rows.map((row) => {
      const quotation = row.entity === "quotation" ? quotationById.get(row.entityId) : undefined;
      const payload = row.newValue as { vendorId?: unknown; quotationVersion?: unknown } | null;
      return {
        id: row.id,
        at: row.createdAt.toISOString(),
        entity: row.entity,
        action: row.action,
        actor: row.actor?.fullName ?? row.actor?.email ?? row.actorName ?? null,
        actorRole: row.actorRole,
        onBehalfOfVendor: row.onBehalfOfVendor,
        vendorId:
          quotation?.vendorId ??
          (typeof payload?.vendorId === "string" ? payload.vendorId : null) ??
          (row.entity === "quote_thread"
            ? (threads.find((thread) => thread.id === row.entityId)?.vendorId ?? null)
            : null),
        quotationVersion:
          quotation?.version ??
          (typeof payload?.quotationVersion === "number" ? payload.quotationVersion : null),
        oldValue: row.oldValue,
        newValue: row.newValue,
      };
    });

  type AuditEvent = (typeof logged)[number];
  const event = (
    id: string,
    at: Date,
    entity: string,
    action: string,
    vendorId: string | null,
    newValue: Record<string, unknown>,
    actorName: string | null = null,
  ): AuditEvent => ({
    id,
    at: at.toISOString(),
    entity,
    action,
    actor: actorName,
    actorRole: null,
    onBehalfOfVendor: false,
    vendorId,
    quotationVersion: null,
    oldValue: null,
    newValue: newValue as AuditEvent["newValue"],
  });

  const threadVendor = new Map(threads.map((thread) => [thread.id, thread.vendorId]));
  const quotationVendor = new Map(quotations.map((quotation) => [quotation.id, quotation.vendorId]));
  const derived: AuditEvent[] = [];

  for (const message of messages) {
    const vendorId =
      message.entity === "quote_thread"
        ? (threadVendor.get(message.entityId ?? "") ?? null)
        : message.entity === "quotation"
          ? (quotationVendor.get(message.entityId ?? "") ?? null)
          : null;
    derived.push(
      event(`message:${message.id}`, message.createdAt, "message", message.status.toLowerCase(), vendorId, {
        channel: message.channel,
        to: message.toEmail,
        cc: message.ccEmail,
        subject: message.subject,
        template: message.template,
        error: message.error,
      }),
    );
  }

  for (const reply of replies) {
    derived.push(
      event(`reply:${reply.id}`, reply.receivedAt, "inbound_reply", "received", reply.vendorId, {
        channel: reply.channel,
        from: reply.fromAddress,
        subject: reply.subject,
        excerpt: reply.bodyText.length > 280 ? `${reply.bodyText.slice(0, 280)}…` : reply.bodyText,
      }),
    );
  }

  for (const thread of threads) {
    const crane = thread.crane
      ? `${thread.crane.craneCode} · ${thread.crane.serialRegistrationNo} (${formatCapacityT(Number(thread.crane.capacityT))})`
      : null;
    derived.push(event(`thread-open:${thread.id}`, thread.createdAt, "quote_thread", "opened", thread.vendorId, { crane }));
    // Closures made by an award or a cancel are not logged per thread; the
    // vendor's and SML's own closes (withdraw, decline, reject) already are.
    if (
      thread.closedAt &&
      (thread.closedReason === "OTHER_VENDOR_AWARDED" ||
        thread.closedReason === "OTHER_CRANE_AWARDED" ||
        thread.closedReason === "RFQ_CANCELLED")
    ) {
      derived.push(
        event(`thread-close:${thread.id}`, thread.closedAt, "quote_thread", "auto_closed", thread.vendorId, {
          crane,
          reason: thread.closedReason,
        }),
      );
    }
  }

  for (const row of reservations) {
    const vendorId = row.quotation?.vendorId ?? row.crane?.vendorId ?? null;
    const detail = {
      crane: row.crane ? `${row.crane.craneCode} · ${row.crane.serialRegistrationNo}` : null,
      type: row.type,
      startDate: row.startDate,
      endDate: row.endDate,
    };
    // Blocks are logged when made; bookings come from the award, so list them here.
    if (row.type === "BOOKED") {
      derived.push(
        event(
          `booking:${row.id}`,
          row.createdAt,
          "reservation",
          "booked",
          vendorId,
          detail,
          row.createdBy?.fullName ?? row.createdBy?.email ?? null,
        ),
      );
    }
    if (row.status === "COMPLETED") {
      derived.push(event(`booking-done:${row.id}`, row.updatedAt, "reservation", "completed", vendorId, detail));
    }
  }

  const events = [...logged, ...derived].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  return {
    events,
    vendorNames,
  };
}
