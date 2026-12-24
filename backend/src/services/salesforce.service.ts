import { randomUUID } from "crypto";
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
  eventId: string;
  occurredAt: string;
  vendor: { vendorCode: string; vendorName: string };
  cranes: Array<Record<string, unknown>>;
}

/** The crane fields included in the event payload, mapped from the DB row. */
export function craneEventFields(crane: {
  id: string;
  craneCode: string;
  typeOfCraneCode: string;
  capacityT: Prisma.Decimal | number;
  make: string | null;
  model: string | null;
  yom: number | null;
  currentLocation: string;
  stateCode: string;
  mainBoomM: Prisma.Decimal | number | null;
  fixedJibM: Prisma.Decimal | number | null;
  luffingJibM: Prisma.Decimal | number | null;
  availableFrom: Date | null;
  currentStatus: string;
}): Record<string, unknown> {
  return {
    id: crane.id,
    craneCode: crane.craneCode,
    typeOfCraneCode: crane.typeOfCraneCode,
    capacityT: Number(crane.capacityT),
    make: crane.make,
    model: crane.model,
    yom: crane.yom,
    currentLocation: crane.currentLocation,
    state: crane.stateCode,
    mainBoomM: crane.mainBoomM === null ? null : Number(crane.mainBoomM),
    fixedJibM: crane.fixedJibM === null ? null : Number(crane.fixedJibM),
    luffingJibM: crane.luffingJibM === null ? null : Number(crane.luffingJibM),
    availableFrom: crane.availableFrom ? crane.availableFrom.toISOString().slice(0, 10) : null,
    status: crane.currentStatus,
    // Stable key for Salesforce external-ID upserts, so a retried event
    // updates the same record instead of creating a duplicate.
    uniqueKey: `${crane.craneCode}`,
  };
}

// --- dispatch (called from crane create/update) ------------------------------

/**
 * Queues a crane event for Salesforce and writes an audit entry. Safe to call
 * on every create/update: it no-ops when the integration is not configured,
 * and a failure to queue or audit never breaks the crane write itself.
 */
export async function dispatchCraneEvent(input: {
  type: "crane_created" | "crane_updated";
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
    mainBoomM: Prisma.Decimal | number | null;
    fixedJibM: Prisma.Decimal | number | null;
    luffingJibM: Prisma.Decimal | number | null;
    availableFrom: Date | null;
    currentStatus: string;
  };
  vendor: { vendorCode: string | null; name: string | null };
  actor: AuthedRequest["user"];
}): Promise<void> {
  if (!salesforceConfigured()) return;
  try {
    const payload: SalesforceCraneEvent = {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      vendor: {
        vendorCode: input.vendor.vendorCode ?? "",
        vendorName: input.vendor.name ?? "",
      },
      cranes: [craneEventFields(input.crane)],
    };
    await prisma.outboundEvent.create({
      data: {
        eventId: payload.eventId,
        type: input.type,
        craneId: input.crane.id,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });
    await recordAudit({
      entity: "salesforce_event",
      entityId: payload.eventId,
      action: "queued",
      craneId: input.crane.id,
      actor: input.actor,
      newValue: {
        type: input.type,
        craneCode: input.crane.craneCode,
        vendorCode: payload.vendor.vendorCode,
      },
    });
  } catch (error) {
    // A queue failure must never fail the crane write it followed.
    console.error("[salesforce] failed to queue crane event", error);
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

// --- queue processing (called by the background job) -------------------------

/** Exponential backoff between attempts, in minutes: 1, 5, 15, 60, 240. */
const RETRY_DELAYS_MIN = [1, 5, 15, 60, 240];
const MAX_ATTEMPTS = 5;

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
    const payload = event.payload as unknown as SalesforceCraneEvent;
    const result = await sendEventPayload(payload);
    const attempts = event.attempts + 1;
    const craneCode = payload.cranes[0]?.craneCode as string | undefined;
    const metadata = {
      type: event.type,
      craneCode: craneCode ?? null,
      attempts,
    };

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
      sent += 1;
      continue;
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
      failed += 1;
    } else {
      retrying += 1;
    }
  }

  return { sent, failed, retrying };
}
