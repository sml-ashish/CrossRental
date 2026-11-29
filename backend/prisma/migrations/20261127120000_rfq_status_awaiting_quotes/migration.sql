-- An RFQ that has been sent is stored directly as AWAITING_QUOTES. There is no
-- hidden SENT lifecycle value left to translate in the client.
ALTER TYPE "RfqStatus" RENAME VALUE 'SENT' TO 'AWAITING_QUOTES';

-- The roll-up's SENT value was a legacy duplicate of that same moment. It is
-- unused in the data, so rebuild the enum without it. Any stray value is folded
-- into AWAITING_QUOTES rather than discarded.
ALTER TYPE "RfqRollupStatus" RENAME TO "RfqRollupStatus_old";

CREATE TYPE "RfqRollupStatus" AS ENUM ('AWAITING_QUOTES', 'QUOTES_RECEIVED');

ALTER TABLE "rfqs"
  ALTER COLUMN "rollupStatus" TYPE "RfqRollupStatus"
  USING (
    CASE
      WHEN "rollupStatus"::text = 'SENT' THEN 'AWAITING_QUOTES'
      ELSE "rollupStatus"::text
    END::"RfqRollupStatus"
  );

DROP TYPE "RfqRollupStatus_old";
