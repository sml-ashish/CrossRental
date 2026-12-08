-- The "for office use" block (SAP vendor code, master-list picks and the two
-- portal checks) is removed end to end.
ALTER TABLE "vendors"
  DROP COLUMN "sapVendorCode",
  DROP COLUMN "gstr1CheckedOnPortal",
  DROP COLUMN "lowerTdsCheckedOnPortal",
  DROP COLUMN "vendorOrigin",
  DROP COLUMN "vendorType",
  DROP COLUMN "purchaseOrg",
  DROP COLUMN "paymentTerm",
  DROP COLUMN "withholdingTaxType",
  DROP COLUMN "legalForm";

-- Their admin-edited pick lists are no longer used by anything.
DELETE FROM "app_settings"
WHERE "key" IN (
  'MASTER_LIST_VENDOR_ORIGIN',
  'MASTER_LIST_VENDOR_TYPE',
  'MASTER_LIST_PURCHASE_ORG',
  'MASTER_LIST_PAYMENT_TERM',
  'MASTER_LIST_WITHHOLDING_TAX_TYPE',
  'MASTER_LIST_LEGAL_FORM'
);
