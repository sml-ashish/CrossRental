/**
 * The tagged-crane shape inside `RfqVendorRecipient.candidateSnapshot`.
 *
 * Dispatch, thread seeding and the vendor inbox all read the same JSON. Keeping
 * the parser here means "which cranes was this vendor asked to quote?" has one
 * definition on the server.
 */
export function taggedCraneIdsOf(snapshot: unknown): string[] {
  const cranes = (snapshot as { cranes?: Array<{ craneId?: unknown }> } | null)?.cranes;
  if (!Array.isArray(cranes)) return [];
  return cranes.flatMap((crane) => {
    if (!crane || typeof crane !== "object") return [];
    const craneId = (crane as { craneId?: unknown }).craneId;
    return typeof craneId === "string" ? [craneId] : [];
  });
}

/**
 * Adds cranes from a later send without dropping the cranes tagged earlier.
 * Order is stable — earlier tags first — and duplicates collapse.
 */
export function mergeTaggedCraneIds(
  snapshot: unknown,
  craneIds: readonly string[],
): string[] {
  return [...new Set([...taggedCraneIdsOf(snapshot), ...craneIds])];
}
