-- One enquiry line sources exactly one crane, so an RFQ has no quantity.
-- Dropping the column also drops its `rfqs_quantity_positive_chk` check.
ALTER TABLE "rfqs" DROP COLUMN "quantity";
