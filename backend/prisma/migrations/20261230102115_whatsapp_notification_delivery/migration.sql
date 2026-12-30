-- AlterTable
ALTER TABLE "whatsapp_message_deliveries" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'rfq_invite',
ADD COLUMN     "threadId" TEXT;

-- CreateIndex
CREATE INDEX "whatsapp_message_deliveries_threadId_idx" ON "whatsapp_message_deliveries"("threadId");

-- CreateIndex
CREATE INDEX "whatsapp_message_deliveries_rfqId_vendorId_kind_idx" ON "whatsapp_message_deliveries"("rfqId", "vendorId", "kind");

-- AddForeignKey
ALTER TABLE "whatsapp_message_deliveries" ADD CONSTRAINT "whatsapp_message_deliveries_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "quote_threads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
