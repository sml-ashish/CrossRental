-- Vendors no longer decline RFQs. Fold old declines into the terminal Closed
-- response so they leave the to-do list, then drop the decline-only fields.
UPDATE "rfq_vendor_recipients"
  SET "responseStatus" = 'CLOSED'::"ResponseStatus", "respondedAt" = NULL
  WHERE "responseStatus" = 'DECLINED';

ALTER TYPE "ResponseStatus" RENAME TO "ResponseStatus_old";

CREATE TYPE "ResponseStatus" AS ENUM (
  'PENDING',
  'QUOTED',
  'EXPIRED',
  'CLOSED'
);

ALTER TABLE "rfq_vendor_recipients" ALTER COLUMN "responseStatus" DROP DEFAULT;

ALTER TABLE "rfq_vendor_recipients"
  ALTER COLUMN "responseStatus" TYPE "ResponseStatus"
  USING ("responseStatus"::text::"ResponseStatus");

ALTER TABLE "rfq_vendor_recipients" ALTER COLUMN "responseStatus" SET DEFAULT 'PENDING'::"ResponseStatus";

DROP TYPE "ResponseStatus_old";

ALTER TABLE "rfq_vendor_recipients"
  DROP COLUMN IF EXISTS "declineReason",
  DROP COLUMN IF EXISTS "declineNote";
