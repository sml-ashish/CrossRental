import { api } from "@/lib/api";

export type VpRole = "admin_user" | "spoc" | "procurement_team" | "gst_team" | "ap_team";

export const VP_ROLES: VpRole[] = ["spoc", "procurement_team", "gst_team", "ap_team", "admin_user"];

export const VP_ROLE_LABELS: Record<VpRole, string> = {
  spoc: "SPOC",
  procurement_team: "Procurement team",
  gst_team: "GST team",
  ap_team: "AP team",
  admin_user: "Administrator",
};

export const VP_ROLE_NOTES: Record<VpRole, string> = {
  spoc: "Vendor Portal SPOC access.",
  procurement_team: "Vendor Portal procurement team access.",
  gst_team: "Vendor Portal GST team access.",
  ap_team: "Vendor Portal AP team access.",
  admin_user: "Vendor Portal administrator — can open this admin panel and manage users.",
};

export interface VpUser {
  id: string;
  email: string;
  fullName: string | null;
  role: VpRole;
  crAccess: boolean;
  vpAccess: boolean;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export async function loadVpUsers(): Promise<VpUser[]> {
  const res = await api<{ users: VpUser[] }>("/vp/admin/users");
  return res.users;
}

export async function createVpUser(input: {
  email: string;
  fullName?: string;
  role: VpRole;
}): Promise<VpUser> {
  const res = await api<{ user: VpUser }>("/vp/admin/users", { method: "POST", body: input });
  return res.user;
}

export async function updateVpUser(
  id: string,
  input: { role?: VpRole; isActive?: boolean; fullName?: string | null },
): Promise<VpUser> {
  const res = await api<{ user: VpUser }>(`/vp/admin/users/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: input,
  });
  return res.user;
}
