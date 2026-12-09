/**
 * The names a vendor registration's status goes by on screen. The status values
 * themselves (DRAFT, SUBMITTED, ...) are what the server stores; this is the one
 * place they become words, so every screen says the same thing.
 */
export const ONBOARDING_STATUS_LABELS: Record<string, string> = {
  DRAFT: "Pending with vendor",
  SUBMITTED: "Under review",
  CORRECTION_REQUESTED: "Needs correction",
  APPROVED: "Approved",
  REJECTED: "Rejected",
};

export function onboardingLabel(status: string): string {
  return ONBOARDING_STATUS_LABELS[status] ?? status.replaceAll("_", " ").toLowerCase();
}
