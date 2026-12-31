import { UserRole } from "../generated/prisma/client";
import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { portalUrl } from "../utils/jwt";
import { ROLE_LABELS } from "../utils/rbac";
import { recordAudit } from "./audit.service";
import { sendTemplate } from "./email.service";
import type { Actor } from "./rfq.service";

export interface PortalUserRow {
  id: string;
  email: string;
  fullName: string | null;
  role: UserRole;
  crAccess: boolean;
  vpAccess: boolean;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
}

/**
 * Developer portal manages portal administrators only.
 * SML sales/other roles are managed by the respective portal administrator.
 */
export async function listPortalAdmins(): Promise<PortalUserRow[]> {
  return prisma.user.findMany({
    where: { role: "admin_user" },
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      crAccess: true,
      vpAccess: true,
      isActive: true,
      lastLoginAt: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: "asc" }],
  });
}

export async function createPortalAdmin(
  input: { email: string; fullName?: string | null; crAccess: boolean; vpAccess: boolean },
  actor: Actor,
): Promise<PortalUserRow> {
  const email = input.email.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw AppError.conflict("A user with that email already exists");

  const created = await prisma.user.create({
    data: {
      email,
      fullName: input.fullName?.trim() || null,
      role: "admin_user",
      isActive: true,
      crAccess: input.crAccess,
      vpAccess: input.vpAccess,
      passwordHash: null,
    },
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      crAccess: true,
      vpAccess: true,
      isActive: true,
      lastLoginAt: true,
      createdAt: true,
    },
  });

  await recordAudit({
    entity: "User",
    entityId: created.id,
    action: "USER_CREATED",
    newValue: {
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
      loginUrl: portalUrl("/auth/otp"),
    },
    entity: "User",
    entityId: created.id,
  });

  return created;
}

export async function updatePortalAdmin(
  id: string,
  input: {
    isActive?: boolean;
    fullName?: string | null;
    crAccess?: boolean;
    vpAccess?: boolean;
  },
  actor: Actor,
): Promise<PortalUserRow> {
  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, email: true, fullName: true, role: true, crAccess: true, vpAccess: true, isActive: true },
  });
  if (!user || user.role !== "admin_user") {
    throw AppError.notFound("Administrator not found");
  }
  if (input.isActive === false && user.id === actor.id) {
    throw AppError.badRequest("You cannot deactivate your own account");
  }

  const nextActive = typeof input.isActive === "boolean" ? input.isActive : user.isActive;
  const nextCr = typeof input.crAccess === "boolean" ? input.crAccess : user.crAccess;
  const nextVp = typeof input.vpAccess === "boolean" ? input.vpAccess : user.vpAccess;

  if (user.isActive && !nextActive) {
    const otherAdmins = await prisma.user.count({ where: { role: "admin_user", isActive: true, id: { not: user.id } } });
    if (otherAdmins === 0) throw AppError.badRequest("This is the only active administrator. Make another administrator active first.");
  }
  if (user.role === "admin_user" && user.isActive && user.crAccess && !nextCr) {
    const otherCrAdmins = await prisma.user.count({
      where: { role: "admin_user", isActive: true, crAccess: true, id: { not: user.id } },
    });
    if (otherCrAdmins === 0) {
      throw AppError.badRequest("This is the only active CrossRental administrator. Give another administrator CrossRental access first.");
    }
  }
  if (user.role === "admin_user" && user.isActive && user.vpAccess && !nextVp) {
    const otherVpAdmins = await prisma.user.count({
      where: { role: "admin_user", isActive: true, vpAccess: true, id: { not: user.id } },
    });
    if (otherVpAdmins === 0) {
      throw AppError.badRequest("This is the only active Vendor Portal administrator. Give another administrator Vendor Portal access first.");
    }
  }

  const updated = await prisma.user.update({
    where: { id },
    data: {
      ...(typeof input.isActive === "boolean" ? { isActive: input.isActive } : {}),
      ...(input.fullName !== undefined ? { fullName: input.fullName?.trim() || null } : {}),
      ...(typeof input.crAccess === "boolean" ? { crAccess: input.crAccess } : {}),
      ...(typeof input.vpAccess === "boolean" ? { vpAccess: input.vpAccess } : {}),
    },
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      crAccess: true,
      vpAccess: true,
      isActive: true,
      lastLoginAt: true,
      createdAt: true,
    },
  });

  await recordAudit({
    entity: "User",
    entityId: updated.id,
    action: "USER_UPDATED",
    oldValue: { role: user.role, isActive: user.isActive, fullName: user.fullName, crAccess: user.crAccess, vpAccess: user.vpAccess },
    newValue: { role: updated.role, isActive: updated.isActive, fullName: updated.fullName, crAccess: updated.crAccess, vpAccess: updated.vpAccess },
    actor: { id: actor.id, email: actor.email, role: actor.role, vendorId: actor.vendorId },
  });

  return updated;
}
