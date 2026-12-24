-- An RFQ whose start date passes while open is expired: its live quote
-- threads close with this reason so neither side can quote or counter on them.
ALTER TYPE "ThreadClosedReason" ADD VALUE 'RFQ_EXPIRED';
