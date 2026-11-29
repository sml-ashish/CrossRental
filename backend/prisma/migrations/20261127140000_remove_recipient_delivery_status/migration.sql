-- Vendor reachability is no longer tracked per recipient. Mail outcomes stay
-- in EmailLog; the RFQ recipient row keeps only the addresses/numbers used and
-- the vendor's response.
ALTER TABLE "rfq_vendor_recipients"
  DROP COLUMN IF EXISTS "emailDeliveryStatus",
  DROP COLUMN IF EXISTS "emailDeliveryError",
  DROP COLUMN IF EXISTS "whatsappDeliveryStatus",
  DROP COLUMN IF EXISTS "whatsappDeliveryError",
  DROP COLUMN IF EXISTS "whatsappMessageIds";

DROP TYPE IF EXISTS "EmailDeliveryStatus";
