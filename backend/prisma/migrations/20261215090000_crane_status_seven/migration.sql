-- The seven crane statuses (decided 2026-12-14): MOB and DEMOB are renamed to
-- their full names, and two new statuses are added. Renaming keeps every
-- existing row's meaning; nothing else is rewritten.
ALTER TYPE "CraneStatus" RENAME VALUE 'MOB' TO 'MOBILIZATION_IN_PROGRESS';
ALTER TYPE "CraneStatus" RENAME VALUE 'DEMOB' TO 'DEMOBILIZATION_IN_PROGRESS';
ALTER TYPE "CraneStatus" ADD VALUE IF NOT EXISTS 'NOT_AVAILABLE';
ALTER TYPE "CraneStatus" ADD VALUE IF NOT EXISTS 'ON_RENT';
