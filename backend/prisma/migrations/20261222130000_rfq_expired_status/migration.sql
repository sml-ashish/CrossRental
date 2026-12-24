-- An RFQ whose start date passes while it is still open for quotes is expired:
-- it can no longer be raised against, quoted on, or matched as live work.
ALTER TYPE "RfqStatus" ADD VALUE 'EXPIRED';
