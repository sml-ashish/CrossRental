/**
 * The names a vendor registration's status goes by in messages. The values
 * (DRAFT, SUBMITTED, ...) are what is stored; keep these in step with the screens.
 */
const LABELS: Record<string, string> = {
  DRAFT: "Pending with vendor",
  SUBMITTED: "Under review",
  CORRECTION_REQUESTED: "Needs correction",
  APPROVED: "Approved",
  REJECTED: "Rejected",
};

export function onboardingStatusLabel(status: string): string {
  return LABELS[status] ?? status.replaceAll("_", " ").toLowerCase();
}
