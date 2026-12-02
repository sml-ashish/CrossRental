import type { CandidateCrane, CandidateGroup, RfqDetail, RfqListRow } from "@/lib/rfqs";
import type { ThreadStatus } from "@/lib/threads";

/**
 * The draft picker's decision logic, kept separate from its markup.
 *
 * Everything here is pure: it turns the server's candidate list into the one
 * short, ranked list of cranes the sales user reads. The server still owns
 * eligibility — this file never decides who *may* receive an RFQ, only which of
 * the eligible cranes to put in front of the user first.
 */

/** How many cranes the recommendation shows. */
export const TOP_CRANES = 10;

/** Picker copy. Contact notes inform; an already-sent crane is blocked. */
export const PICKER_COPY = {
  alreadySent: "Already sent",
  blockedAlreadySent: "Blocked — already sent",
  sentForThisLine: "Sent for this line before",
  select: "Select",
  deselect: "Deselect",
  fromVendor: "from",
  noMatchingCranes:
    "No available crane matches the best-fit rule for this requirement.",
  sortHints: {
    best: "",
    nearest:
      "Same best-fit cranes, ordered by distance from the job site — nearest first.",
    farthest:
      "Same best-fit cranes, ordered by distance from the job site — farthest first.",
  },
} as const;

/** Best fit keeps the server order; nearest/farthest reorder the same set by distance. */
export type PickerSort = "best" | "nearest" | "farthest";

export const PICKER_SORT_OPTIONS: ReadonlyArray<{ value: PickerSort; label: string }> = [
  { value: "best", label: "Best fit" },
  { value: "nearest", label: "Nearest first ↑" },
  { value: "farthest", label: "Farthest first ↓" },
];

/** A row-sized distance: "≈ 291 km" keeps the approximation visible. */
export function shortDistance(km: number | null, approximate: boolean): string {
  if (km === null) return "—";
  const rounded = km >= 100 ? Math.round(km) : Math.round(km * 10) / 10;
  return `${approximate ? "≈ " : ""}${rounded.toLocaleString("en-IN")} km`;
}

// --- ranking ---------------------------------------------------------------

export interface CraneRow {
  crane: CandidateCrane;
  group: CandidateGroup;
}

/** One flat row per crane, with the vendor it belongs to. */
export function craneRows(groups: CandidateGroup[]): CraneRow[] {
  const rows: CraneRow[] = [];
  for (const group of groups) {
    for (const crane of group.cranes) rows.push({ crane, group });
  }
  return rows;
}

/** A crane already tagged on this RFQ cannot be selected again. */
export function isCraneAlreadySent(
  sentCranes: ReadonlySet<string>,
  craneId: string,
): boolean {
  return sentCranes.has(craneId);
}

/** The cranes "Select all" may tick; earlier sends are excluded. */
export function selectableCraneIds(
  rows: CraneRow[],
  sentCranes: ReadonlySet<string>,
): string[] {
  return rows
    .filter(({ crane }) => !isCraneAlreadySent(sentCranes, crane.craneId))
    .map(({ crane }) => crane.craneId);
}

/**
 * The recommendation is the server's best-fit set. Best fit keeps the server
 * order; Nearest/Farthest only reorder that same set by distance. Eligibility
 * and capacity fit are never recomputed here.
 */
export function topCraneRows(
  groups: CandidateGroup[],
  limit: number = TOP_CRANES,
  sort: PickerSort = "best",
): CraneRow[] {
  const rows = craneRows(groups);
  if (sort === "best") return rows.slice(0, limit);

  // A crane with no distance sits last whichever way the list runs. Ties keep
  // the server's order instead of inventing a local fit rank.
  const byDistance = (a: CraneRow, b: CraneRow) => {
    const x = a.crane.distanceKm;
    const y = b.crane.distanceKm;
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return sort === "nearest" ? x - y : y - x;
  };

  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => byDistance(a.row, b.row) || a.index - b.index)
    .map(({ row }) => row)
    .slice(0, limit);
}

/** The distinct vendors behind a list of rows, in first-seen order. */
export function vendorIdsOf(rows: CraneRow[]): string[] {
  return [...new Set(rows.map((row) => row.group.vendorId))];
}

// --- duplicate awareness ---------------------------------------------------

export interface ContactedVendor {
  /** The other RFQ that already went out, so the history line can link to it. */
  rfqId: string;
  rfqNumber: string;
  sentAt: string | null;
  threadStatus: ThreadStatus | null;
}

export interface ContactedIndex {
  byName: Map<string, ContactedVendor>;
  /** Other drafts on the same enquiry line, so the user knows why the line looks busy. */
  otherDrafts: RfqListRow[];
}

function normalised(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Which candidate vendors have already been contacted about this enquiry line.
 *
 * The list payload carries recipients by name rather than by id, so the join is
 * on the vendor name. That is exact enough for the demo vendors and is only ever
 * used to *warn*; the send itself still targets ids. A real join needs the list
 * recipient's `vendorId` (see the backend asks).
 */
export function buildContactedIndex(
  rows: RfqListRow[],
  rfq: Pick<RfqDetail, "id" | "enquiryLineId" | "enquiryNo" | "lineNo">,
): ContactedIndex {
  const byName = new Map<string, ContactedVendor>();
  const otherDrafts: RfqListRow[] = [];

  const sameLine = (row: RfqListRow) =>
    row.id !== rfq.id &&
    ((rfq.enquiryLineId !== null && row.enquiryLineId === rfq.enquiryLineId) ||
      (rfq.enquiryNo === row.enquiryNo && rfq.lineNo === row.lineNo));

  for (const row of rows) {
    if (!sameLine(row)) continue;
    if (row.status === "DRAFT") {
      otherDrafts.push(row);
      continue;
    }
    if (row.status === "CANCELLED") continue;
    for (const recipient of row.recipients) {
      const key = normalised(recipient.vendorName);
      // Keep the most recent send if a vendor appears twice on the line.
      const existing = byName.get(key);
      if (existing) {
        const before = existing.sentAt ? new Date(existing.sentAt).getTime() : 0;
        const next = row.sentAt ? new Date(row.sentAt).getTime() : 0;
        if (next <= before) continue;
      }
      byName.set(key, {
        rfqId: row.id,
        rfqNumber: row.rfqNumber,
        sentAt: row.sentAt,
        threadStatus: recipient.threadStatus,
      });
    }
  }

  return { byName, otherDrafts };
}

export function contactFor(
  index: ContactedIndex,
  vendorName: string,
): ContactedVendor | undefined {
  return index.byName.get(normalised(vendorName));
}
