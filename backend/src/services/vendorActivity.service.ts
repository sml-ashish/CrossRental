import { prisma } from "../lib/database";
import { REQUIRED_DOCUMENT_LABELS } from "./onboarding.service";

/**
 * Everything that happened to a vendor's registration, newest first.
 *
 * It is assembled from what the system already records: the invitations, the audit
 * log, the documents uploaded, the decisions and the account activation. Nothing
 * extra is stored for it, so it can only say what was really recorded.
 */

export interface ActivityEvent {
  at: string;
  kind: "invitation" | "vendor" | "document" | "decision" | "account";
  title: string;
  detail: string | null;
  /** Who did it: a person's name or email, "Vendor" for the vendor, or null when it is not known. */
  by: string | null;
}

function who(user: { fullName: string | null; email: string } | null | undefined): string | null {
  return user ? (user.fullName ?? user.email) : null;
}

function field(value: unknown, key: string): string | null {
  if (typeof value !== "object" || value === null) return null;
  const found = (value as Record<string, unknown>)[key];
  return typeof found === "string" && found.trim() ? found : null;
}

export async function loadVendorActivity(vendorId: string): Promise<ActivityEvent[]> {
  const [invitations, vendorAudit, documents, decisions, users] = await Promise.all([
    prisma.vendorInvitation.findMany({
      where: { vendorId },
      select: { id: true, email: true, createdAt: true, revokedAt: true, createdBy: { select: { fullName: true, email: true } } },
    }),
    prisma.auditLog.findMany({
      where: { entity: "vendor", entityId: vendorId },
      select: { action: true, createdAt: true, newValue: true, actorName: true },
    }),
    prisma.vendorDocument.findMany({
      where: { vendorId },
      select: { docType: true, fileName: true, uploadedAt: true },
    }),
    prisma.vendorDecision.findMany({
      where: { vendorId },
      select: { outcome: true, remarks: true, createdAt: true, decidedBy: { select: { fullName: true, email: true } } },
    }),
    prisma.user.findMany({
      where: { vendorId, role: "vendor_user" },
      select: { email: true, activatedAt: true },
    }),
  ]);

  const invitationIds = invitations.map((row) => row.id);
  const invitationAudit = invitationIds.length
    ? await prisma.auditLog.findMany({
        where: { entity: "vendor_invitation", entityId: { in: invitationIds } },
        select: { entityId: true, action: true, createdAt: true, newValue: true },
      })
    : [];
  const viaApi = new Map(
    invitationAudit.filter((row) => row.action === "invitation_created_via_api").map((row) => [row.entityId, row]),
  );

  const events: ActivityEvent[] = [];

  for (const invitation of invitations) {
    const api = viaApi.get(invitation.id);
    events.push({
      at: invitation.createdAt.toISOString(),
      kind: "invitation",
      title: api ? "Invitation created through the API" : "Invitation created",
      detail: api ? `For ${invitation.email ?? "no email"} · key ${field(api.newValue, "apiKey") ?? "unknown"}` : `For ${invitation.email ?? "no email"}`,
      by: api ? null : who(invitation.createdBy),
    });
    if (invitation.revokedAt) {
      events.push({
        at: invitation.revokedAt.toISOString(),
        kind: "invitation",
        title: "Invitation withdrawn",
        detail: invitation.email ? `For ${invitation.email}` : null,
        by: null,
      });
    }
  }

  for (const row of invitationAudit) {
    if (row.action === "invite_sent") {
      events.push({ at: row.createdAt.toISOString(), kind: "invitation", title: "Invitation emailed", detail: field(row.newValue, "email") && `To ${field(row.newValue, "email")}`, by: null });
    } else if (row.action === "invite_email_failed") {
      events.push({ at: row.createdAt.toISOString(), kind: "invitation", title: "Invitation email could not be sent", detail: field(row.newValue, "email") && `To ${field(row.newValue, "email")}`, by: null });
    }
  }

  for (const row of vendorAudit) {
    const at = row.createdAt.toISOString();
    switch (row.action) {
      case "onboarding_started":
        events.push({ at, kind: "vendor", title: "Opened the link and started the registration", detail: null, by: "Vendor" });
        break;
      case "onboarding_submitted":
        events.push({ at, kind: "vendor", title: "Registration submitted for review", detail: null, by: "Vendor" });
        break;
      case "onboarding_withdrawn":
        events.push({ at, kind: "vendor", title: "Registration withdrawn by the vendor to make changes", detail: null, by: "Vendor" });
        break;
      case "onboarding_reopened":
        events.push({ at, kind: "vendor", title: "Reopened for a new invitation", detail: null, by: row.actorName });
        break;
      case "registration_link_resent":
        events.push({ at, kind: "vendor", title: "Registration link sent again", detail: null, by: row.actorName });
        break;
      case "activation_resent":
        events.push({ at, kind: "account", title: "Activation email sent again", detail: null, by: row.actorName });
        break;
      default:
        break;
    }
  }

  for (const document of documents) {
    events.push({
      at: document.uploadedAt.toISOString(),
      kind: "document",
      title: `Uploaded ${REQUIRED_DOCUMENT_LABELS[document.docType] ?? document.docType}`,
      detail: document.fileName,
      by: "Vendor",
    });
  }

  const DECISION_TITLE: Record<string, string> = {
    APPROVED: "Approved",
    CORRECTION_REQUESTED: "Sent back for correction",
    REJECTED: "Rejected",
  };
  for (const decision of decisions) {
    events.push({
      at: decision.createdAt.toISOString(),
      kind: "decision",
      title: DECISION_TITLE[decision.outcome] ?? decision.outcome,
      detail: decision.remarks,
      by: who(decision.decidedBy),
    });
  }

  for (const user of users) {
    if (user.activatedAt) {
      events.push({ at: user.activatedAt.toISOString(), kind: "account", title: "Activated their portal account", detail: user.email, by: "Vendor" });
    }
  }

  return events.sort((a, b) => b.at.localeCompare(a.at));
}
