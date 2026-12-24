-- Provenance for offers SML logs on a vendor's behalf (brief: a logged offer
-- must say how it was received, when, and carry the vendor's quote document).
ALTER TYPE "MessageChannel" ADD VALUE 'PHONE';
ALTER TYPE "AttachmentKind" ADD VALUE 'VENDOR_QUOTE';
ALTER TABLE "quotations" ADD COLUMN "receivedAt" TIMESTAMP(3);
