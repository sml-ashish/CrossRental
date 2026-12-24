import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/database";
import { env } from "../config/env";
import { recordAudit } from "./audit.service";
import type { AuthedRequest } from "../middleware/auth";

/**
 * Outbound integration to Salesforce (CRM).
 *
 * When a crane is created or updated, a crane event is queued in
 * `outbound_events` and a background job POSTs it to Salesforce using an
 * OAuth 2.0 access token from the client-credentials flow. The integration is
 * inert unless `SALESFORCE_ENABLED` is true and the client id, secret and
 * events URL are all present — every public function no-ops when disabled.
 *
 * The access token is cached in-process and refreshed shortly before expiry.
 * A 401 from Salesforce clears the cache so the next attempt fetches a fresh
 * token instead of retrying the stale one.
 */

// --- configuration ----------------------------------------------------------

export function salesforceConfigured(): boolean {
  const s = env.salesforce;
  return Boolean(s.enabled && s.clientId && s.clientSecret && s.eventsUrl);
}

// --- token service (OAuth 2.0 client credentials) ---------------------------

interface CachedToken {
  accessToken: string;
  instanceUrl: string;
  /** Epoch ms after which the token must be refreshed. */
  refreshAt: number;
}

let cachedToken: CachedToken | null = null;

/** How long before the nominal expiry to refresh, in ms. */
const REFRESH_SKEW_MS = 5 * 60_000;
/** Fallback token lifetime when Salesforce does not send `expires_in`. */
const DEFAULT_TOKEN_TTL_MS = 2 * 60 * 60_000;

async function fetchAccessToken(): Promise<CachedToken> {
  const s = env.salesforce;
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: s.clientId,
    client_secret: s.clientSecret,
  });
  const response = await fetch(`${s.loginUrl}/services/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const payload = (await response.json().catch(() => null)) as {
    access_token?: string;
    instance_url?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  } | null;

  if (!response.ok || !payload?.access_token) {
    const detail =
      payload?.error_description ?? payload?.error ?? `HTTP ${response.status}`;
    throw new Error(`Salesforce token request failed: ${detail}`);
  }

  const ttlMs = (payload.expires_in && payload.expires_in > 60 ? payload.expires_in : DEFAULT_TOKEN_TTL_MS / 1000) * 1000;
  return {
    accessToken: payload.access_token,
    instanceUrl: payload.instance_url ?? s.instanceUrl,
    refreshAt: Date.now() + ttlMs - REFRESH_SKEW_MS,
  };
}

/** Returns a cached token, fetching a fresh one when expired or near expiry. */
export async function getAccessToken(): Promise<{ accessToken: string; instanceUrl: string }> {
  if (cachedToken && cachedToken.refreshAt > Date.now()) {
    return { accessToken: cachedToken.accessToken, instanceUrl: cachedToken.instanceUrl };
  }
  cachedToken = await fetchAccessToken();
  return { accessToken: cachedToken.accessToken, instanceUrl: cachedToken.instanceUrl };
}

/** Drops the cached token, e.g. after Salesforce rejects it with a 401. */
export function clearTokenCache(): void {
  cachedToken = null;
}

// --- event payload ----------------------------------------------------------

export interface SalesforceCraneEvent {
  eventId: number;
  occurredAt: string;
  vendor: { vendorCode: string; vendorName: string };
  cranes: Array<Record<string, unknown>>;
}

/** The crane fields included in the event payload, mapped from the DB row. */
export function craneEventFields(
  crane: {
    id: string;
    craneCode: string;
    typeOfCraneCode: string;
    capacityT: Prisma.Decimal | number;
    make: string | null;
    model: string | null;
    yom: number | null;
    currentLocation: string;
    stateCode: string;
    stateName: string;
    mainBoomM: Prisma.Decimal | number | null;
    fixedJibM: Prisma.Decimal | number | null;
    luffingJibM: Prisma.Decimal | number | null;
    availableFrom: Date | null;
    currentStatus: string;
  },
  vendorCode: string,
): Record<string, unknown> {
  // craneCode format: <TAG>-<NNNNNN>, e.g. VCD-000022.
  // The numeric part is the serial number Salesforce expects as `id`.
  // The tag is the vendor code fallback when the vendor has no vendorCode.
  const [tag, serial] = crane.craneCode.split("-");
  const serialNumber = serial ? parseInt(serial, 10) : 0;
  const effectiveVendorCode = vendorCode || tag || "VEN";
  return {
    id: serialNumber,
    craneCode: crane.craneCode,
    typeOfCraneCode: crane.typeOfCraneCode,
    capacityT: Number(crane.capacityT),
    make: crane.make,
    model: crane.model,
    yom: crane.yom,
    currentLocation: crane.currentLocation,
    state: crane.stateName,
    mainBoomM: crane.mainBoomM === null ? null : Number(crane.mainBoomM),
    fixedJibM: crane.fixedJibM === null ? null : Number(crane.fixedJibM),
    luffingJibM: crane.luffingJibM === null ? null : Number(crane.luffingJibM),
    availableFrom: crane.availableFrom ? crane.availableFrom.toISOString().slice(0, 10) : null,
    status: crane.currentStatus,
    // Stable key for Salesforce external-ID upserts: {vendorCode}_{craneCode}.
    // A retried event updates the same Salesforce record instead of duplicating.
    uniqueKey: `${effectiveVendorCode}_${crane.craneCode}`,
  };
}

// --- dispatch (called from crane create/update) ------------------------------

/** The crane fields needed to build a Salesforce event payload. */
export interface SalesforceCraneInput {
  id: string;
  craneCode: string;
  typeOfCraneCode: string;
  capacityT: Prisma.Decimal | number;
  make: string | null;
  model: string | null;
  yom: number | null;
  currentLocation: string;
  stateCode: string;
  stateName: string;
  mainBoomM: Prisma.Decimal | number | null;
  fixedJibM: Prisma.Decimal | number | null;
  luffingJibM: Prisma.Decimal | number | null;
  availableFrom: Date | null;
  currentStatus: string;
}

/**
 * Queues a crane event for Salesforce and writes an audit entry. Safe to call
 * on every create/update: it no-ops when the integration is not configured,
 * and a failure to queue or audit never breaks the crane write itself.
 */
export async function dispatchCraneEvent(input: {
  type: "crane_created" | "crane_updated";
  crane: SalesforceCraneInput;
  vendor: { vendorCode: string | null; name: string | null };
  actor: AuthedRequest["user"];
}): Promise<void> {
  if (!salesforceConfigured()) return;
  try {
    // Fall back to the crane code tag when the vendor has no vendorCode.
    const tag = input.crane.craneCode.split("-")[0] || "VEN";
    const vendorCode = input.vendor.vendorCode || tag;
    const payload: SalesforceCraneEvent = {
      eventId: Date.now(),
      occurredAt: new Date().toISOString(),
      vendor: {
        vendorCode,
        vendorName: input.vendor.name ?? "",
      },
      cranes: [craneEventFields(input.crane, vendorCode)],
    };
    const event = await prisma.outboundEvent.create({
      data: {
        eventId: String(payload.eventId),
        type: input.type,
        craneId: input.crane.id,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });
    await recordAudit({
      entity: "salesforce_event",
      entityId: String(payload.eventId),
      action: "queued",
      craneId: input.crane.id,
      actor: input.actor,
      newValue: {
        type: input.type,
        craneCode: input.crane.craneCode,
        vendorCode: payload.vendor.vendorCode,
      },
    });
    // Send immediately — event-driven, not interval-based. If Salesforce is
    // unreachable the event stays PENDING and the background job retries it.
    await sendAndRecordEvent(event);
  } catch (error) {
    // A queue or send failure must never fail the crane write it followed.
    console.error("[salesforce] failed to dispatch crane event", error);
  }
}

/**
 * Queues and sends one batched event containing multiple cranes from the same
 * vendor (e.g. a bulk upload). All cranes share the vendor object at the top
 * level; each crane carries its own uniqueKey for upserts.
 */
export async function dispatchCraneBatch(input: {
  type: "crane_created" | "crane_updated";
  cranes: SalesforceCraneInput[];
  vendor: { vendorCode: string | null; name: string | null };
  actor: AuthedRequest["user"];
}): Promise<void> {
  if (!salesforceConfigured() || input.cranes.length === 0) return;
  try {
    // Fall back to the first crane's code tag when the vendor has no vendorCode.
    const tag = input.cranes[0].craneCode.split("-")[0] || "VEN";
    const vendorCode = input.vendor.vendorCode || tag;
    const payload: SalesforceCraneEvent = {
      eventId: Date.now(),
      occurredAt: new Date().toISOString(),
      vendor: {
        vendorCode,
        vendorName: input.vendor.name ?? "",
      },
      cranes: input.cranes.map((crane) => craneEventFields(crane, vendorCode)),
    };
    const event = await prisma.outboundEvent.create({
      data: {
        eventId: String(payload.eventId),
        type: input.type,
        craneId: null,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });
    await recordAudit({
      entity: "salesforce_event",
      entityId: String(payload.eventId),
      action: "queued",
      actor: input.actor,
      newValue: {
        type: input.type,
        craneCount: input.cranes.length,
        craneCodes: input.cranes.map((c) => c.craneCode),
        vendorCode: payload.vendor.vendorCode,
      },
    });
    await sendAndRecordEvent(event);
  } catch (error) {
    console.error("[salesforce] failed to dispatch crane batch", error);
  }
}

// --- sender (called by the background job) -----------------------------------

export interface SendResult {
  sent: boolean;
  error?: string;
}

/**
 * POSTs one queued event's payload to Salesforce. Returns the outcome; the
 * caller updates the row's status, attempts and retry schedule.
 */
export async function sendEventPayload(payload: SalesforceCraneEvent): Promise<SendResult> {
  if (!salesforceConfigured()) {
    return { sent: false, error: "Salesforce integration is not configured" };
  }
  try {
    const { accessToken } = await getAccessToken();
    const response = await fetch(env.salesforce.eventsUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      // A 401 means the cached token was rejected; drop it so the next
      // attempt fetches a fresh one rather than repeating the failure.
      if (response.status === 401) clearTokenCache();
      const detail = await response.text().catch(() => "");
      return { sent: false, error: `Salesforce returned ${response.status}: ${detail.slice(0, 300)}` };
    }
    return { sent: true };
  } catch (error) {
    return { sent: false, error: error instanceof Error ? error.message : "Unknown error" };
  }
}

// --- queue processing (called on event and by the background job) -----------

/** Exponential backoff between attempts, in minutes: 1, 5, 15, 60, 240. */
const RETRY_DELAYS_MIN = [1, 5, 15, 60, 240];
const MAX_ATTEMPTS = 5;

interface OutboundEventRow {
  id: string;
  eventId: string;
  type: string;
  craneId: string | null;
  attempts: number;
  payload: Prisma.JsonValue;
}

/**
 * Sends one queued event and records the outcome: marks it SENT on success,
 * or reschedules/marks FAILED on failure. Every final outcome is written to
 * the audit trail. Safe to call from both the immediate dispatch path and the
 * background retry job.
 */
async function sendAndRecordEvent(event: OutboundEventRow): Promise<"sent" | "failed" | "retrying"> {
  const payload = event.payload as unknown as SalesforceCraneEvent;
  const result = await sendEventPayload(payload);
  const attempts = event.attempts + 1;
  const craneCode = payload.cranes[0]?.craneCode as string | undefined;
  const metadata = { type: event.type, craneCode: craneCode ?? null, attempts };

  if (result.sent) {
    await prisma.outboundEvent.update({
      where: { id: event.id },
      data: { status: "SENT", attempts, sentAt: new Date(), lastError: null, nextRetryAt: null },
    });
    await recordAudit({
      entity: "salesforce_event",
      entityId: event.eventId,
      action: "sent",
      craneId: event.craneId ?? undefined,
      actor: null,
      newValue: metadata,
    });
    return "sent";
  }

  const exhausted = attempts >= MAX_ATTEMPTS;
  const delayMin = RETRY_DELAYS_MIN[Math.min(attempts - 1, RETRY_DELAYS_MIN.length - 1)];
  await prisma.outboundEvent.update({
    where: { id: event.id },
    data: exhausted
      ? { status: "FAILED", attempts, lastError: result.error ?? null, nextRetryAt: null }
      : { attempts, lastError: result.error ?? null, nextRetryAt: new Date(Date.now() + delayMin * 60_000) },
  });
  if (exhausted) {
    await recordAudit({
      entity: "salesforce_event",
      entityId: event.eventId,
      action: "failed",
      craneId: event.craneId ?? undefined,
      actor: null,
      newValue: { ...metadata, error: result.error ?? null },
    });
    return "failed";
  }
  return "retrying";
}

/**
 * Sends every queued event that is due. Returns counts for logging.
 * Events that exhaust their attempts are marked FAILED and left for manual
 * inspection; transient failures are rescheduled with backoff. Every final
 * outcome (sent or failed) is written to the audit trail with summary
 * metadata — the full payload stays in the OutboundEvent row. The background
 * job has no user, so these entries carry a null actor (system).
 */
export async function processOutboundQueue(): Promise<{ sent: number; failed: number; retrying: number }> {
  if (!salesforceConfigured()) return { sent: 0, failed: 0, retrying: 0 };

  const due = await prisma.outboundEvent.findMany({
    where: {
      status: "PENDING",
      OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: new Date() } }],
    },
    orderBy: { createdAt: "asc" },
    take: 50,
  });

  let sent = 0;
  let failed = 0;
  let retrying = 0;

  for (const event of due) {
    const outcome = await sendAndRecordEvent(event);
    if (outcome === "sent") sent += 1;
    else if (outcome === "failed") failed += 1;
    else retrying += 1;
  }

  return { sent, failed, retrying };
}
