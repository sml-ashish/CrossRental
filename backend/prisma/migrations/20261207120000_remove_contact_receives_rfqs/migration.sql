-- Remove the "Receives RFQ emails" contact flag. RFQ emails now go to the
-- vendor's active portal users, and WhatsApp to the primary contact's mobile.
ALTER TABLE "vendor_contacts" DROP COLUMN "receivesRfqs";
