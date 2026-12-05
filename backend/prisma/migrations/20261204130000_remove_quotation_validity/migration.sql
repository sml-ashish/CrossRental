-- "Offer valid until" is no longer asked for or shown anywhere. Remove it end
-- to end: the quotation column, and the value the email reply parser used to
-- extract for it.
ALTER TABLE "quotations" DROP COLUMN "validityDate";
ALTER TABLE "inbound_replies" DROP COLUMN "parsedValidityDate";
