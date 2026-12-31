import { UserRole } from "../generated/prisma/client";
import { env } from "../config/env";
import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { portalUrl } from "../utils/jwt";
import { ROLE_LABELS, VP_ROLES } from "../utils/rbac";
import { recordAudit } from "./audit.service";
import { sendTemplate } from "./email.service";
import type { Actor } from "./rfq.service";

export type VpRole = Extract<
  UserRole,
  "admin_user" | "spoc" | "procurement_team" | "gst_team" | "ap_team"
>;

const VP_ROLE_VALUES: readonly UserRole[] = [
  "admin_user",
  "spoc",
  "procurement_team",
  "gst_team",
  "ap_team",
];

const SELECT = {
  id: true,
  email: true,
  fullName: true,
  role: true,
  crAccess: true,
  vpAccess: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

export type VpUserRow = {
  id: string;
  email: string;
  fullName: string | null;
  role: UserRole;
  crAccess: boolean;
  vpAccess: boolean;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
};

/**
 * Vendor Portal (SConnect) user administration.
 * Managed only by users with the admin role (`admin_user`) and `vpAccess`.
 * Users created here get Vendor Portal access only (`vpAccess: true`,
 * `crAccess: false`) and sign in by OTP.
 */
export async function listVpUsers(): Promise<VpUserRow[]> {
  return prisma.user.findMany({
    where: {
      role: { in: [...VP_ROLE_VALUES] },
      vpAccess: true,
      email: { notIn: env.developerEmails },
    },
    select: SELECT,
    orderBy: { createdAt: "asc" },
  });
}

export async function createVpUser(
  input: { email: string; fullName?: string | null; role: VpRole },
  actor: Actor,
): Promise<VpUserRow> {
  const email = input.email.trim().toLowerCase();
  if (!VP_ROLES.includes(input.role)) {
    throw AppError.badRequest("Choose a valid Vendor Portal role");
  }
  if (env.developerEmails.includes(email)) {
    throw AppError.badRequest("Developer accounts are managed from the developer portal");
  }

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw AppError.conflict("A user with that email already exists");

  const created = await prisma.user.create({
    data: {
      email,
      fullName: input.fullName?.trim() || null,
      role: input.role,
      isActive: true,
      vpAccess: true,
      crAccess: false,
      passwordHash: null,
    },
    select: SELECT,
  });

  await recordAudit({
    entity: "User",
    entityId: created.id,
    action: "USER_CREATED",
    newValue: {
      portal: "vp",
      email: created.email,
      role: created.role,
      fullName: created.fullName,
      crAccess: created.crAccess,
      vpAccess: created.vpAccess,
    },
    actor: { id: actor.id, email: actor.email, role: actor.role, vendorId: actor.vendorId },
  });

  await sendTemplate({
    to: created.email,
    template: "internal_user_created",
    vars: {
      fullName: created.fullName ? ` ${created.fullName}` : "",
      roleLabel: ROLE_LABELS[created.role] ?? created.role,
      loginUrl: portalUrl("/sconnect/"),
    },
    entity: "User",
    entityId: created.id,
  });

  return created;
}

export async function updateVpUser(
  id: string,
  input: { role?: VpRole; isActive?: boolean; fullName?: string | null },
  actor: Actor,
): Promise<VpUserRow> {
  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, email: true, fullName: true, role: true, vpAccess: true, isActive: true },
  });
  if (!user || !user.vpAccess || !VP_ROLE_VALUES.includes(user.role)) {
    throw AppError.notFound("Vendor Portal user not found");
  }
  if (env.developerEmails.includes(user.email.toLowerCase())) {
    throw AppError.forbidden("Developer accounts are managed from the developer portal");
  }

  if (input.isActive === false && user.id === actor.id) {
    throw AppError.badRequest("You cannot deactivate your own account");
  }

  const nextRole = input.role ?? user.role;
  const nextActive = typeof input.isActive === "boolean" ? input.isActive : user.isActive;
  const losesVpAdmin = user.role === "admin_user" && user.isActive && (nextRole !== "admin_user" || !nextActive);
  if (losesVpAdmin) {
    const otherVpAdmins = await prisma.user.count({
      where: { role: "admin_user", vpAccess: true, isActive: true, id: { not: user.id } },
    });
    if (otherVpAdmins === 0) {
      throw AppError.badRequest(
        "This is the only active administrator. Make another user an administrator first.",
      );
    }
  }

  const updated = await prisma.user.update({
    where: { id },
    data: {
      ...(input.role ? { role: input.role } : {}),
      ...(typeof input.isActive === "boolean" ? { isActive: input.isActive } : {}),
      ...(input.fullName !== undefined ? { fullName: input.fullName?.trim() || null } : {}),
      vpAccess: true,
    },
    select: SELECT,
  });

  await recordAudit({
    entity: "User",
    entityId: updated.id,
    action: "USER_UPDATED",
    oldValue: { role: user.role, isActive: user.isActive, fullName: user.fullName, vpAccess: user.vpAccess },
    newValue: {
      portal: "vp",
      role: updated.role,
      isActive: updated.isActive,
      fullName: updated.fullName,
      vpAccess: updated.vpAccess,
    },
    actor: { id: actor.id, email: actor.email, role: actor.role, vendorId: actor.vendorId },
  });

  return updated;
}
