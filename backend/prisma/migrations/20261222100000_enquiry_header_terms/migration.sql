-- Move the enquiry terms and scopes from the line items up to the enquiry
-- header, so every line of an enquiry shares the same terms. Also adds the
-- new free-text specialRemarks field on the header.
-- AlterTable
ALTER TABLE "enquiries" ADD COLUMN     "workingDaysPerMonth" INTEGER,
ADD COLUMN     "otCharges" TEXT,
ADD COLUMN     "breakdownTerms" TEXT,
ADD COLUMN     "dieselScope" TEXT,
ADD COLUMN     "workingHoursPerDay" TEXT,
ADD COLUMN     "shift" TEXT,
ADD COLUMN     "workingHoursShift" TEXT,
ADD COLUMN     "supportCraneScope" TEXT,
ADD COLUMN     "steelMatsGroundPrepScope" TEXT,
ADD COLUMN     "ehsHrCompliance" TEXT,
ADD COLUMN     "insuranceTerms" TEXT,
ADD COLUMN     "craneAgeCriteriaYears" INTEGER,
ADD COLUMN     "additionalManpowerScope" TEXT,
ADD COLUMN     "rowScope" TEXT,
ADD COLUMN     "specialRemarks" TEXT;

UPDATE "enquiries" e SET "workingDaysPerMonth" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "workingDaysPerMonth" AS v FROM "enquiry_line_items" WHERE "workingDaysPerMonth" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "otCharges" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "otCharges" AS v FROM "enquiry_line_items" WHERE "otCharges" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "breakdownTerms" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "breakdownTerms" AS v FROM "enquiry_line_items" WHERE "breakdownTerms" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "dieselScope" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "dieselScope" AS v FROM "enquiry_line_items" WHERE "dieselScope" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "workingHoursPerDay" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "workingHoursPerDay" AS v FROM "enquiry_line_items" WHERE "workingHoursPerDay" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "shift" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "shift" AS v FROM "enquiry_line_items" WHERE "shift" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "workingHoursShift" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "workingHoursShift" AS v FROM "enquiry_line_items" WHERE "workingHoursShift" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "supportCraneScope" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "supportCraneScope" AS v FROM "enquiry_line_items" WHERE "supportCraneScope" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "steelMatsGroundPrepScope" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "steelMatsGroundPrepScope" AS v FROM "enquiry_line_items" WHERE "steelMatsGroundPrepScope" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "ehsHrCompliance" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "ehsHrCompliance" AS v FROM "enquiry_line_items" WHERE "ehsHrCompliance" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "insuranceTerms" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "insuranceTerms" AS v FROM "enquiry_line_items" WHERE "insuranceTerms" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "craneAgeCriteriaYears" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "craneAgeCriteriaYears" AS v FROM "enquiry_line_items" WHERE "craneAgeCriteriaYears" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "additionalManpowerScope" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "additionalManpowerScope" AS v FROM "enquiry_line_items" WHERE "additionalManpowerScope" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;
UPDATE "enquiries" e SET "rowScope" = s.v FROM (SELECT DISTINCT ON ("enquiryId") "enquiryId", "rowScope" AS v FROM "enquiry_line_items" WHERE "rowScope" IS NOT NULL ORDER BY "enquiryId", "lineNo") s WHERE s."enquiryId" = e.id;

-- AlterTable
ALTER TABLE "enquiry_line_items" DROP COLUMN "workingDaysPerMonth",
DROP COLUMN "otCharges",
DROP COLUMN "breakdownTerms",
DROP COLUMN "dieselScope",
DROP COLUMN "workingHoursPerDay",
DROP COLUMN "shift",
DROP COLUMN "workingHoursShift",
DROP COLUMN "supportCraneScope",
DROP COLUMN "steelMatsGroundPrepScope",
DROP COLUMN "ehsHrCompliance",
DROP COLUMN "insuranceTerms",
DROP COLUMN "craneAgeCriteriaYears",
DROP COLUMN "additionalManpowerScope",
DROP COLUMN "rowScope";
