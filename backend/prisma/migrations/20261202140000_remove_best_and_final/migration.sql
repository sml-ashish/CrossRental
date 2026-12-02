-- "Best and final" was an informational marker on an offer and never drove the
-- award or comparison rules. Remove it end to end.
ALTER TABLE "quotations" DROP COLUMN "isBestAndFinal";
