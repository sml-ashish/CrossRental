import { api } from "@/lib/api";

/**
 * Admin-only configuration (brief 6.4, phase D3).
 *
 * `rateDayBasis` decides how a quoted month converts to days for every
 * quotation total. The master lists start empty and an admin fills them in,
 * so their values can be entered without a code change.
 */

export type RateDayBasis = "CALENDAR_DAYS" | "WORKING_DAYS_PER_MONTH";

export type QuoteRankRule = "TOTAL_ESTIMATED_COST";

export const MASTER_LIST_KEYS = [
  "BUSINESS_VERTICAL",
  "QUOTATION_MARK_REASON_CODES",
  "AWARD_REASON_CODES",
] as const;

export type MasterListKey = (typeof MASTER_LIST_KEYS)[number];

export const MASTER_LIST_LABELS: Record<MasterListKey, string> = {
  BUSINESS_VERTICAL: "Business vertical",
  QUOTATION_MARK_REASON_CODES: "Quote mark reason codes",
  AWARD_REASON_CODES: "Award reason codes",
};

/** P3: the reason-code lists used by the comparison and award screens. */
export const QUOTE_MASTER_LIST_KEYS: readonly MasterListKey[] = [
  "QUOTATION_MARK_REASON_CODES",
  "AWARD_REASON_CODES",
];

export type MasterLists = Record<MasterListKey, string[]>;

export interface PortalSettings {
  rateDayBasis: RateDayBasis;
  quoteRankRule: QuoteRankRule;
  alertRfqSlaHours: number;
  alertBookingLeadDays: number;
  alertEmailsEnabled: boolean;
  reportRetentionMonths: number;
}

export async function loadSettings(): Promise<{ settings: PortalSettings }> {
  return api<{ settings: PortalSettings }>("/settings");
}

export async function updateSettings(
  rateDayBasis: RateDayBasis,
): Promise<{ settings: PortalSettings }> {
  return api<{ settings: PortalSettings }>("/settings", {
    method: "PATCH",
    body: { rateDayBasis },
  });
}

export async function loadMasterLists(): Promise<MasterLists> {
  const res = await api<{ masterLists: MasterLists }>("/settings/master-lists");
  return res.masterLists;
}

export async function updateMasterList(
  name: MasterListKey,
  values: string[],
): Promise<{ name: MasterListKey; values: string[] }> {
  return api<{ name: MasterListKey; values: string[] }>(`/settings/master-lists/${name}`, {
    method: "PUT",
    body: { values },
  });
}

/** P5 alert SLAs and retention, all editable on the settings screen. */
export type AlertSettings = Pick<
  PortalSettings,
  | "alertRfqSlaHours"
  | "alertBookingLeadDays"
  | "alertEmailsEnabled"
  | "reportRetentionMonths"
>;

export type PortalSettingsP5 = PortalSettings & AlertSettings;

export async function updateAlertSettings(
  input: Partial<AlertSettings & { rateDayBasis: RateDayBasis }>,
): Promise<{ settings: PortalSettingsP5 }> {
  return api<{ settings: PortalSettingsP5 }>("/settings", {
    method: "PATCH",
    body: input,
  });
}

export interface MobilisationRate {
  id: string;
  craneTypeCode: string;
  craneTypeName: string;
  capacityMinT: number;
  capacityMaxT: number | null;
  ownershipType: "VENDOR" | "SML" | null;
  ratePerKm: number;
  isActive: boolean;
}

export async function loadMobilisationRates(): Promise<MobilisationRate[]> {
  const res = await api<{ rates: MobilisationRate[] }>("/settings/mobilisation-rates");
  return res.rates;
}

export async function updateMobilisationRate(
  id: string,
  input: Partial<Pick<MobilisationRate, "ratePerKm" | "capacityMinT" | "capacityMaxT" | "ownershipType" | "isActive">>,
): Promise<MobilisationRate> {
  const res = await api<{ rate: MobilisationRate }>(`/settings/mobilisation-rates/${id}`, {
    method: "PATCH",
    body: input,
  });
  return res.rate;
}

export async function createMobilisationRate(input: {
  craneTypeCode: string;
  capacityMinT: number;
  capacityMaxT: number | null;
  ownershipType: "VENDOR" | "SML" | null;
  ratePerKm: number;
}): Promise<MobilisationRate> {
  const res = await api<{ rate: MobilisationRate }>("/settings/mobilisation-rates", {
    method: "POST",
    body: input,
  });
  return res.rate;
}

export interface EmailTemplateRow {
  key: string;
  subject: string;
  bodyHtml: string;
  updatedAt: string;
}

export async function loadEmailTemplates(): Promise<EmailTemplateRow[]> {
  const res = await api<{ templates: EmailTemplateRow[] }>("/settings/email-templates");
  return res.templates;
}

export async function updateEmailTemplate(
  key: string,
  input: { subject: string; bodyHtml: string },
): Promise<EmailTemplateRow> {
  const res = await api<{ template: EmailTemplateRow }>(`/settings/email-templates/${key}`, {
    method: "PUT",
    body: input,
  });
  return res.template;
}

export interface StateRegionRow {
  code: string;
  name: string;
  region: string | null;
}

export async function loadStateRegions(): Promise<StateRegionRow[]> {
  const res = await api<{ states: StateRegionRow[] }>("/settings/states");
  return res.states;
}

export async function updateStateRegion(
  code: string,
  region: string | null,
): Promise<StateRegionRow> {
  const res = await api<{ state: StateRegionRow }>(`/settings/states/${code}`, {
    method: "PATCH",
    body: { region },
  });
  return res.state;
}

/** A credential another system uses to push vendor invitations to us. */
export interface ApiKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  isActive: boolean;
  createdAt: string;
  createdByEmail: string;
  lastUsedAt: string | null;
  requestCount: number;
}

export async function loadApiKeys(): Promise<ApiKeyRow[]> {
  const res = await api<{ keys: ApiKeyRow[] }>("/settings/api-keys");
  return res.keys;
}

/** The secret comes back once, here, and is never stored in readable form. */
export function createApiKey(name: string) {
  return api<{ key: ApiKeyRow; secret: string }>("/settings/api-keys", { method: "POST", body: { name } });
}

export function setApiKeyActive(id: string, isActive: boolean) {
  return api<{ key: ApiKeyRow }>(`/settings/api-keys/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { isActive },
  });
}

export function revokeApiKey(id: string) {
  return api<{ ok: true }>(`/settings/api-keys/${encodeURIComponent(id)}`, { method: "DELETE" });
}
