/** An email amount in Indian grouping, "90,000" or "13,333.33" (decided 2026-12-15). */
export function emailAmount(value: number): string {
  return value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

/** "12 km", "Under 1 km", or "12 km (approximate)" for a straight-line or city-level estimate. */
export function emailDistance(km: number, approximate: boolean): string {
  const text = km < 1 ? "Under 1 km" : `${Math.round(km).toLocaleString("en-IN")} km`;
  return approximate ? `${text} (approximate)` : text;
}
