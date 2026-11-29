-- Postgres cannot drop an enum value, so rebuild the type with only the two
-- outcomes the portal now uses. Winners become AWARDED; passed-over quotes
-- become REJECTED, including the old NOT_AWARDED rows.
ALTER TABLE "quotations" ALTER COLUMN status DROP DEFAULT;

ALTER TYPE "QuotationStatus" RENAME TO "QuotationStatus_old";
CREATE TYPE "QuotationStatus" AS ENUM ('SUBMITTED', 'WITHDRAWN', 'REJECTED', 'AWARDED');

ALTER TABLE "quotations"
  ALTER COLUMN status TYPE "QuotationStatus"
  USING (
    CASE status::text
      WHEN 'SELECTED' THEN 'AWARDED'
      WHEN 'NOT_AWARDED' THEN 'REJECTED'
      ELSE status::text
    END::"QuotationStatus"
  );

ALTER TABLE "quotations" ALTER COLUMN status SET DEFAULT 'SUBMITTED';
DROP TYPE "QuotationStatus_old";
