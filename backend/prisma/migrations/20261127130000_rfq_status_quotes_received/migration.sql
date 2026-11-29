-- The first quotation now moves the RFQ itself to QUOTES_RECEIVED. It stays an
-- open RFQ: other vendors may still reply until the deadline, and SML can still
-- negotiate or finalise it.
ALTER TYPE "RfqStatus" RENAME TO "RfqStatus_old";

CREATE TYPE "RfqStatus" AS ENUM (
  'DRAFT',
  'AWAITING_QUOTES',
  'QUOTES_RECEIVED',
  'CLOSED',
  'CANCELLED'
);

ALTER TABLE "rfqs" ALTER COLUMN "status" DROP DEFAULT;

ALTER TABLE "rfqs"
  ALTER COLUMN "status" TYPE "RfqStatus"
  USING (
    CASE
      WHEN "status"::text = 'AWAITING_QUOTES'
        AND "rollupStatus"::text = 'QUOTES_RECEIVED'
      THEN 'QUOTES_RECEIVED'
      ELSE "status"::text
    END::"RfqStatus"
  );

ALTER TABLE "rfqs" ALTER COLUMN "status" SET DEFAULT 'DRAFT'::"RfqStatus";

DROP TYPE "RfqStatus_old";
