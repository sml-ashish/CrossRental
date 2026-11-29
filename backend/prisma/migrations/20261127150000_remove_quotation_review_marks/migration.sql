-- Under Review and Shortlisted were SML's working notes, not vendor-visible
-- outcomes. Fold any remaining rows back to Submitted before removing the values.
UPDATE "quotations"
  SET "status" = 'SUBMITTED'::"QuotationStatus"
  WHERE "status" IN ('UNDER_REVIEW', 'SHORTLISTED');

ALTER TYPE "QuotationStatus" RENAME TO "QuotationStatus_old";

CREATE TYPE "QuotationStatus" AS ENUM (
  'SUBMITTED',
  'WITHDRAWN',
  'REJECTED',
  'SELECTED',
  'NOT_AWARDED'
);

ALTER TABLE "quotations" ALTER COLUMN "status" DROP DEFAULT;

ALTER TABLE "quotations"
  ALTER COLUMN "status" TYPE "QuotationStatus"
  USING ("status"::text::"QuotationStatus");

ALTER TABLE "quotations" ALTER COLUMN "status" SET DEFAULT 'SUBMITTED'::"QuotationStatus";

DROP TYPE "QuotationStatus_old";
