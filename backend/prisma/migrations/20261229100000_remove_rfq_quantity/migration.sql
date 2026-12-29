-- One enquiry line sources exactly one crane, so an RFQ has no quantity.
-- Dropping the column also drops its `rfqs_quantity_positive_chk` check.
ALTER TABLE "rfqs" DROP COLUMN "quantity";

-- Remove the stale placeholder from any stored reminder template so rendered
-- mail cannot show a literal `{{quantity}}`.
UPDATE "EmailTemplate"
SET "bodyHtml" = regexp_replace("bodyHtml", ', quantity \{\{quantity\}\}', ''),
    "updatedAt" = CURRENT_TIMESTAMP
WHERE key = 'rfq_quote_reminder'
  AND "bodyHtml" LIKE '%{{quantity}}%';
