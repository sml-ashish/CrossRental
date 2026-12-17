-- Ownership type is removed everywhere (decided 2026-12-15). Every crane is a
-- vendor crane, no SML-owned fleet exists, and no mobilisation rate names an
-- ownership. Before deploying, check that no crane or rate row is 'SML':
--   SELECT count(*) FROM cranes WHERE "ownershipType" = 'SML';
--   SELECT count(*) FROM mobilisation_rates WHERE "ownershipType" = 'SML';
-- This drop is permanent.
ALTER TABLE "cranes" DROP COLUMN "ownershipType";
ALTER TABLE "mobilisation_rates" DROP COLUMN "ownershipType";
-- The recommendation snapshot's SML set was always empty.
ALTER TABLE "recommendation_snapshots" DROP COLUMN "smlSet";
DROP TYPE "OwnershipType";
