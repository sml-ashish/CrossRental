-- An enquiry whose every line ended cancelled/closed has been lost, not closed.
-- Rename the stored value so the API and the UI use the same word.
ALTER TYPE "EnquiryOverallStatus" RENAME VALUE 'CLOSED' TO 'LOST';
