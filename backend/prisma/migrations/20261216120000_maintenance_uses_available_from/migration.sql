-- Under Maintenance now uses availableFrom instead of expectedReadyDate.
-- Copy the ready date across where availableFrom is empty, then drop the column.
UPDATE "cranes"
SET "availableFrom" = "expectedReadyDate"
WHERE "currentStatus" = 'UNDER_MAINTENANCE'
  AND "availableFrom" IS NULL
  AND "expectedReadyDate" IS NOT NULL;

ALTER TABLE "cranes" DROP COLUMN "expectedReadyDate";
