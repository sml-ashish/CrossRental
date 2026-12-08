-- Vendor suspension is removed end to end.
ALTER TABLE "vendors" DROP CONSTRAINT "vendors_suspendedById_fkey";

ALTER TABLE "vendors"
  DROP COLUMN "suspendReason",
  DROP COLUMN "suspendedAt",
  DROP COLUMN "suspendedById";
