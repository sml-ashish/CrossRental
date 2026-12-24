-- An award closes the RFQ's other live quote threads. When the winning crane
-- belongs to the SAME vendor, the reason must say another crane on this RFQ
-- was awarded — not that another vendor won.
ALTER TYPE "ThreadClosedReason" ADD VALUE 'OTHER_CRANE_AWARDED';
