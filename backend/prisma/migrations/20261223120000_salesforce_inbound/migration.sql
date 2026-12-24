-- AlterTable
ALTER TABLE "enquiries" ADD COLUMN     "craneAgeCriteria" TEXT,
ADD COLUMN     "groundPreparationScope" TEXT,
ADD COLUMN     "salesforceOpportunityId" TEXT;

-- AlterTable
ALTER TABLE "enquiry_line_items" ADD COLUMN     "dieselScope" TEXT,
ADD COLUMN     "requiredEndDate" TIMESTAMP(3),
ADD COLUMN     "salesforceLineItemId" TEXT,
ADD COLUMN     "shift" TEXT,
ADD COLUMN     "workingHoursPerDay" DECIMAL(4,2);

-- CreateIndex
CREATE UNIQUE INDEX "enquiries_salesforceOpportunityId_key" ON "enquiries"("salesforceOpportunityId");
