import { z } from "zod";

/**
 * One crane against one requirement.
 *
 * A requirement is either a sent/draft RFQ or a live enquiry line. The service
 * reads the dates itself so the client cannot quietly switch a month to 30 days
 * or forget the inclusive end date when it asks whether a crane is free.
 */
export const availabilityQuerySchema = z
  .object({
    rfqId: z.string().uuid("That is not a valid RFQ reference").optional(),
    lineId: z.string().uuid("That is not a valid enquiry line reference").optional(),
  })
  .refine((value) => Boolean(value.rfqId) !== Boolean(value.lineId), {
    message: "Choose exactly one RFQ or enquiry line",
  });

export type AvailabilityQuery = z.infer<typeof availabilityQuerySchema>;
