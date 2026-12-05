-- Lump sum is no longer offered as a rate basis: a quote is per day or per
-- month. No row used it; any that did would be refused here rather than
-- silently re-priced.
ALTER TYPE "RateBasis" RENAME TO "RateBasis_old";
CREATE TYPE "RateBasis" AS ENUM ('PER_DAY', 'PER_MONTH');
ALTER TABLE "quotations"
  ALTER COLUMN "rateBasis" TYPE "RateBasis" USING ("rateBasis"::text::"RateBasis");
ALTER TABLE "inbound_replies"
  ALTER COLUMN "parsedRateBasis" TYPE "RateBasis" USING ("parsedRateBasis"::text::"RateBasis");
DROP TYPE "RateBasis_old";
