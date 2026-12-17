-- Remove crane remarks end to end. The field was collected but never shown.
--
-- PERMANENT: any text in cranes.remarks is deleted. Before deploying, check
-- what would be lost:
--   SELECT id, "serialRegistrationNo", remarks FROM cranes
--   WHERE remarks IS NOT NULL AND remarks <> '';

ALTER TABLE "cranes" DROP COLUMN "remarks";
