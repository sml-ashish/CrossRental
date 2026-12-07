-- Bring the vendor registration in line with SML's supplier registration (VR) form.

-- Address: house number + street + country replace address lines 1 and 2.
-- Line 1 becomes the street; line 2 is appended when the result still fits
-- SAP's 35-character street.
ALTER TABLE "vendors" ADD COLUMN "houseNumber" TEXT;
ALTER TABLE "vendors" ADD COLUMN "street" TEXT;
ALTER TABLE "vendors" ADD COLUMN "country" TEXT DEFAULT 'India';
UPDATE "vendors" SET "street" = CASE
  WHEN "addressLine2" IS NOT NULL AND btrim("addressLine2") <> ''
       AND length(btrim("addressLine1") || ', ' || btrim("addressLine2")) <= 35
    THEN btrim("addressLine1") || ', ' || btrim("addressLine2")
  ELSE "addressLine1"
END;
UPDATE "vendors" SET "country" = 'India' WHERE "country" IS NULL;
ALTER TABLE "vendors" DROP COLUMN "addressLine1";
ALTER TABLE "vendors" DROP COLUMN "addressLine2";

-- Nature of company: "Public Ltd" is "Company" on the VR form.
ALTER TYPE "NatureOfCompany" RENAME VALUE 'PUBLIC_LTD' TO 'COMPANY';

-- TDS: the rate may be fractional (e.g. 0.75 %), and the exemption amount is new.
ALTER TABLE "vendors" ALTER COLUMN "tdsRatePercent" TYPE DECIMAL(5,2);
ALTER TABLE "vendors" ADD COLUMN "tdsExemptionAmount" DECIMAL(14,2);

-- Office-use checks on the VR form.
ALTER TABLE "vendors" ADD COLUMN "gstr1CheckedOnPortal" BOOLEAN;
ALTER TABLE "vendors" ADD COLUMN "lowerTdsCheckedOnPortal" BOOLEAN;

-- Fields that are not on the VR form.
ALTER TABLE "vendors" DROP COLUMN "fax";
ALTER TABLE "vendors" DROP COLUMN "weeklyOffDays";
ALTER TABLE "vendors" DROP COLUMN "companySize";
ALTER TABLE "vendors" DROP COLUMN "govtRegistrationType";
ALTER TABLE "vendors" DROP COLUMN "govtRegistrationNo";
ALTER TABLE "vendors" DROP COLUMN "msmeCategory";
ALTER TABLE "vendors" DROP COLUMN "tdsSection";
ALTER TABLE "vendors" DROP COLUMN "communicationNotes";
ALTER TABLE "vendors" DROP COLUMN "facilityStatus";
ALTER TABLE "vendors" DROP COLUMN "improvementRequirement";
DROP TYPE "MsmeCategory";
DROP TYPE "FacilityStatus";
