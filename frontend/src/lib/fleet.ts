import { api, apiUpload, getStoredToken } from "@/lib/api";
import type { CraneStatus as SharedCraneStatus } from "./craneStatus";

/**
 * Client for the M3 fleet endpoints (brief 7.4).
 *
 * The screens never build a URL or decide what a vendor may see — the backend
 * owns both (brief 6.6). In particular there is no `vendorId` in any payload
 * here, because the server derives it from the token and ignores one that is
 * sent anyway.
 *
 * Crane status values, words and rules are defined in `lib/craneStatus.ts` and
 * re-exported here for the fleet screens that already import them from here.
 */

export {
  CRANE_STATUS_VALUES as VENDOR_STATUSES,
  CRANE_STATUS_VALUES as NEW_CRANE_STATUSES,
  CRANE_STATUS_LABELS,
  clearsAvailableFrom,
  craneFill,
  craneStatusCompactLabel,
  craneStatusLabel,
  isAvailableLikeStatus,
  isAvailableStatus,
  isBusyStatus,
  isInformationalStatus,
  isMaintenanceStatus,
} from "./craneStatus";

export type VendorCraneStatus = SharedCraneStatus;
export type CraneStatus = SharedCraneStatus;

export type CraneApprovalStatus = "APPROVED" | "PENDING";

export interface CraneFreshness {
  daysSinceUpdate: number;
  dueForUpdate: boolean;
  stale: boolean;
  staleSince: string | null;
}

export interface LoadChart {
  fileName: string;
  mimeType: string;
  sizeBytes: number | null;
}

export interface Crane {
  id: string;
  vendorId: string;
  typeOfCraneCode: string;
  typeOfCrane: { code: string; name: string } | null;
  capacityT: number;
  currentStatus: CraneStatus;
  /** Deployed to the booked RFQ's site; only possible while RESERVED. */
  isDeployed: boolean;
  currentLocation: string;
  stateCode: string;
  state: { code: string; name: string } | null;
  make: string;
  model: string;
  yom: number;
  mainBoomM: number | null;
  fixedJibM: number | null;
  luffingJibM: number | null;
  windJibM: number | null;
  serialRegistrationNo: string;
  pincode: string | null;
  latitude: number | null;
  longitude: number | null;
  coordinateSource: "auto" | "manual" | null;
  geocodedBy: string | null;
  geocodedAt: string | null;
  locationUnverified: boolean;
  freshness: CraneFreshness;
  availableFrom: string | null;
  /** Brief D4: when an under-maintenance crane is expected back. */
  expectedReadyDate: string | null;
  /** Brief D1: last change was made by SML on this vendor's behalf. */
  updatedOnBehalf: boolean;
  loadChart: LoadChart | null;
  ownershipType: string;
  isActive: boolean;
  approvalStatus: CraneApprovalStatus;
  remarks: string | null;
  statusUpdatedAt: string;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
  /** Present for internal readers, so a queue can say whose crane it is. */
  vendorName?: string | null;
}

/**
 * A deployed crane's location is the booked RFQ's site, not a yard address
 * the vendor can move by hand. Turn the flag off in the status editor first.
 */
export function isSystemLocked(crane: Crane): boolean {
  return crane.isDeployed;
}

/** The form as edited. Empty optional lengths are sent as null, not "". */
export interface CraneForm {
  typeOfCraneCode: string;
  capacityT: string;
  currentStatus: string;
  isDeployed: boolean;
  currentLocation: string;
  stateCode: string;
  make: string;
  model: string;
  yom: string;
  mainBoomM: string;
  fixedJibM: string;
  luffingJibM: string;
  windJibM: string;
  serialRegistrationNo: string;
  pincode: string;
  latitude: string;
  longitude: string;
  remarks: string;
  /** Only meaningful while UNDER_MAINTENANCE (brief D4). */
  expectedReadyDate: string;
}

export const EMPTY_CRANE_FORM: CraneForm = {
  typeOfCraneCode: "",
  capacityT: "",
  currentStatus: "AVAILABLE",
  isDeployed: false,
  currentLocation: "",
  stateCode: "",
  make: "",
  model: "",
  yom: "",
  mainBoomM: "",
  fixedJibM: "",
  luffingJibM: "",
  windJibM: "",
  serialRegistrationNo: "",
  pincode: "",
  latitude: "",
  longitude: "",
  remarks: "",
  expectedReadyDate: "",
};

export interface ReferenceOption {
  code: string;
  name: string;
}

export function fetchReferenceData(): Promise<{ states: ReferenceOption[]; craneTypes: ReferenceOption[] }> {
  // Authenticated: unlike the public onboarding list, this is the vendor's own
  // dropdown data and the route is already behind a login.
  return api("/vendors/reference-data");
}

/** Shapes the form for editing, turning null lengths back into empty inputs. */
export function craneToForm(crane: Crane): CraneForm {
  return {
    typeOfCraneCode: crane.typeOfCraneCode,
    capacityT: String(crane.capacityT),
    currentStatus: crane.currentStatus,
    isDeployed: crane.isDeployed,
    currentLocation: crane.currentLocation,
    stateCode: crane.stateCode,
    make: crane.make,
    model: crane.model,
    yom: String(crane.yom),
    mainBoomM: crane.mainBoomM === null ? "" : String(crane.mainBoomM),
    fixedJibM: crane.fixedJibM === null ? "" : String(crane.fixedJibM),
    luffingJibM: crane.luffingJibM === null ? "" : String(crane.luffingJibM),
    windJibM: crane.windJibM === null ? "" : String(crane.windJibM),
    serialRegistrationNo: crane.serialRegistrationNo,
    pincode: crane.pincode ?? "",
    latitude: crane.latitude === null ? "" : String(crane.latitude),
    longitude: crane.longitude === null ? "" : String(crane.longitude),
    remarks: crane.remarks ?? "",
    expectedReadyDate: crane.expectedReadyDate
      ? crane.expectedReadyDate.slice(0, 10)
      : "",
  };
}

/** One serialisation of the form, so create and edit cannot drift apart. */
function toPayload(form: CraneForm) {
  const optionalLength = (value: string) => {
    const text = value.trim();
    if (text === "" || /^n\/?a$/i.test(text)) return null;
    return Number(text);
  };
  const coordinate = (value: string) => {
    const text = value.trim();
    return text === "" ? null : Number(text);
  };

  return {
    typeOfCraneCode: form.typeOfCraneCode,
    capacityT: Number(form.capacityT),
    currentStatus: form.currentStatus,
    // The server also refuses this unless the status is RESERVED; sending false
    // here lets an edit that leaves RESERVED clear the flag cleanly.
    isDeployed: form.currentStatus === "RESERVED" && form.isDeployed,
    currentLocation: form.currentLocation.trim(),
    stateCode: form.stateCode,
    make: form.make.trim(),
    model: form.model.trim(),
    yom: Number(form.yom),
    mainBoomM: Number(form.mainBoomM),
    fixedJibM: optionalLength(form.fixedJibM),
    luffingJibM: optionalLength(form.luffingJibM),
    windJibM: optionalLength(form.windJibM),
    serialRegistrationNo: form.serialRegistrationNo.trim(),
    pincode: form.pincode.trim() || null,
    latitude: coordinate(form.latitude),
    longitude: coordinate(form.longitude),
    remarks: form.remarks.trim() || null,
    // Only meaningful while under maintenance; cleared otherwise so a stale
    // date does not linger next to an Available crane.
    expectedReadyDate:
      form.currentStatus === "UNDER_MAINTENANCE" && form.expectedReadyDate.trim()
        ? form.expectedReadyDate.trim()
        : null,
  };
}

export interface ListCranesFilters {
  status?: string;
  typeOfCraneCode?: string;
  stateCode?: string;
  search?: string;
  includeInactive?: boolean;
  /** Internal readers only: narrow the list to one vendor (brief D1). */
  vendorId?: string;
}

export function listCranes(filters: ListCranesFilters = {}): Promise<{ cranes: Crane[] }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "" && value !== false) {
      params.set(key, String(value));
    }
  }
  const query = params.toString();
  return api(`/cranes${query ? `?${query}` : ""}`);
}

/** A booking or block that holds the crane from today on. */
export interface UpcomingReservation {
  id: string;
  type: "BOOKED" | "BLOCKED";
  state: "ongoing" | "upcoming";
  startDate: string;
  endDate: string;
  rfq: { id: string; rfqNumber: string; siteLocation: string; siteStateName: string | null } | null;
  /** Only for SML users; vendors never see the enquiry. */
  enquiry: { id: string; enquiryNo: string; lineNo: number } | null;
  rentalRate: number | null;
  rateBasis: "PER_DAY" | "PER_MONTH" | null;
}

export function getUpcomingReservations(craneId: string): Promise<{ reservations: UpcomingReservation[] }> {
  return api(`/cranes/${craneId}/reservations/upcoming`);
}

export function getCrane(craneId: string): Promise<{ crane: Crane }> {
  return api(`/cranes/${craneId}`);
}

/**
 * Creates a crane.
 *
 * - An SML user passes `vendorId` to write on a vendor's behalf (brief D1); a
 *   vendor omits it and the backend takes it from the token.
 * - `availableFrom` is carried separately because it is required only when the
 *   status is RESERVED, and is not part of the crane form itself.
 */
export function createCrane(
  form: CraneForm,
  extra: { vendorId?: string; availableFrom?: string | null } = {},
): Promise<{ crane: Crane }> {
  const body: Record<string, unknown> = { ...toPayload(form) };
  if (extra.vendorId) body.vendorId = extra.vendorId;
  if (extra.availableFrom !== undefined) body.availableFrom = extra.availableFrom;
  return api("/cranes", { method: "POST", body });
}

/**
 * Edits a crane.
 *
 * `availableFrom` is carried separately for the same reason as `createCrane`:
 * it is required only while the status is RESERVED and is not part of the crane
 * form, so `toPayload` would otherwise drop a date the vendor just set.
 */
export function updateCrane(
  craneId: string,
  form: CraneForm,
  extra: { availableFrom?: string | null } = {},
): Promise<{ crane: Crane }> {
  const body: Record<string, unknown> = { ...toPayload(form) };
  if (extra.availableFrom !== undefined) body.availableFrom = extra.availableFrom;
  return api(`/cranes/${craneId}`, { method: "PUT", body });
}

export interface QuickUpdate {
  currentStatus: string;
  currentLocation: string;
  stateCode: string;
  availableFrom?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /** Optional pincode, so a location fix can carry the full address. */
  pincode?: string | null;
  expectedReadyDate?: string | null;
  /** Only accepted while currentStatus is RESERVED. */
  isDeployed?: boolean;
}

export function quickUpdateCrane(craneId: string, input: QuickUpdate): Promise<{ crane: Crane }> {
  return api(`/cranes/${craneId}/status-location`, { method: "PATCH", body: input });
}

/** Returns a prefill for the add form. The vendor still reviews and submits it. */
export function duplicateCrane(craneId: string): Promise<{
  prefill: Partial<CraneForm> & {
    /** The chart on the crane being copied, so the form can say it comes along. */
    loadChart?: { fileName: string; mimeType: string; sizeBytes: number | null } | null;
  };
}> {
  return api(`/cranes/${craneId}/duplicate`);
}

/** Gives `craneId` its own copy of `sourceCraneId`'s load chart. */
export function copyLoadChart(craneId: string, sourceCraneId: string): Promise<{ crane: Crane }> {
  return api(`/cranes/${craneId}/load-chart/copy`, { method: "POST", body: { sourceCraneId } });
}

export function confirmCraneAccurate(craneId: string): Promise<{ crane: Crane }> {
  return api(`/cranes/${craneId}/confirm-accurate`, { method: "POST" });
}

export function deactivateCrane(craneId: string): Promise<{ crane: Crane }> {
  return api(`/cranes/${craneId}/deactivate`, { method: "POST" });
}

export function reactivateCrane(craneId: string): Promise<{ crane: Crane }> {
  return api(`/cranes/${craneId}/reactivate`, { method: "POST" });
}

export function uploadLoadChart(craneId: string, file: File): Promise<{ crane: Crane }> {
  return apiUpload(`/cranes/${craneId}/load-chart`, file, { method: "POST" });
}

/**
 * The fields a pasted Google Maps link can fill (brief 6.3).
 *
 * Nullable because a link rarely knows everything: the pin and the place may be
 * there while the pincode is not. The form applies only the values that came
 * back, so a missing field is left as the vendor typed it.
 */
export interface LocationSuggestion {
  latitude: number | null;
  longitude: number | null;
  currentLocation: string | null;
  stateCode: string | null;
  stateName: string | null;
  pincode: string | null;
  source: "maps_link" | "place_text" | "none";
  note: string | null;
}

/**
 * Asks the backend to read a Google Maps link. A preview only — the crane is
 * saved by the normal create/update call after the vendor reviews the values.
 */
/** Towns on the city list for one state, for the crane City dropdown. */
export async function fetchCities(stateCode: string): Promise<string[]> {
  const { cities } = await api<{ cities: string[] }>(
    `/cranes/cities?state=${encodeURIComponent(stateCode)}`,
  );
  return cities;
}

export function previewLocationFromLink(
  link: string,
): Promise<{ location: LocationSuggestion }> {
  return api("/cranes/location-preview", { method: "POST", body: { link } });
}

/**
 * Bulk upload (sales and admin only, brief D1).
 *
 * One vendor per file: the vendor is chosen in the portal and sent alongside the
 * sheet, so the workbook itself has no vendor column and cannot be pointed at
 * someone else's fleet.
 */
export interface BulkRowResult {
  /** Excel row number, so a report can point at the line to fix. */
  row: number;
  serial: string | null;
  /** `valid` is what `imported` would become — the dry-run wording. */
  status: "imported" | "valid" | "skipped" | "failed";
  message: string | null;
  warnings: string[];
}

export interface BulkImportResult {
  dryRun: boolean;
  summary: {
    total: number;
    imported: number;
    /** Rows that would import in a dry run; 0 once the import has run. */
    valid: number;
    skipped: number;
    failed: number;
    unlocated: number;
  };
  rows: BulkRowResult[];
}

/**
 * Validates the sheet and returns the per-row report without writing anything.
 * The screen shows this as a preview so a broken file is caught before it
 * half-imports.
 */
export function previewBulkCranes(vendorId: string | undefined, file: File): Promise<BulkImportResult> {
  return apiUpload(`/cranes/bulk?dryRun=true`, file, {
    method: "POST",
    fields: vendorId ? { vendorId } : {},
  });
}

/** Writes the valid rows. A vendor leaves `vendorId` out: it uploads to its own fleet. */
export function importBulkCranes(vendorId: string | undefined, file: File): Promise<BulkImportResult> {
  return apiUpload(`/cranes/bulk?dryRun=false`, file, {
    method: "POST",
    fields: vendorId ? { vendorId } : {},
  });
}

/**
 * Downloads the import template through the authenticated API.
 *
 * Same object-URL dance as the load chart: a plain link would arrive without the
 * bearer token.
 */
export async function downloadBulkCraneTemplate(): Promise<void> {
  const base = import.meta.env.VITE_API_BASE_URL ?? "/api";
  const response = await fetch(`${base}/cranes/bulk/template`, {
    headers: { Authorization: `Bearer ${getStoredToken() ?? ""}` },
  });
  if (!response.ok) throw new Error("The template could not be downloaded.");

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "crossrentel-crane-upload.xlsx";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Downloads the chart through the authenticated API.
 *
 * A plain link would not carry the bearer token, so the bytes are fetched here
 * and handed to the browser as an object URL.
 */
async function fetchLoadChartBlob(craneId: string): Promise<Blob> {
  const base = import.meta.env.VITE_API_BASE_URL ?? "/api";
  const response = await fetch(`${base}/cranes/${craneId}/load-chart`, {
    headers: { Authorization: `Bearer ${getStoredToken() ?? ""}` },
  });
  if (!response.ok) throw new Error("The load chart could not be downloaded.");
  return response.blob();
}

export async function downloadLoadChart(crane: Crane): Promise<void> {
  const blob = await fetchLoadChartBlob(crane.id);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = crane.loadChart?.fileName ?? "load-chart";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Opens the chart in a new tab, for the read-only places (the RFQ candidate
 * picker) where a sales user wants to look at it rather than file it away.
 *
 * The tab is claimed synchronously so a popup blocker still sees a user
 * gesture; the bytes arrive afterwards through the bearer-token fetch and are
 * handed over as an object URL. If the browser refuses the tab, the chart
 * downloads instead — the user still gets the file.
 */
export async function openLoadChart(craneId: string): Promise<void> {
  const tab = window.open("", "_blank");
  try {
    const blob = await fetchLoadChartBlob(craneId);
    const url = URL.createObjectURL(blob);
    if (tab) {
      tab.location.href = url;
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return;
    }
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "load-chart";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  } catch (error) {
    tab?.close();
    throw error;
  }
}