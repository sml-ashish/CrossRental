-- Portal access flags for CrossRental (CR) / Vendor Portal (VP) segregation.
ALTER TABLE "users"
  ADD COLUMN "crAccess" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "vpAccess" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: existing internal (admin/sales) users keep CrossRental access.
UPDATE "users"
SET "crAccess" = true
WHERE "role" IN ('admin_user', 'sales_user');

-- Backfill: existing vendor users keep access to this (CrossRental) portal.
-- Developer portal can adjust VP/CR flags as the apps are merged.
UPDATE "users"
SET "crAccess" = true
WHERE "role" = 'vendor_user';
