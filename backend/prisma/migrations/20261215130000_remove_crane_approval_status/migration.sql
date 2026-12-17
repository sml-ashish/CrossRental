-- Remove crane (fleet) approval end to end. Every active crane is live.
--
-- PERMANENT. Before deploying, check that no crane is waiting for review,
-- because any PENDING crane becomes visible to sales the moment this runs:
--   SELECT count(*) FROM cranes WHERE "approvalStatus" = 'PENDING';
--   SELECT value FROM app_settings WHERE key = 'FLEET_APPROVAL_REQUIRED';

ALTER TABLE "cranes" DROP COLUMN "approvalStatus";
DROP TYPE "CraneApprovalStatus";

-- The runtime setting that switched approval on no longer exists.
DELETE FROM "app_settings" WHERE "key" = 'FLEET_APPROVAL_REQUIRED';
