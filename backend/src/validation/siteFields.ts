import { z } from "zod";
import { INDIA_BOUNDS } from "../lib/geo";

/**
 * A pin the sales user confirmed for a job site (brief 6.9), shared by the
 * RFQ and enquiry schemas. Kept here rather than in either feature's fields
 * file so the two never import each other in a circle.
 *
 * Half a pin is not a location, so the pairing rule is shared rather than
 * restated. "Provided" means not undefined *and* not null: comparing against
 * null alone misses the common half-pin, where the partner field was simply
 * left out, and the invalid point reaches the database CHECK as a constraint
 * violation instead of a message naming the field.
 */
export const sitePinFields = {
  siteLatitude: z.coerce
    .number()
    .min(INDIA_BOUNDS.minLat, "Site latitude is outside India")
    .max(INDIA_BOUNDS.maxLat, "Site latitude is outside India")
    .optional()
    .nullable(),
  siteLongitude: z.coerce
    .number()
    .min(INDIA_BOUNDS.minLng, "Site longitude is outside India")
    .max(INDIA_BOUNDS.maxLng, "Site longitude is outside India")
    .optional()
    .nullable(),
};

export function requirePairedPin(
  value: { siteLatitude?: number | null; siteLongitude?: number | null },
  ctx: z.RefinementCtx,
): void {
  const hasLat =
    value.siteLatitude !== undefined && value.siteLatitude !== null;
  const hasLng =
    value.siteLongitude !== undefined && value.siteLongitude !== null;
  if (hasLat === hasLng) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: [hasLat ? "siteLongitude" : "siteLatitude"],
    message: "Give both latitude and longitude, or neither",
  });
}
