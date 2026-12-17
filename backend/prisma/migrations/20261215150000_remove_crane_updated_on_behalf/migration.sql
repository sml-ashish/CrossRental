-- Remove the crane's "updated on behalf" flag. It was recorded but never shown.
-- Who made each change, and whether SML acted for the vendor, stays in
-- audit_logs ("onBehalfOfVendor"), which is unchanged.

ALTER TABLE "cranes" DROP COLUMN "updatedOnBehalf";
