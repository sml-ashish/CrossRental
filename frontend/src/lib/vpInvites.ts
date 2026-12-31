import { api } from "@/lib/api";

export type InviteTargetPortal = "CR" | "VP";

export type VpVendorStage =
  | "invited"
  | "activated"
  | "draft"
  | "submitted"
  | "correction"
  | "approved"
  | "rejected";

export interface VpInvitedVendor {
  id: string;
  vendorCode: string | null;
  name: string | null;
  email: string | null;
  contactNumber: string | null;
  portal: InviteTargetPortal;
  onboardingStatus: string;
  stage: VpVendorStage;
  stageLabel: string;
  progressPercent: number;
  stepsDone: number;
  stepsTotal: number;
  missingDocuments: string[];
  activated: boolean;
  activatedAt: string | null;
  lastLoginAt: string | null;
  invitedAt: string | null;
  inviteExpiresAt: string | null;
  submittedAt: string | null;
  updatedAt: string;
  approvedAt: string | null;
  canFillForm: boolean;
  canResend: boolean;
}

export interface VpInviteListResult {
  vendors: VpInvitedVendor[];
  counts: {
    total: number;
    invited: number;
    inProgress: number;
    submitted: number;
    approved: number;
    rejected: number;
    cr: number;
    vp: number;
  };
}

export interface VpInviteResult {
  invitationId: string;
  vendorId: string;
  vendorCode: string;
  expiresAt: string;
  emailSent: boolean;
  createdVendor: boolean;
  portal: InviteTargetPortal;
}

export const PORTAL_LABELS: Record<InviteTargetPortal, string> = {
  CR: "CrossRental",
  VP: "Vendor Portal",
};

export async function loadMyVpInvitedVendors(): Promise<VpInviteListResult> {
  return api<VpInviteListResult>("/vp/invites");
}

export async function inviteVendorViaVp(input: {
  name: string;
  email: string;
  contactNumber: string;
  portal: InviteTargetPortal;
}): Promise<VpInviteResult> {
  return api<VpInviteResult>("/vp/invites", { method: "POST", body: input });
}

export async function resendVpInvite(vendorId: string): Promise<{ sent: boolean; vendorCode: string }> {
  return api<{ sent: boolean; vendorCode: string }>(
    `/vp/invites/${encodeURIComponent(vendorId)}/resend`,
    { method: "POST" },
  );
}
