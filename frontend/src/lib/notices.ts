/**
 * Server notices can outlive a deployment in TanStack Query's cache. This
 * removes the retired approximate-distance note wherever an older response is
 * still held, without hiding any other notice in the same string.
 */
const REMOVED_DISTANCE_NOTICE =
  "Distances marked ≈ are estimates from the job-site city/state, not measured from a confirmed site pin.";

export function visibleCandidateNotice(
  notice: string | null | undefined,
): string | null {
  if (!notice) return null;
  const cleaned = notice
    .split(REMOVED_DISTANCE_NOTICE)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || null;
}
