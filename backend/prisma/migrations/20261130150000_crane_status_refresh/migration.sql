-- ENGAGED is now called RESERVED and keeps its availability-date rule.
ALTER TYPE "CraneStatus" RENAME VALUE 'ENGAGED' TO 'RESERVED';

-- Deployed is a flag on a reserved crane, not a status of its own.
ALTER TABLE "cranes" ADD COLUMN "isDeployed" BOOLEAN NOT NULL DEFAULT false;

UPDATE "cranes"
SET "isDeployed" = true
WHERE "currentStatus" = 'DEPLOYED';

-- Retired statuses fold into RESERVED. The booking itself still lives on the
-- reservation, so nothing about an old award is lost by this rewrite.
UPDATE "cranes"
SET "currentStatus" = 'RESERVED'
WHERE "currentStatus" IN ('DEPLOYED', 'BOOKED', 'HIRED');

-- PostgreSQL cannot drop enum values directly: rebuild the type with the five
-- statuses the fleet now uses.
CREATE TYPE "CraneStatus_new" AS ENUM ('AVAILABLE', 'RESERVED', 'UNDER_MAINTENANCE', 'MOB', 'DEMOB');

ALTER TABLE "cranes"
  ALTER COLUMN "currentStatus" TYPE "CraneStatus_new"
  USING "currentStatus"::text::"CraneStatus_new";

DROP TYPE "CraneStatus";
ALTER TYPE "CraneStatus_new" RENAME TO "CraneStatus";
