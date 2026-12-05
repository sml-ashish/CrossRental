-- Additive indexes used by the analytics queries. No table or column changes.
CREATE INDEX IF NOT EXISTS "rfqs_createdAt_idx" ON "rfqs" ("createdAt");
CREATE INDEX IF NOT EXISTS "rfqs_sentAt_idx" ON "rfqs" ("sentAt");
CREATE INDEX IF NOT EXISTS "rfqs_createdById_idx" ON "rfqs" ("createdById");
CREATE INDEX IF NOT EXISTS "rfqs_craneType_idx" ON "rfqs" ("craneType");

CREATE INDEX IF NOT EXISTS "quotations_submittedAt_idx" ON "quotations" ("submittedAt");
CREATE INDEX IF NOT EXISTS "quotations_status_submittedAt_idx" ON "quotations" ("status", "submittedAt");

CREATE INDEX IF NOT EXISTS "quote_threads_closedAt_idx" ON "quote_threads" ("closedAt");

CREATE INDEX IF NOT EXISTS "reservations_type_createdAt_idx" ON "reservations" ("type", "createdAt");

CREATE INDEX IF NOT EXISTS "rfq_vendor_recipients_createdAt_idx" ON "rfq_vendor_recipients" ("createdAt");
