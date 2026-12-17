import { Prisma } from "../generated/prisma/client";
import { prisma } from "./database";

/**
 * Crane codes: `<TAG>-<NNNNNN>`, e.g. SGC-000001.
 *
 * The tag comes from the vendor's company name (first letter of each word,
 * company suffixes skipped) and is fixed on the vendor row the first time one
 * of their cranes gets a code, so renaming the vendor never changes a code.
 * The number comes from the `crane_code_seq` database sequence, so it is
 * unique across all vendors, safe under concurrent uploads, and never reused.
 *
 * The migration `add_crane_code` backfills with the same rules in SQL; keep
 * the two in step.
 */

const SKIPPED_WORDS = new Set(["PVT", "PRIVATE", "LTD", "LIMITED", "LLP", "CO", "AND", "OF"]);
const FALLBACK_TAG = "VEN";

export function craneCodeTagFromName(name: string | null | undefined): string {
  const words = (name ?? "")
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((word) => word !== "" && !SKIPPED_WORDS.has(word));
  if (words.length === 0) return FALLBACK_TAG;
  if (words.length === 1) return words[0].length >= 2 ? words[0].slice(0, 3) : FALLBACK_TAG;
  return words
    .slice(0, 4)
    .map((word) => word[0])
    .join("");
}

export function formatCraneCode(tag: string, n: number | bigint): string {
  return `${tag}-${String(n).padStart(6, "0")}`;
}

type Db = Prisma.TransactionClient | typeof prisma;

/** Fixes the vendor's tag if it isn't yet, and returns it. */
async function vendorTag(db: Db, vendorId: string): Promise<string> {
  const vendor = await db.vendor.findUniqueOrThrow({
    where: { id: vendorId },
    select: { name: true, craneCodeTag: true },
  });
  if (vendor.craneCodeTag) return vendor.craneCodeTag;
  const tag = craneCodeTagFromName(vendor.name);
  // Two first cranes saved at once both compute the same tag; only one write
  // is needed, and re-reading keeps whichever landed.
  await db.vendor.updateMany({ where: { id: vendorId, craneCodeTag: null }, data: { craneCodeTag: tag } });
  const fixed = await db.vendor.findUniqueOrThrow({ where: { id: vendorId }, select: { craneCodeTag: true } });
  return fixed.craneCodeTag ?? tag;
}

/** The next crane code for this vendor. Call it right before the insert. */
export async function nextCraneCode(vendorId: string, db: Db = prisma): Promise<string> {
  const tag = await vendorTag(db, vendorId);
  const [row] = await db.$queryRaw<{ n: bigint }[]>`SELECT nextval('crane_code_seq') AS n`;
  return formatCraneCode(tag, row.n);
}
