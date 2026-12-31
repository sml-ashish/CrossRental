import { Alert } from "@/components/ui/alert";

export interface InviteOutcome {
  vendorCode: string;
  emailSent: boolean;
}

/**
 * What the sender sees after inviting a vendor. Only the outcome is shown:
 * temporary passwords and activation links are emailed to the vendor and are
 * never returned to the browser or displayed on screen, even if the email fails.
 */
export function InviteCredentials({ outcome, email }: { outcome: InviteOutcome; email?: string }) {
  if (outcome.emailSent) {
    return (
      <Alert tone="success" title={`Invited as ${outcome.vendorCode}`}>
        <p className="text-[13px] leading-5">
          The vendor code, a temporary password and the activation link were emailed{email ? ` to ${email}` : ""}. For
          security they are never shown on screen. The link works for 7 days.
        </p>
      </Alert>
    );
  }
  return (
    <Alert tone="error" title={`Invited as ${outcome.vendorCode} — email not sent`}>
      <p className="text-[13px] leading-5">
        The vendor account was created, but the invitation email could not be sent. Login details are never shown on
        screen. Check email delivery, then use <strong>Resend invitation</strong> on the vendor's page to email a fresh
        temporary password and activation link. You can share vendor code {outcome.vendorCode} with the vendor by phone
        or message in the meantime.
      </p>
    </Alert>
  );
}
