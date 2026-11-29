-- The RFQ's closed state already reads "Finalised" everywhere in the portal.
-- Store that word too, so the value and the label cannot drift apart.
ALTER TYPE "RfqStatus" RENAME VALUE 'CLOSED' TO 'FINALISED';
