-- Remove "Manpower status" and "Improvement period" from the vendor office-use review.
ALTER TABLE "vendors" DROP COLUMN "manpowerStatus";
ALTER TABLE "vendors" DROP COLUMN "improvementPeriod";
DROP TYPE "ManpowerStatus";
