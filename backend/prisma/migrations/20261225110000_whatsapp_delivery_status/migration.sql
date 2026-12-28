CREATE TABLE "whatsapp_message_deliveries" (
  "id" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "rfqId" TEXT,
  "vendorId" TEXT,
  "toPhone" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'sent',
  "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_message_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "whatsapp_message_deliveries_messageId_key" ON "whatsapp_message_deliveries"("messageId");
CREATE INDEX "whatsapp_message_deliveries_rfqId_idx" ON "whatsapp_message_deliveries"("rfqId");
CREATE INDEX "whatsapp_message_deliveries_vendorId_idx" ON "whatsapp_message_deliveries"("vendorId");

ALTER TABLE "whatsapp_message_deliveries" ADD CONSTRAINT "whatsapp_message_deliveries_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "rfqs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "whatsapp_message_deliveries" ADD CONSTRAINT "whatsapp_message_deliveries_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
