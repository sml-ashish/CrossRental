import crypto from "crypto";
import { prisma } from "../lib/database";
import { env } from "../config/env";
import { VENDOR_SELECTABLE_STATUSES, CRANE_STATUS_LABELS } from "../lib/craneStatus";

export function createFlowToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}
export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function issueFlowToken(input: { vendorId: string; phone: string; rfqId?: string | null; purpose: "add_crane" | "quote"; ttlMinutes?: number }) {
  const token = createFlowToken();
  const expiresAt = new Date(Date.now() + (input.ttlMinutes ?? 60) * 60 * 1000);
  await prisma.whatsAppFlowToken.create({
    data: { tokenHash: hashToken(token), vendorId: input.vendorId, rfqId: input.rfqId ?? null, phone: input.phone, purpose: input.purpose, expiresAt },
  });
  return { token, expiresAt };
}

export async function consumeFlowToken(token: string, expected: { vendorId?: string; phone?: string; purpose?: string }) {
  const row = await prisma.whatsAppFlowToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row) return null;
  if (row.usedAt || row.expiresAt < new Date()) return null;
  if (expected.vendorId && row.vendorId !== expected.vendorId) return null;
  if (expected.phone && row.phone !== expected.phone) return null;
  if (expected.purpose && row.purpose !== expected.purpose) return null;
  await prisma.whatsAppFlowToken.update({ where: { id: row.id }, data: { usedAt: new Date() } });
  return row;
}

export async function getAddCraneFlowData() {
  const [types, states] = await Promise.all([
    prisma.craneType.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } }),
    prisma.state.findMany({ select: { code: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const statuses = VENDOR_SELECTABLE_STATUSES.map((s) => ({ id: s, title: CRANE_STATUS_LABELS[s] ?? s }));
  return {
    crane_types: types.map((t) => ({ id: t.code, title: t.name })),
    states: states.map((s) => ({ id: s.code, title: s.name })),
    statuses,
  };
}

export function flowConfigured(kind: "add_crane" | "quote") {
  return kind === "add_crane" ? Boolean(env.whatsapp.addCraneFlowId) : Boolean(env.whatsapp.quoteFlowId);
}
