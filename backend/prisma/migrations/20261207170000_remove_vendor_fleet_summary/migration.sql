-- Fleet summary is not on the VR form and drives nothing: the fleet comes from
-- the cranes a vendor adds.
ALTER TABLE "vendors" DROP COLUMN IF EXISTS "fleetSummary";
