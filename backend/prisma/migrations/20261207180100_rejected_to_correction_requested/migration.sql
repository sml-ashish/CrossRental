-- Until now a rejected vendor could always correct and resubmit, which is what
-- CORRECTION_REQUESTED means from here on. Existing rejections keep that right.
UPDATE "vendors" SET "onboardingStatus" = 'CORRECTION_REQUESTED' WHERE "onboardingStatus" = 'REJECTED';
