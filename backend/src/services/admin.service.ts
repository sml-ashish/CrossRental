import { OnboardingStatus, UserRole } from "../generated/prisma/client";
import { statusReminderWhere } from "../lib/craneStatus";
import type { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { getSettings } from "../utils/settings";
import { portalUrl } from "../utils/jwt";
import { ROLE_LABELS } from "../utils/rbac";
import { recordAudit } from "./audit.service";
import { sendTemplate } from "./email.service";
import type { Actor } from "./rfq.service";
import { adminAlerts, type AlertItem } from "./alert.service";
import { env } from "../config/env";

/**
 * P0 B: the internal-only administration surface.
 *
 * Two small jobs live here rather than in the vendor-facing services:
 *
 * - the dashboard counters an admin opens the day with (B1), and
 * - managing the SML staff who operate the portal (B2).
 *
 * `recordAudit` is called for every write, because "who disabled that sales
 * user" is the question this screen exists to answer.
 */

export type InternalRole = Extract<UserRole, "admin_user" | "sales_user">;

const INTERNAL_ROLES: readonly InternalRole[] = ["admin_user", "sales_user"];

// --- B1: dashboard --------------------------------------------------------

export interface AdminDashboard {
  counts: {
    awaitingApproval: number;
    cranesStale: number;
    cranesUnverified: number;
    cranesLapsed: number;
    // P5 additions.
    unmatchedQuotationResponses: number;
    failedEmails: number;
  };
  thresholds: {
    staleFlagDays: number;
    alertBookingLeadDays: number;
  };
  alerts: AlertItem[];
}

/**
 * The dashboard counters from brief B1. Each is a single `count` rather than a
 * list, so the dashboard stays cheap however large the fleet grows; the screen
 * links each counter to the list that already filters the same way.
 */
export async function adminDashboard(): Promise<AdminDashboard> {
  const settings = await getSettings();
  const staleBefore = new Date(Date.now() - settings.staleFlagDays * 86_400_000);
  const now = new Date();

  const failedSince = new Date(Date.now() - 7 * 86_400_000);

  const [
    awaitingApproval,
    cranesStale,
    cranesUnverified,
    cranesLapsed,
    failedEmails,
    unmatchedQuotationResponses,
    alerts,
  ] = await Promise.all([
    prisma.vendor.count({ where: { onboardingStatus: OnboardingStatus.SUBMITTED } }),
    prisma.crane.count({
      where: { isActive: true, statusUpdatedAt: { lt: staleBefore } },
    }),
    prisma.crane.count({
      where: { isActive: true, OR: [{ latitude: null }, { longitude: null }] },
    }),
    prisma.crane.count({
      // Overdue: a dated status past its date, or moving for 30+ days.
      where: { isActive: true, ...statusReminderWhere(now) },
    }),
    prisma.emailLog.count({
      where: { status: "FAILED", createdAt: { gte: failedSince } },
    }),
    prisma.inboundReply.count({ where: { status: "PENDING" } }),
    adminAlerts(),
  ]);

  return {
    counts: {
      awaitingApproval,
      cranesStale,
      cranesUnverified,
      cranesLapsed,
      unmatchedQuotationResponses,
      failedEmails,
    },
    thresholds: {
      staleFlagDays: settings.staleFlagDays,
      alertBookingLeadDays: settings.alertBookingLeadDays,
    },
    alerts,
  };
}

// --- B1: the rows behind one counter --------------------------------------

export type AdminDashboardItemKind = "stale" | "unverified" | "lapsed";

export interface AdminDashboardItem {
  craneId: string;
  /** The vendor's own identifier for the crane, usually the registration no. */
  label: string;
  craneCode: string;
  make: string;
  model: string;
  capacityT: number;
  vendorId: string;
  vendorName: string | null;
  currentStatus: string;
  statusUpdatedAt: string;
  availableFrom: string | null;
  daysSinceUpdate: number;
  daysOverdue: number | null;
}

/** A drawer shows the worst first and pages on the client; 200 is plenty. */
const DASHBOARD_ITEM_LIMIT = 200;

/**
 * The exact rows behind one dashboard counter (P0 B1).
 *
 * The where clauses are deliberately identical to `adminDashboard()`: the
 * drawer's list and the row's number are two views of the same query, so they
 * cannot drift apart. Unlike `/api/cranes`, this includes cranes whose vendor is
 * not approved yet — the counter does, and the note under the row says so.
 *
 * Sorted by severity: oldest update first for stale/unverified, longest overdue
 * first for lapsed.
 */
export async function adminDashboardItems(
  kind: AdminDashboardItemKind,
): Promise<{ items: AdminDashboardItem[]; total: number }> {
  const settings = await getSettings();
  const now = new Date();
  const staleBefore = new Date(now.getTime() - settings.staleFlagDays * 86_400_000);

  const where: Prisma.CraneWhereInput =
    kind === "stale"
      ? { isActive: true, statusUpdatedAt: { lt: staleBefore } }
      : kind === "unverified"
        ? { isActive: true, OR: [{ latitude: null }, { longitude: null }] }
        : { isActive: true, ...statusReminderWhere(now) };

  const orderBy: Prisma.CraneOrderByWithRelationInput = { statusUpdatedAt: "asc" };

  const [rows, total] = await Promise.all([
    prisma.crane.findMany({
      where,
      select: {
        id: true,
        serialRegistrationNo: true,
        craneCode: true,
        make: true,
        model: true,
        capacityT: true,
        currentStatus: true,
        statusUpdatedAt: true,
        availableFrom: true,
        vendor: { select: { id: true, name: true } },
      },
      orderBy,
      take: DASHBOARD_ITEM_LIMIT,
    }),
    prisma.crane.count({ where }),
  ]);

  const items = rows.map((row) => ({
    craneId: row.id,
    label: row.serialRegistrationNo,
    craneCode: row.craneCode,
    make: row.make,
    model: row.model,
    capacityT: Number(row.capacityT),
    vendorId: row.vendor.id,
    vendorName: row.vendor.name,
    currentStatus: row.currentStatus,
    statusUpdatedAt: row.statusUpdatedAt.toISOString(),
    availableFrom: row.availableFrom?.toISOString() ?? null,
    daysSinceUpdate: Math.max(
      0,
      Math.floor((now.getTime() - row.statusUpdatedAt.getTime()) / 86_400_000),
    ),
    daysOverdue: row.availableFrom
      ? Math.max(
          0,
          Math.floor((now.getTime() - row.availableFrom.getTime()) / 86_400_000),
        )
      : null,
  }));

  return { items, total };
}

// --- B2: internal users ---------------------------------------------------

export interface AdminUserRow {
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

/** Every SML staff account, admin and sales, newest first. */
export async function listInternalUsers(): Promise<AdminUserRow[]> {
  return prisma.user.findMany({
    where: { role: { in: [...INTERNAL_ROLES] }, email: { notIn: env.developerEmails } },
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
    orderBy: { createdAt: "asc" },
  });
}

export async function createInternalUser(
  input: { email: string; fullName?: string | null; role: InternalRole; crAccess?: boolean; vpAccess?: boolean },
  actor: Actor,
): Promise<AdminUserRow> {
  const email = input.email.trim().toLowerCase();
  if (env.developerEmails.includes(email)) {
    throw AppError.badRequest("This account is managed from the developer portal");
  }

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw AppError.conflict("A user with that email already exists");

  const created = await prisma.user.create({
    data: {
      email,
      fullName: input.fullName?.trim() || null,
      role: input.role,
      isActive: true,
      // CR admin UI creates CR users by default.
      crAccess: input.crAccess ?? true,
      vpAccess: input.vpAccess ?? false,
      // Internal accounts are OTP-only and never hold a password hash.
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
    newValue: { email: created.email, role: created.role, fullName: created.fullName, crAccess: created.crAccess, vpAccess: created.vpAccess },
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

export async function updateInternalUser(
  id: string,
  input: { role?: InternalRole; isActive?: boolean; fullName?: string | null; crAccess?: boolean; vpAccess?: boolean },
  actor: Actor,
): Promise<AdminUserRow> {
  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, email: true, fullName: true, role: true, crAccess: true, vpAccess: true, isActive: true },
  });
  if (!user || !INTERNAL_ROLES.includes(user.role as InternalRole)) {
    throw AppError.notFound("Internal user not found");
  }
  if (env.developerEmails.includes(user.email.toLowerCase())) {
    throw AppError.forbidden("This account is managed from the developer portal");
  }

  if (input.isActive === false && user.id === actor.id) {
    // Otherwise the last admin can lock the door behind themselves.
    throw AppError.badRequest("You cannot deactivate your own account");
  }

  // The last active administrator can be neither demoted nor deactivated:
  // nobody would be left to manage users, settings or vendor approvals.
  // Portal-access removal is also guarded so the last CR admin is not stranded.
  const losesAdmin =
    user.role === "admin_user" &&
    user.isActive &&
    ((input.role !== undefined && input.role !== "admin_user") || input.isActive === false);
  if (losesAdmin) {
    const otherAdmins = await prisma.user.count({
      where: { role: "admin_user", isActive: true, id: { not: user.id } },
    });
    if (otherAdmins === 0) {
      throw AppError.badRequest(
        "This is the only active administrator. Make another user an administrator first.",
      );
    }
  }

  const losingCrAccess = user.role === "admin_user" && user.isActive && user.crAccess && input.crAccess === false;
  if (losingCrAccess) {
    const otherCrAdmins = await prisma.user.count({
      where: { role: "admin_user", isActive: true, crAccess: true, id: { not: user.id } },
    });
    if (otherCrAdmins === 0) {
      throw AppError.badRequest(
        "This is the only active CrossRental administrator. Give another administrator CrossRental access first.",
      );
    }
  }

  const updated = await prisma.user.update({
    where: { id },
    data: {
      ...(input.role ? { role: input.role } : {}),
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
