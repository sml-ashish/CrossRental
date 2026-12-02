-- Capacity is a plain required tonnage. The AT_LEAST/EXACT switch was never
-- exposed in the RFQ form, so every stored value was the default. Remove the
-- column and its enum; candidate matching keeps its single best-fit rule.
ALTER TABLE "rfqs" DROP COLUMN "capacityRule";

DROP TYPE "CapacityRule";
