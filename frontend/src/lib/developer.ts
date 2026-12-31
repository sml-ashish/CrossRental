import { api } from "@/lib/api";
import type { AdminUser } from "@/lib/admin";

export type PortalUser = AdminUser;

export async function loadPortalUsers(): Promise<PortalUser[]> {
  const res = await api<{ users: PortalUser[] }>("/developer/users");
  return res.users;
}

export async function createPortalUser(input: {
  email: string;
  fullName?: string;
  crAccess: boolean;
  vpAccess: boolean;
}): Promise<PortalUser> {
  const res = await api<{ user: PortalUser }>("/developer/users", { method: "POST", body: input });
  return res.user;
}

export async function updatePortalUser(
  id: string,
  input: { isActive?: boolean; fullName?: string | null; crAccess?: boolean; vpAccess?: boolean },
): Promise<PortalUser> {
  const res = await api<{ user: PortalUser }>(`/developer/users/${id}`, { method: "PATCH", body: input });
  return res.user;
}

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

export async function loadDevApiKeys(): Promise<ApiKeyRow[]> {
  const res = await api<{ keys: ApiKeyRow[] }>("/developer/api-keys");
  return res.keys;
}
export async function createDevApiKey(name: string): Promise<{ key: ApiKeyRow; secret: string }> {
  return api("/developer/api-keys", { method: "POST", body: { name } });
}
export async function setDevApiKeyActive(id: string, isActive: boolean): Promise<ApiKeyRow> {
  const res = await api<{ key: ApiKeyRow }>(`/developer/api-keys/${id}`, { method: "PATCH", body: { isActive } });
  return res.key;
}
export async function deleteDevApiKey(id: string): Promise<void> {
  await api(`/developer/api-keys/${id}`, { method: "DELETE" });
}

export interface IntegrationAuditEntry {
  id: string;
  entity: string;
  entityId: string;
  action: string;
  newValue: Record<string, unknown> | null;
  actorName: string | null;
  actorRole: string | null;
  createdAt: string;
}

export async function loadDevIntegrationAudit(params?: { entity?: string }): Promise<IntegrationAuditEntry[]> {
  const search = new URLSearchParams();
  if (params?.entity) search.set("entity", params.entity);
  const qs = search.toString();
  const res = await api<{ entries: IntegrationAuditEntry[] }>(`/developer/integration-audit${qs ? `?${qs}` : ""}`);
  return res.entries;
}
