-- Remember which optional enquiry-line fields an RFQ carries. The values were
-- already stored in their own columns; this array keeps the sales user's choice
-- so a draft can change it before dispatch.
ALTER TABLE "rfqs"
  ADD COLUMN "includedLineFields" TEXT[] NOT NULL DEFAULT '{}';

-- RFQs that predate the picker copied every populated line field, so seed the
-- selection from the values actually carried. Unselected fields are already
-- null on those rows, and a blank field was never offered by the picker.
UPDATE "rfqs" r
SET "includedLineFields" = ARRAY_REMOVE(
  ARRAY[
    CASE WHEN NULLIF(BTRIM(r."applicationDescription"), '') IS NOT NULL THEN 'applicationDescription' END,
    CASE WHEN r."liftLoadT" IS NOT NULL THEN 'liftLoadT' END,
    CASE WHEN r."liftHeightM" IS NOT NULL THEN 'liftHeightM' END,
    CASE WHEN NULLIF(BTRIM(r."configuration"), '') IS NOT NULL THEN 'craneConfiguration' END,
    CASE WHEN r."workingDaysPerMonth" IS NOT NULL THEN 'workingDaysPerMonth' END,
    CASE WHEN NULLIF(BTRIM(r."otCharges"), '') IS NOT NULL THEN 'otCharges' END,
    CASE WHEN NULLIF(BTRIM(r."breakdownTerms"), '') IS NOT NULL THEN 'breakdownTerms' END,
    CASE WHEN NULLIF(BTRIM(r."dieselScope"), '') IS NOT NULL THEN 'dieselScope' END,
    CASE WHEN NULLIF(BTRIM(r."workingHoursShift"), '') IS NOT NULL THEN 'workingHoursShift' END,
    CASE WHEN r."craneAgeCriteriaYears" IS NOT NULL THEN 'craneAgeCriteriaYears' END,
    CASE WHEN NULLIF(BTRIM(r."supportCrane"), '') IS NOT NULL THEN 'supportCraneScope' END,
    CASE WHEN NULLIF(BTRIM(r."steelMatsGroundPrep"), '') IS NOT NULL THEN 'steelMatsGroundPrepScope' END,
    CASE WHEN NULLIF(BTRIM(r."ehsHrRequirements"), '') IS NOT NULL THEN 'ehsHrCompliance' END,
    CASE WHEN NULLIF(BTRIM(r."insuranceTerms"), '') IS NOT NULL THEN 'insuranceTerms' END,
    CASE WHEN COALESCE(r."commercialTermsExtra"->>'additionalManpowerScope', '') <> '' THEN 'additionalManpowerScope' END,
    CASE WHEN COALESCE(r."commercialTermsExtra"->>'rowScope', '') <> '' THEN 'rowScope' END
  ]::text[],
  NULL
)
WHERE r."enquiryLineId" IS NOT NULL;
