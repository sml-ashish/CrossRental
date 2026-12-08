import { prisma } from "../lib/database";

/**
 * Admin-editable master lists.
 *
 * Each list starts empty and an admin fills it in from the settings screen.
 * Values are stored as a JSON array in `app_settings`, keyed
 * `MASTER_LIST_<NAME>`, so the screens that use these lists read what was
 * entered without a code change.
 */

export const MASTER_LIST_KEYS = [
  // P1: the business vertical chosen on an enquiry (open item 6).
  "BUSINESS_VERTICAL",
  // P3: the reason codes a CR user picks when marking a quotation in the
  // comparison screen, and the code recorded on an award.
  "QUOTATION_MARK_REASON_CODES",
  "AWARD_REASON_CODES",
] as const;

export type MasterListKey = (typeof MASTER_LIST_KEYS)[number];

export function isMasterListKey(value: string): value is MasterListKey {
  return (MASTER_LIST_KEYS as readonly string[]).includes(value);
}

function settingKey(name: MasterListKey): string {
  return `MASTER_LIST_${name}`;
}

function parse(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export async function getMasterList(name: MasterListKey): Promise<string[]> {
  const row = await prisma.appSetting.findUnique({ where: { key: settingKey(name) } });
  return parse(row?.value);
}

export async function getMasterLists(): Promise<Record<MasterListKey, string[]>> {
  const rows = await prisma.appSetting.findMany({
    where: { key: { in: MASTER_LIST_KEYS.map(settingKey) } },
  });
  const map = new Map(rows.map((row) => [row.key, row.value]));
  const out = {} as Record<MasterListKey, string[]>;
  for (const name of MASTER_LIST_KEYS) {
    out[name] = parse(map.get(settingKey(name)));
  }
  return out;
}

export async function setMasterList(
  name: MasterListKey,
  values: string[],
  updatedBy?: string,
): Promise<string[]> {
  // Trim, drop blanks and de-duplicate case-insensitively while keeping the
  // first spelling, so a list cannot hold "Yes" and "yes" at once.
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(value);
  }

  await prisma.appSetting.upsert({
    where: { key: settingKey(name) },
    create: { key: settingKey(name), value: JSON.stringify(clean), updatedBy },
    update: { value: JSON.stringify(clean), updatedBy },
  });
  return clean;
}
