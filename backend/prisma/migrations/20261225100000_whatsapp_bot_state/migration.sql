-- WhatsApp bot conversation state (Phase 1)

CREATE TABLE "whatsapp_conversations" (
  "id" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "vendorId" TEXT,
  "contactId" TEXT,
  "userId" TEXT,
  "state" TEXT NOT NULL DEFAULT 'IDLE',
  "context" JSONB,
  "lastInboundAt" TIMESTAMP(3),
  "optedOutAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_conversations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "whatsapp_conversations_phone_key" ON "whatsapp_conversations"("phone");
CREATE INDEX "whatsapp_conversations_vendorId_idx" ON "whatsapp_conversations"("vendorId");

CREATE TABLE "whatsapp_webhook_events" (
  "id" TEXT NOT NULL,
  "providerMessageId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "phone" TEXT,
  "payload" JSONB,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_webhook_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "whatsapp_webhook_events_providerMessageId_kind_key" ON "whatsapp_webhook_events"("providerMessageId", "kind");

CREATE TABLE "whatsapp_flow_tokens" (
  "id" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "vendorId" TEXT NOT NULL,
  "rfqId" TEXT,
  "phone" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_flow_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "whatsapp_flow_tokens_tokenHash_key" ON "whatsapp_flow_tokens"("tokenHash");
CREATE INDEX "whatsapp_flow_tokens_vendorId_idx" ON "whatsapp_flow_tokens"("vendorId");
CREATE INDEX "whatsapp_flow_tokens_rfqId_idx" ON "whatsapp_flow_tokens"("rfqId");

CREATE TABLE "rfq_vendor_responses" (
  "id" TEXT NOT NULL,
  "rfqId" TEXT NOT NULL,
  "vendorId" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reason" TEXT,
  "channel" TEXT NOT NULL DEFAULT 'WHATSAPP',
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rfq_vendor_responses_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "rfq_vendor_responses_rfqId_idx" ON "rfq_vendor_responses"("rfqId");
CREATE INDEX "rfq_vendor_responses_vendorId_idx" ON "rfq_vendor_responses"("vendorId");
CREATE UNIQUE INDEX "rfq_vendor_responses_rfqId_vendorId_status_key" ON "rfq_vendor_responses"("rfqId", "vendorId", "status");

ALTER TABLE "whatsapp_conversations" ADD CONSTRAINT "whatsapp_conversations_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "whatsapp_conversations" ADD CONSTRAINT "whatsapp_conversations_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "vendor_contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "whatsapp_conversations" ADD CONSTRAINT "whatsapp_conversations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "whatsapp_flow_tokens" ADD CONSTRAINT "whatsapp_flow_tokens_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "whatsapp_flow_tokens" ADD CONSTRAINT "whatsapp_flow_tokens_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "rfqs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "rfq_vendor_responses" ADD CONSTRAINT "rfq_vendor_responses_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "rfqs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "rfq_vendor_responses" ADD CONSTRAINT "rfq_vendor_responses_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "rfq_vendor_responses" ADD CONSTRAINT "rfq_vendor_responses_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
