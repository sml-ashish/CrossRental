import type { Request } from "express";
import { z } from "zod";
import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import { randomToken } from "../utils/crypto";
import { recordAudit } from "./audit.service";
import { hashToken, inviteVendor, withdrawFailedInvite } from "./onboarding.service";
import { inviteVendorSchema } from "../validation/inviteFields";

/**
 * Other systems pushing vendor invitations to us.
 *
 * An admin creates a key in Settings and gives it to the other system. The key is
 * shown once and only its hash is stored, like a password. Each key belongs to the
 * admin who made it: an invitation pushed with it is recorded as sent by that admin,
 * through the same code the Invite vendor button uses, so the two cannot drift.
 */

const KEY_PREFIX = "crk_";

type Actor = {
  id: string;
  email: string;
  role: AuthedRequest["user"]["role"];
  vendorId: string | null;
  crAccess?: boolean;
  vpAccess?: boolean;
  isDeveloper?: boolean;
};

export interface ApiKeySummary {
  id: string;
  name: string;
  keyPrefix: string;
  isActive: boolean;
  createdAt: Date;
  createdByEmail: string;
  lastUsedAt: Date | null;
  requestCount: number;
}

const summarySelect = {
  id: true,
  name: true,
  keyPrefix: true,
  isActive: true,
  createdAt: true,
  lastUsedAt: true,
  requestCount: true,
  createdBy: { select: { email: true } },
} as const;

function summarise(row: {
  id: string;
  name: string;
  keyPrefix: string;
  isActive: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
  requestCount: number;
  createdBy: { email: string };
}): ApiKeySummary {
  const { createdBy, ...rest } = row;
  return { ...rest, createdByEmail: createdBy.email };
}

export async function listApiKeys(): Promise<ApiKeySummary[]> {
  const rows = await prisma.apiKey.findMany({
    where: { revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: summarySelect,
  });
  return rows.map(summarise);
}

/** Creates a key. The secret is returned here and never again. */
export async function createApiKey(
  rawName: unknown,
  actor: Actor,
): Promise<{ key: ApiKeySummary; secret: string }> {
  const name = z
    .string()
    .trim()
    .min(2, "Give the key a name so you can tell it apart")
    .max(80, "The name must be 80 characters or fewer")
    .parse(rawName);

  const secret = `${KEY_PREFIX}${randomToken(30)}`;
  const row = await prisma.apiKey.create({
    data: {
      name,
      keyPrefix: secret.slice(0, 8),
      keyHash: hashToken(secret),
      createdById: actor.id,
    },
    select: summarySelect,
  });

  await recordAudit({
    entity: "api_key",
    entityId: row.id,
    action: "api_key_created",
    newValue: { name },
    actor,
  });
  return { key: summarise(row), secret };
}

export async function setApiKeyActive(id: string, isActive: boolean, actor: Actor): Promise<ApiKeySummary> {
  const existing = await prisma.apiKey.findFirst({ where: { id, revokedAt: null }, select: { id: true } });
  if (!existing) throw AppError.notFound("That key does not exist");
  const row = await prisma.apiKey.update({ where: { id }, data: { isActive }, select: summarySelect });
  await recordAudit({
    entity: "api_key",
    entityId: id,
    action: isActive ? "api_key_enabled" : "api_key_disabled",
    actor,
  });
  return summarise(row);
}

/** Permanent: the other system stops working until it is given a new key. */
export async function revokeApiKey(id: string, actor: Actor): Promise<void> {
  const existing = await prisma.apiKey.findFirst({ where: { id, revokedAt: null }, select: { id: true } });
  if (!existing) throw AppError.notFound("That key does not exist");
  await prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date(), isActive: false } });
  await recordAudit({ entity: "api_key", entityId: id, action: "api_key_revoked", actor });
}

export interface ApiCaller {
  keyId: string;
  keyName: string;
  /** The admin who owns the key; invitations are recorded as sent by them. */
  actor: Actor;
}

function presentedKey(req: Request): string | null {
  const header = req.headers["x-api-key"];
  if (typeof header === "string" && header.trim()) return header.trim();
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ") && auth.slice(7).startsWith(KEY_PREFIX)) return auth.slice(7).trim();
  return null;
}

/** Finds the key a request presented, or throws why it cannot be used. */
export async function authenticateApiKey(req: Request): Promise<ApiCaller> {
  const secret = presentedKey(req);
  if (!secret) {
    throw new AppError("Send your API key in the X-API-Key header", 401, "NO_API_KEY");
  }
  const row = await prisma.apiKey.findUnique({
    where: { keyHash: hashToken(secret) },
    select: {
      id: true,
      name: true,
      isActive: true,
      revokedAt: true,
      createdBy: { select: { id: true, email: true, role: true, vendorId: true, crAccess: true, vpAccess: true, isActive: true } },
    },
  });
  if (!row || row.revokedAt) throw new AppError("That API key is not valid", 401, "INVALID_API_KEY");
  if (!row.isActive || !row.createdBy.isActive) {
    throw new AppError("That API key is disabled", 403, "API_KEY_DISABLED");
  }

  // Best effort: a failed counter must not fail the request.
  prisma.apiKey
    .update({ where: { id: row.id }, data: { lastUsedAt: new Date(), requestCount: { increment: 1 } } })
    .catch((err: unknown) => console.error("[api-key] could not record use", err));

  const { id, email, role, vendorId, crAccess, vpAccess } = row.createdBy;
  return {
    keyId: row.id,
    keyName: row.name,
    // The email is what the audit trail shows, so it says where the call came from.
    actor: { id, email: `api:${row.name}`, role, vendorId, crAccess, vpAccess },
  };
}

const pushedInvitationSchema = z.object({
  vendorName: z.unknown(),
  emailAddress: z.unknown(),
  contactNumber: z.unknown(),
});

/** The names the caller used, for the messages it gets back. */
const FIELD_OF: Record<string, string> = { name: "vendorName", email: "emailAddress", contactNumber: "contactNumber" };

export interface PushedInvitationResult {
  status: "created";
  invitationId: string;
  vendorName: string;
  emailAddress: string;
  contactNumber: string;
  emailSent: true;
  expiresAt: string;
}

/**
 * Creates an invitation from a pushed vendor.
 *
 * Unlike the Invite vendor button there is nobody to read a link off the screen
 * when the email fails, so an invitation whose email did not go out is withdrawn
 * and reported as a failure, and the other system can try again. A second push
 * for an address that already has a live invitation is refused for the same
 * reason: a retry must not email the vendor twice.
 */
export async function createInvitationFromApi(raw: unknown, caller: ApiCaller): Promise<PushedInvitationResult> {
  const body = pushedInvitationSchema.parse(raw ?? {});
  const parsed = inviteVendorSchema.safeParse({
    name: body.vendorName,
    email: body.emailAddress,
    contactNumber: body.contactNumber,
  });
  if (!parsed.success) {
    throw AppError.badRequest(
      "The request is not valid",
      parsed.error.issues.map((issue) => ({
        field: FIELD_OF[String(issue.path[0])] ?? String(issue.path[0]),
        message: issue.message,
      })),
    );
  }
  const input = parsed.data;

  const pending = await prisma.vendorInvitation.findFirst({
    where: { email: input.email, revokedAt: null, submittedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  if (pending) {
    throw AppError.conflict("An invitation for this email address is already pending", { invitationId: pending.id });
  }

  const result = await inviteVendor(input, {
    ...caller.actor,
    crAccess: caller.actor.crAccess ?? false,
    vpAccess: caller.actor.vpAccess ?? false,
  });

  if (!result.emailSent) {
    await withdrawFailedInvite(result);
    throw new AppError(
      "The invitation email could not be sent, so no invitation was created. Try again later.",
      502,
      "EMAIL_NOT_SENT",
    );
  }

  await recordAudit({
    entity: "vendor_invitation",
    entityId: result.invitationId,
    action: "invitation_created_via_api",
    newValue: { email: input.email, apiKey: caller.keyName },
    actor: caller.actor,
  });

  return {
    status: "created",
    invitationId: result.invitationId,
    vendorName: input.name,
    emailAddress: input.email,
    contactNumber: input.contactNumber,
    emailSent: true,
    expiresAt: result.expiresAt.toISOString(),
  };
}
