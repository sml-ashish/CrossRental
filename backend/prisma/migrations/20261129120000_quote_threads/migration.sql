-- One quote thread per RFQ + vendor + crane. Offers are rows in `quotations`;
-- rounds, deadlines and the old negotiation objects are gone.
--
-- Postgres cannot remove enum values, so enums whose value sets change are
-- rebuilt (rename / create / cast / drop), with explicit value mappings.

-- ---------------------------------------------------------------------------
-- New enums
-- ---------------------------------------------------------------------------
CREATE TYPE "ThreadStatus" AS ENUM (
  'WAITING_FOR_VENDOR',
  'WAITING_FOR_SML',
  'AWARDED',
  'CLOSED'
);

CREATE TYPE "ThreadClosedReason" AS ENUM (
  'WITHDRAWN_BY_VENDOR',
  'DECLINED_BY_VENDOR',
  'REJECTED_BY_SML',
  'OTHER_VENDOR_AWARDED',
  'RFQ_CANCELLED'
);

CREATE TYPE "OfferParty" AS ENUM ('SML', 'VENDOR');

-- ---------------------------------------------------------------------------
-- Rebuilt enums
-- ---------------------------------------------------------------------------
ALTER TYPE "QuoteSource" RENAME TO "QuoteSource_old";
CREATE TYPE "QuoteSource" AS ENUM ('PORTAL', 'EMAIL', 'WHATSAPP', 'MANUAL');
ALTER TABLE "quotations" ALTER COLUMN "source" DROP DEFAULT;
ALTER TABLE "quotations"
  ALTER COLUMN "source" TYPE "QuoteSource"
  USING (
    CASE "source"::text WHEN 'NEGOTIATED' THEN 'MANUAL' ELSE "source"::text END
  )::"QuoteSource";
ALTER TABLE "quotations" ALTER COLUMN "source" SET DEFAULT 'PORTAL';
DROP TYPE "QuoteSource_old";

ALTER TYPE "RfqStatus" RENAME TO "RfqStatus_old";
CREATE TYPE "RfqStatus" AS ENUM ('DRAFT', 'OPEN', 'AWARDED', 'CANCELLED');
ALTER TABLE "rfqs" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "rfqs"
  ALTER COLUMN "status" TYPE "RfqStatus"
  USING (
    CASE "status"::text
      WHEN 'AWAITING_QUOTES' THEN 'OPEN'
      WHEN 'QUOTES_RECEIVED' THEN 'OPEN'
      WHEN 'FINALISED' THEN 'AWARDED'
      ELSE "status"::text
    END
  )::"RfqStatus";
ALTER TABLE "rfqs" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
DROP TYPE "RfqStatus_old";

-- ---------------------------------------------------------------------------
-- Threads and new offer columns
-- ---------------------------------------------------------------------------
CREATE TABLE "quote_threads" (
  "id"           TEXT NOT NULL,
  "rfqId"        TEXT NOT NULL,
  "vendorId"     TEXT NOT NULL,
  "craneId"      TEXT NOT NULL,
  "status"       "ThreadStatus" NOT NULL DEFAULT 'WAITING_FOR_VENDOR',
  "closedReason" "ThreadClosedReason",
  "closedAt"     TIMESTAMP(3),
  "version"      INTEGER NOT NULL DEFAULT 0,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"    TIMESTAMP(3) NOT NULL,

  CONSTRAINT "quote_threads_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "quote_threads_rfqId_vendorId_craneId_key"
  ON "quote_threads"("rfqId", "vendorId", "craneId");
CREATE INDEX "quote_threads_rfqId_status_idx" ON "quote_threads"("rfqId", "status");
CREATE INDEX "quote_threads_vendorId_status_idx" ON "quote_threads"("vendorId", "status");
CREATE INDEX "quote_threads_craneId_idx" ON "quote_threads"("craneId");

ALTER TABLE "quotations"
  ADD COLUMN "threadId" TEXT,
  ADD COLUMN "offeredBy" "OfferParty" NOT NULL DEFAULT 'VENDOR',
  ADD COLUMN "message" TEXT,
  ADD COLUMN "isBestAndFinal" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "onBehalfOfVendor" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "channel" "MessageChannel";

-- ---------------------------------------------------------------------------
-- Backfill: one thread per existing quotation triple
-- ---------------------------------------------------------------------------
INSERT INTO "quote_threads" (
  "id", "rfqId", "vendorId", "craneId", "status", "version", "createdAt", "updatedAt"
)
SELECT
  md5('quote-thread:' || q."rfqId" || ':' || q."vendorId" || ':' || q."craneId"),
  q."rfqId",
  q."vendorId",
  q."craneId",
  'WAITING_FOR_VENDOR',
  0,
  MIN(q."createdAt"),
  MAX(q."updatedAt")
FROM "quotations" q
GROUP BY q."rfqId", q."vendorId", q."craneId";

UPDATE "quotations" q
SET "threadId" = md5('quote-thread:' || q."rfqId" || ':' || q."vendorId" || ':' || q."craneId");

-- P6 channel is derived from how the offer arrived. Portal/manual offers have
-- no outbound channel and stay null.
UPDATE "quotations"
SET "channel" = CASE "source"::text
  WHEN 'EMAIL' THEN 'EMAIL'
  WHEN 'WHATSAPP' THEN 'WHATSAPP'
  ELSE NULL
END::"MessageChannel"
WHERE "channel" IS NULL;

-- Backfill threads for old negotiations whose triple has no quotations yet.
INSERT INTO "quote_threads" (
  "id", "rfqId", "vendorId", "craneId", "status", "version", "createdAt", "updatedAt"
)
SELECT
  md5('quote-thread:' || n."rfqId" || ':' || n."vendorId" || ':' || n."craneId"),
  n."rfqId",
  n."vendorId",
  n."craneId",
  'WAITING_FOR_VENDOR',
  0,
  n."createdAt",
  n."updatedAt"
FROM "quotation_negotiations" n
WHERE NOT EXISTS (
  SELECT 1 FROM "quotations" q
  WHERE q."rfqId" = n."rfqId"
    AND q."vendorId" = n."vendorId"
    AND q."craneId" = n."craneId"
)
ON CONFLICT ("rfqId", "vendorId", "craneId") DO NOTHING;

-- ---------------------------------------------------------------------------
-- Backfill: old negotiation rounds become ordinary offers on the same thread
-- ---------------------------------------------------------------------------
INSERT INTO "quotations" (
  "id", "rfqId", "vendorId", "craneId", "threadId", "version", "isLatest",
  "rentalRate", "rateBasis", "mobilisationCharges", "demobilisationCharges",
  "taxBasis", "totalQuotedValue", "calculationNote", "availabilityConfirmed",
  "availableFrom", "validityDate", "acceptsCommercialTerms", "deviationText",
  "remarks", "warnings", "submittedAt", "source", "channel", "status",
  "craneLocationSnapshot", "distanceToSiteKm", "distanceMethod",
  "offeredBy", "message", "isBestAndFinal", "onBehalfOfVendor",
  "createdAt", "updatedAt"
)
SELECT
  md5('round:' || r."id"),
  n."rfqId",
  n."vendorId",
  n."craneId",
  md5('quote-thread:' || n."rfqId" || ':' || n."vendorId" || ':' || n."craneId"),
  COALESCE((SELECT MAX(q."version") FROM "quotations" q
    WHERE q."rfqId" = n."rfqId" AND q."vendorId" = n."vendorId" AND q."craneId" = n."craneId"), 0)
    + ROW_NUMBER() OVER (PARTITION BY n."rfqId", n."vendorId", n."craneId" ORDER BY r."createdAt", r."id"),
  false,
  r."rentalRate",
  r."rateBasis",
  r."mobilisationCharges",
  COALESCE(r."demobilisationCharges", 0),
  r."taxBasis",
  r."totalQuotedValue",
  r."calculationNote",
  r."availabilityConfirmed",
  r."availableFrom",
  r."validityDate",
  true,
  r."deviationText",
  NULL,
  r."warnings",
  r."createdAt",
  CASE COALESCE(UPPER(r."channel"), '')
    WHEN 'PORTAL' THEN 'PORTAL'
    WHEN 'EMAIL' THEN 'EMAIL'
    WHEN 'WHATSAPP' THEN 'WHATSAPP'
    ELSE 'MANUAL'
  END::"QuoteSource",
  CASE COALESCE(UPPER(r."channel"), '')
    WHEN 'EMAIL' THEN 'EMAIL'
    WHEN 'WHATSAPP' THEN 'WHATSAPP'
    ELSE NULL
  END::"MessageChannel",
  'SUBMITTED',
  base."craneLocationSnapshot",
  base."distanceToSiteKm",
  base."distanceMethod",
  CASE r."offeredBy"::text WHEN 'VENDOR' THEN 'VENDOR' ELSE 'SML' END::"OfferParty",
  r."message",
  r."isFinal",
  r."onBehalfOfVendor",
  r."createdAt",
  COALESCE(n."updatedAt", r."createdAt")
FROM "negotiation_rounds" r
JOIN "quotation_negotiations" n ON n."id" = r."negotiationId"
LEFT JOIN LATERAL (
  SELECT "craneLocationSnapshot", "distanceToSiteKm", "distanceMethod"
  FROM "quotations" q
  WHERE q."rfqId" = n."rfqId" AND q."vendorId" = n."vendorId" AND q."craneId" = n."craneId"
  ORDER BY q."version" DESC
  LIMIT 1
) base ON true
ON CONFLICT ("rfqId", "vendorId", "craneId", "version") DO NOTHING;

UPDATE "quotations" q
SET "isLatest" = (
  q."version" = (
    SELECT MAX(q2."version") FROM "quotations" q2
    WHERE q2."rfqId" = q."rfqId"
      AND q2."vendorId" = q."vendorId"
      AND q2."craneId" = q."craneId"
  )
);

-- ---------------------------------------------------------------------------
-- Thread status / version derived from offers and old negotiation outcomes
-- ---------------------------------------------------------------------------
UPDATE "quote_threads" t
SET
  "status" = CASE n."status"::text
    WHEN 'AGREED' THEN 'AWARDED'
    WHEN 'DECLINED' THEN 'CLOSED'
    WHEN 'EXPIRED' THEN 'CLOSED'
    WHEN 'CANCELLED' THEN 'CLOSED'
    WHEN 'AWAITING_SML' THEN 'WAITING_FOR_SML'
    ELSE 'WAITING_FOR_VENDOR'
  END::"ThreadStatus",
  "closedReason" = CASE n."status"::text
    WHEN 'DECLINED' THEN 'REJECTED_BY_SML'
    WHEN 'EXPIRED' THEN 'RFQ_CANCELLED'
    WHEN 'CANCELLED' THEN 'WITHDRAWN_BY_VENDOR'
    ELSE NULL
  END::"ThreadClosedReason",
  "closedAt" = n."closedAt"
FROM "quotation_negotiations" n
WHERE n."rfqId" = t."rfqId"
  AND n."vendorId" = t."vendorId"
  AND n."craneId" = t."craneId";

UPDATE "quote_threads" t
SET "status" = 'AWARDED', "closedReason" = NULL, "closedAt" = NULL
WHERE EXISTS (
  SELECT 1 FROM "quotations" q
  WHERE q."threadId" = t."id" AND q."status" = 'AWARDED'
);

UPDATE "quote_threads" t
SET "status" = CASE latest."offeredBy"::text
    WHEN 'SML' THEN 'WAITING_FOR_VENDOR'
    ELSE 'WAITING_FOR_SML'
  END::"ThreadStatus"
FROM (
  SELECT DISTINCT ON ("threadId") "threadId", "offeredBy"
  FROM "quotations"
  ORDER BY "threadId", "version" DESC, "id"
) latest
WHERE latest."threadId" = t."id"
  AND t."status" IN ('WAITING_FOR_VENDOR', 'WAITING_FOR_SML');

UPDATE "quote_threads" t
SET
  "version" = COALESCE(stats."version", 0),
  "updatedAt" = COALESCE(stats."lastActivity", t."updatedAt")
FROM (
  SELECT
    "threadId",
    MAX("version") AS "version",
    MAX("submittedAt") AS "lastActivity"
  FROM "quotations"
  GROUP BY "threadId"
) stats
WHERE stats."threadId" = t."id";

-- ---------------------------------------------------------------------------
-- Recipient snapshots now use { cranes: [{ craneId }] }
-- ---------------------------------------------------------------------------
UPDATE "rfq_vendor_recipients"
SET "candidateSnapshot" = jsonb_build_object(
  'cranes',
  COALESCE(
    (
      SELECT jsonb_agg(jsonb_build_object('craneId', elem ->> 'craneId'))
      FROM jsonb_array_elements("candidateSnapshot") elem
      WHERE elem ->> 'craneId' IS NOT NULL
    ),
    '[]'::jsonb
  )
)
WHERE "candidateSnapshot" IS NOT NULL
  AND jsonb_typeof("candidateSnapshot") = 'array';

UPDATE "rfq_vendor_recipients"
SET "candidateSnapshot" = jsonb_build_object(
  'cranes',
  COALESCE(
    (
      SELECT jsonb_agg(jsonb_build_object('craneId', item.value))
      FROM jsonb_array_elements_text("candidateSnapshot" -> 'craneIds') AS item(value)
    ),
    '[]'::jsonb
  )
)
WHERE "candidateSnapshot" IS NOT NULL
  AND jsonb_typeof("candidateSnapshot") = 'object'
  AND "candidateSnapshot" ? 'craneIds';

-- ---------------------------------------------------------------------------
-- Keep history: point old negotiation audit and email entries at the thread
-- that replaces the negotiation object, and rename the template keys they used.
-- ---------------------------------------------------------------------------
UPDATE "audit_logs" a
SET
  "entity" = 'quote_thread',
  "entityId" = md5('quote-thread:' || n."rfqId" || ':' || n."vendorId" || ':' || n."craneId")
FROM "quotation_negotiations" n
WHERE a."entity" = 'negotiation' AND a."entityId" = n."id";

UPDATE "email_logs" e
SET
  "entity" = 'quote_thread',
  "entityId" = md5('quote-thread:' || n."rfqId" || ':' || n."vendorId" || ':' || n."craneId")
FROM "quotation_negotiations" n
WHERE e."entity" = 'negotiation' AND e."entityId" = n."id";

UPDATE "email_logs"
SET "template" = CASE "template"
  WHEN 'negotiation_counter_received' THEN 'thread_counter_to_vendor'
  WHEN 'negotiation_vendor_countered' THEN 'thread_counter_to_vendor'
  WHEN 'negotiation_accepted' THEN 'thread_awarded'
  WHEN 'negotiation_declined' THEN 'thread_closed'
  WHEN 'negotiation_reminder' THEN 'thread_counter_to_vendor'
  ELSE "template"
END
WHERE "template" LIKE 'negotiation_%';

-- ---------------------------------------------------------------------------
-- Drop the old structures
-- ---------------------------------------------------------------------------
ALTER TABLE "quotations" DROP CONSTRAINT IF EXISTS "quotations_negotiationId_fkey";
ALTER TABLE "quotations" DROP COLUMN "negotiationId";

DROP TABLE "negotiation_rounds";
DROP TABLE "quotation_negotiations";

DROP INDEX IF EXISTS "rfqs_submissionDeadline_idx";
ALTER TABLE "rfqs" DROP COLUMN "submissionDeadline";
ALTER TABLE "rfqs" DROP COLUMN "rollupStatus";

DROP INDEX IF EXISTS "rfq_vendor_recipients_responseStatus_idx";
ALTER TABLE "rfq_vendor_recipients" DROP COLUMN "responseStatus";
ALTER TABLE "rfq_vendor_recipients" DROP COLUMN "respondedAt";
ALTER TABLE "rfq_vendor_recipients" DROP COLUMN "reminderCount";
ALTER TABLE "rfq_vendor_recipients" DROP COLUMN "lastReminderAt";

DROP TYPE "RoundOutcome";
DROP TYPE "NegotiationParty";
DROP TYPE "NegotiationStatus";
DROP TYPE "ResponseStatus";
DROP TYPE "RfqRollupStatus";

ALTER TABLE "quotations"
  ALTER COLUMN "threadId" SET NOT NULL;

ALTER TABLE "quotations"
  ADD CONSTRAINT "quotations_threadId_fkey"
  FOREIGN KEY ("threadId") REFERENCES "quote_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "quote_threads"
  ADD CONSTRAINT "quote_threads_rfqId_fkey"
  FOREIGN KEY ("rfqId") REFERENCES "rfqs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "quote_threads"
  ADD CONSTRAINT "quote_threads_vendorId_fkey"
  FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "quote_threads"
  ADD CONSTRAINT "quote_threads_craneId_fkey"
  FOREIGN KEY ("craneId") REFERENCES "cranes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
