-- Backfill availableFrom for AVAILABLE cranes (auto-set to today),
-- then make the column non-nullable.
-- Every status now carries a date: Available = today, all others require
-- the vendor to enter when the crane becomes available.

-- Step 1: Backfill NULL availableFrom for AVAILABLE cranes with today's date (UTC).
UPDATE "cranes"
SET "availableFrom" = CURRENT_DATE
WHERE "availableFrom" IS NULL AND "currentStatus" = 'AVAILABLE';

-- Step 2: For any remaining NULL (non-AVAILABLE statuses), set to today as a
-- safe default. Vendors will update these with the correct date.
UPDATE "cranes"
SET "availableFrom" = CURRENT_DATE
WHERE "availableFrom" IS NULL;

-- Step 3: Make the column non-nullable.
ALTER TABLE "cranes" ALTER COLUMN "availableFrom" SET NOT NULL;
