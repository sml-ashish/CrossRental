-- "Send back for correction" is separate from a rejection, which is now final.
ALTER TYPE "OnboardingStatus" ADD VALUE IF NOT EXISTS 'CORRECTION_REQUESTED' BEFORE 'APPROVED';
ALTER TYPE "DecisionOutcome" ADD VALUE IF NOT EXISTS 'CORRECTION_REQUESTED' BEFORE 'REJECTED';
