import { z } from "zod";
import { MessageChannel, QuoteSource, RateBasis } from "../generated/prisma/enums";
import { parseDateInput } from "../lib/dates";
import { optionalText } from "./quotationFields";

/**
 * Quote-thread offer bodies.
 *
 * An offer carries the same structured terms as a quotation — never a free-text
 * price — so it can be priced by `calculateTotal` and stored as an ordinary
 * quotation version. The client never sends a total.
 *
 * `expectedVersion` is the thread's optimistic-concurrency token. Warnings are
 * data, not errors: the preview returns them and a submit carrying any of them
 * must set `acknowledgeWarnings`.
 */

const offerFields = {
  rentalRate: z.coerce
    .number({ message: "Enter the rental rate" })
    .positive("The rental rate must be greater than 0"),
  rateBasis: z.enum([RateBasis.PER_DAY, RateBasis.PER_MONTH]),
  mobilisationCharges: z.coerce
    .number({ message: "Enter the mobilisation charges" })
    .min(0, "Mobilisation charges cannot be negative")
    .default(0),
  demobilisationCharges: z.coerce
    .number({ message: "Enter the demobilisation charges" })
    .min(0, "Demobilisation charges cannot be negative")
    .default(0),
  taxBasis: z.enum(["EXCLUSIVE_OF_GST", "INCLUSIVE_OF_GST"]).default("EXCLUSIVE_OF_GST"),
  availableFrom: z
    .union([z.string(), z.date(), z.null()])
    .optional()
    .transform((v): Date | null => (v == null || v === "" ? null : (parseDateInput(v) ?? null))),
  availabilityConfirmed: z
    .union([z.boolean(), z.literal("true"), z.literal("false")])
    .transform((v) => v === true || v === "true"),
  deviationText: optionalText(2000),
  message: optionalText(2000),
  onBehalfOfVendor: z
    .union([z.boolean(), z.literal("true"), z.literal("false")])
    .transform((v) => v === true || v === "true")
    .default(false),
};

const concurrency = {
  expectedVersion: z.coerce.number().int().min(0),
  acknowledgeWarnings: z
    .union([z.boolean(), z.literal("true"), z.literal("false")])
    .transform((v) => v === true || v === "true")
    .default(false),
};

/**
 * Provenance of an offer SML logs on the vendor's behalf: how it was received,
 * when, and the vendor's quote document (uploaded beforehand to this thread's
 * quote-document endpoint; the service checks the reference belongs to it).
 * Optional on the shared schema — required only for the log_vendor_offer action.
 */
const loggedOfferProvenance = {
  channel: z.enum([MessageChannel.EMAIL, MessageChannel.WHATSAPP, MessageChannel.PHONE]).optional(),
  receivedAt: z
    .union([z.string(), z.date()])
    .optional()
    .transform((v): Date | null => (v == null || v === "" ? null : (parseDateInput(v) ?? null))),
  attachment: z
    .object({
      fileRef: z.string().trim().min(1),
      fileName: z.string().trim().min(1).max(255),
      mimeType: z.string().trim().max(100),
      sizeBytes: z.coerce.number().int().nonnegative(),
    })
    .optional(),
};

/** Preview takes the offer without needing a version token. */
export const previewOfferSchema = z.object(offerFields);

/**
 * Starting a quote on a crane SML did not tag. The crane is the only input:
 * the offer itself arrives afterwards through the ordinary thread endpoint.
 */
export const startThreadSchema = z.object({
  craneId: z.string().trim().min(1, "Choose a crane"),
});

/** Every write path (send, update, counter, edit counter, log) appends an offer. */
export const offerSchema = z.object({
  ...offerFields,
  ...concurrency,
  ...loggedOfferProvenance,
  source: z
    .enum([QuoteSource.PORTAL, QuoteSource.EMAIL, QuoteSource.WHATSAPP, QuoteSource.MANUAL])
    .default(QuoteSource.PORTAL),
});

export const acceptOfferSchema = z.object({
  expectedVersion: z.coerce.number().int().min(0),
  /** The vendor's UI must take an explicit confirm click before accepting. */
  confirm: z
    .union([z.boolean(), z.literal("true"), z.literal("false")])
    .transform((v) => v === true || v === "true")
    .optional(),
  /** Optional note stored on the vendor's acceptance audit entry. */
  reason: optionalText(1000),
});

export const rejectOfferSchema = z.object({
  expectedVersion: z.coerce.number().int().min(0),
  reason: z.string().trim().min(1, "Give a reason for rejecting this offer").max(1000),
});

export const closeThreadSchema = z.object({
  expectedVersion: z.coerce.number().int().min(0),
  reason: optionalText(1000),
});

export type OfferInput = z.infer<typeof previewOfferSchema>;
export type StartThreadInput = z.infer<typeof startThreadSchema>;
export type SubmitOfferInput = z.infer<typeof offerSchema>;
export type AcceptOfferInput = z.infer<typeof acceptOfferSchema>;
export type RejectOfferInput = z.infer<typeof rejectOfferSchema>;
export type CloseThreadInput = z.infer<typeof closeThreadSchema>;
