-- AlterTable
ALTER TABLE "vendor_decisions" ADD COLUMN     "correctionFields" TEXT[] DEFAULT ARRAY[]::TEXT[];
