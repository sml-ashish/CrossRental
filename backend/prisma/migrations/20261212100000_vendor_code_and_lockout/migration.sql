-- Vendor codes (VN-000001 onwards). A sequence never hands out the same value
-- twice, even when the transaction that took it rolls back, so a code is never reused.
CREATE SEQUENCE "vendor_code_seq" START 1;

ALTER TABLE "vendors" ADD COLUMN "vendorCode" TEXT;
CREATE UNIQUE INDEX "vendors_vendorCode_key" ON "vendors"("vendorCode");

-- Account lockout after repeated wrong passwords.
ALTER TABLE "users" ADD COLUMN "failedLoginCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "users" ADD COLUMN "lockedAt" TIMESTAMP(3);
