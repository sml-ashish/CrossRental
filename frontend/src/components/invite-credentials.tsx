import { useState } from "react";
import { Copy } from "lucide-react";
import { Alert } from "@/components/ui/alert";

export interface InviteOutcome {
  vendorCode: string;
  emailSent: boolean;
  /**
   * The login details the sender may read. Always sent when the email did not
   * go out, and also when the server exposes them for testing
   * (`EXPOSE_INVITE_CREDENTIALS`). The temporary password is not stored in
   * clear, so this is the only moment it can be read.
   */
  temporaryPassword?: string;
  activationUrl?: string;
}

/**
 * What the sender sees after inviting (or re-inviting) a vendor. When the
 * email went out it confirms the vendor code, and, in a testing environment,
 * lists the details so they can be copied without opening the inbox. When the
 * email did not go out it shows what the email would have carried so the
 * sender can pass it on.
 */
export function InviteCredentials({ outcome, email }: { outcome: InviteOutcome; email?: string }) {
  const details =
    outcome.temporaryPassword || outcome.activationUrl ? (
      <div className="mt-2 space-y-2">
        <CopyField label="Vendor code" value={outcome.vendorCode} />
        {outcome.temporaryPassword ? <CopyField label="Temporary password" value={outcome.temporaryPassword} /> : null}
        {outcome.activationUrl ? <CopyField label="Activation link" value={outcome.activationUrl} /> : null}
      </div>
    ) : null;

  if (outcome.emailSent) {
    return (
      <Alert tone="success" title={`Invited as ${outcome.vendorCode}`}>
        <p className="text-[13px] leading-5">
          The vendor code, a temporary password and the activation link were emailed{email ? ` to ${email}` : ""}. The
          link works for 7 days.
        </p>
        {details ? (
          <p className="mt-2 text-[13px] leading-5">
            This environment also shows them below, for testing. Copy the password now if you need it; it cannot be
            shown again.
          </p>
        ) : null}
        {details}
      </Alert>
    );
  }
  return (
    <Alert tone="error" title={`Invited as ${outcome.vendorCode} — email not sent`}>
      <p className="text-[13px] leading-5">
        Send these to the vendor directly. The temporary password cannot be shown again; resend the invitation to make
        a new one.
      </p>
      {details}
    </Alert>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className="text-[12px] font-medium">{label}</p>
      <div className="mt-1 flex gap-2">
        <input
          readOnly
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className="field-input h-9 px-2 font-mono text-[13px]"
          aria-label={label}
        />
        <button
          type="button"
          className="btn-secondary shrink-0 !py-1.5 !text-[13px]"
          onClick={() => {
            void navigator.clipboard?.writeText(value);
            setCopied(true);
          }}
        >
          <Copy className="size-3.5" aria-hidden />
          {copied ? "Copied" : "Copy"}
        </button>
        <span role="status" className="sr-only">
          {copied ? `${label} copied` : ""}
        </span>
      </div>
    </div>
  );
}
