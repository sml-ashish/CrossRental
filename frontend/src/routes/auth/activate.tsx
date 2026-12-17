import { useEffect, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { AuthLayout } from "@/components/auth-layout";
import { Alert } from "@/components/ui/alert";
import { FullPageSpinner, Spinner } from "@/components/ui/spinner";
import { PasswordChecklist, passwordMeetsRules } from "@/components/password-checklist";
import { homeOf, useAuth, type AuthResponse } from "@/lib/auth";

interface ActivationCheck {
  valid: boolean;
  reason: "NOT_FOUND" | "EXPIRED" | "WRONG_ROLE" | "ALREADY_USED" | "LOCKED" | null;
  email: string | null;
  vendorCode: string | null;
  needsTemporaryPassword: boolean;
}

/**
 * Activation, from the link in the invitation email: the vendor code is filled
 * in, the vendor types the temporary password from the email and chooses their
 * own. A link that was already used opens sign-in instead; an expired one says
 * to ask for a resend.
 *
 * Logins created at approval before vendor codes existed have no temporary
 * password, so for those the page asks only for the new password.
 */
export function ActivatePage() {
  const navigate = useNavigate();
  const { setSession } = useAuth();
  const search = useSearch({ strict: false }) as { token?: string };

  // Prefer the query parameter; fall back to the fragment. Resolved once, so
  // the value submitted is the one that was checked.
  const [activationToken] = useState(() => search.token ?? readFragmentToken());

  const check = useQuery({
    queryKey: ["activation-check", activationToken],
    queryFn: () =>
      api<ActivationCheck>("/auth/activation/check", {
        method: "POST",
        body: { token: activationToken },
        anonymous: true,
      }),
    enabled: Boolean(activationToken),
    retry: false,
    staleTime: Infinity,
  });

  const [temporaryPassword, setTemporaryPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ temporaryPassword?: string; password?: string }>({});
  const [locked, setLocked] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // A used link is a sign-in page now, with the code already typed.
  const usedCode = check.data?.reason === "ALREADY_USED" ? (check.data.vendorCode ?? check.data.email ?? "") : null;
  useEffect(() => {
    if (usedCode !== null) {
      void navigate({ to: "/auth/login", search: { identifier: usedCode || undefined, activated: true }, replace: true });
    }
  }, [navigate, usedCode]);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});

    if (password !== confirm) {
      setError("The two new passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const auth = await api<AuthResponse>("/auth/activate", {
        method: "POST",
        body: {
          token: activationToken,
          password,
          ...(check.data?.needsTemporaryPassword ? { temporaryPassword } : {}),
        },
        anonymous: true,
      });
      setSession(auth);
      await navigate({ to: homeOf(auth.user), replace: true });
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (cause.code === "ACCOUNT_LOCKED") setLocked(true);
        const temp = cause.fieldError("temporaryPassword");
        const pass = cause.fieldError("password");
        if (temp || pass) setFieldErrors({ temporaryPassword: temp ?? undefined, password: pass ?? undefined });
        else setError(cause.message);
        if (cause.code === "ALREADY_ACTIVATED") {
          await navigate({
            to: "/auth/login",
            search: { identifier: check.data?.vendorCode ?? undefined, activated: true },
            replace: true,
          });
        }
      } else {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (!activationToken || check.data?.reason === "NOT_FOUND" || check.data?.reason === "WRONG_ROLE") {
    return (
      <Notice title="Activation link not valid">
        This link is not complete or no longer works. Open the most recent invitation email from SML, or ask your SML
        contact to resend it.
      </Notice>
    );
  }
  if (check.isLoading || usedCode !== null) return <FullPageSpinner label="Checking your link" />;
  if (check.isError) {
    return <Notice title="Could not check this link">Something went wrong. Reload the page to try again.</Notice>;
  }
  if (check.data?.reason === "EXPIRED") {
    return <Notice title="Link expired">This link has expired, ask your contact to resend.</Notice>;
  }
  if (locked || check.data?.reason === "LOCKED") {
    return (
      <Notice title="Account locked" showReset identifier={check.data?.vendorCode ?? undefined}>
        Your account is locked after 5 wrong password attempts. Use &ldquo;Forgot password&rdquo; to set a new
        password; a code will be emailed to you.
      </Notice>
    );
  }

  const needsTemp = check.data?.needsTemporaryPassword === true;
  const vendorCode = check.data?.vendorCode;

  return (
    <AuthLayout>
      <div className="card w-full max-w-sm p-6">
        <h1 className="text-lg font-semibold text-slate-900">Activate your account</h1>
        <p className="mt-1 text-sm text-slate-500">
          {needsTemp
            ? "Enter the temporary password from your invitation email, then choose your own password."
            : "Choose the password for your vendor account. You will use it from now on."}
        </p>

        <form onSubmit={onSubmit} className="mt-5 space-y-4" noValidate>
          {error ? <Alert>{error}</Alert> : null}

          {vendorCode ? (
            <div>
              <label className="field-label" htmlFor="vendor-code">
                Vendor code
              </label>
              <input
                id="vendor-code"
                name="username"
                type="text"
                autoComplete="username"
                readOnly
                className="field-input bg-slate-50 font-mono"
                value={vendorCode}
              />
              <p className="mt-1 text-xs text-slate-500">This is your username for signing in.</p>
            </div>
          ) : null}

          {needsTemp ? (
            <div>
              <label className="field-label" htmlFor="temporary-password">
                Temporary password
              </label>
              <input
                id="temporary-password"
                type="password"
                autoComplete="current-password"
                required
                className="field-input"
                value={temporaryPassword}
                onChange={(e) => setTemporaryPassword(e.target.value)}
                aria-invalid={Boolean(fieldErrors.temporaryPassword)}
                aria-describedby={fieldErrors.temporaryPassword ? "temporary-password-error" : undefined}
              />
              {fieldErrors.temporaryPassword ? (
                <p id="temporary-password-error" className="mt-1 text-sm text-red-600">
                  {fieldErrors.temporaryPassword}
                </p>
              ) : null}
            </div>
          ) : null}

          <div>
            <label className="field-label" htmlFor="password">
              New password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              required
              className="field-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby="password-rules"
            />
            {fieldErrors.password ? <p className="mt-1 text-sm text-red-600">{fieldErrors.password}</p> : null}
            <div className="mt-2">
              <PasswordChecklist password={password} id="password-rules" />
            </div>
          </div>

          <div>
            <label className="field-label" htmlFor="confirm">
              Confirm new password
            </label>
            <input
              id="confirm"
              type="password"
              autoComplete="new-password"
              required
              className="field-input"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>

          <button
            type="submit"
            className="btn-primary w-full"
            disabled={submitting || !passwordMeetsRules(password) || (needsTemp && temporaryPassword.length === 0)}
          >
            {submitting ? <Spinner /> : null}
            Activate account
          </button>
        </form>
      </div>
    </AuthLayout>
  );
}

function Notice({
  title,
  children,
  showReset = false,
  identifier,
}: {
  title: string;
  children: React.ReactNode;
  showReset?: boolean;
  identifier?: string;
}) {
  const navigate = useNavigate();
  const [sending, setSending] = useState(false);

  // Sends the reset code first, like the sign-in page does, so the reset page
  // opens on the step where the code is typed.
  async function startReset() {
    if (!identifier) {
      await navigate({ to: "/auth/reset-password" });
      return;
    }
    setSending(true);
    try {
      await api("/auth/forgot-password", { method: "POST", body: { identifier }, anonymous: true });
    } catch {
      // The next screen says the same thing whatever happened.
    }
    await navigate({ to: "/auth/reset-password", search: { identifier } });
  }

  return (
    <AuthLayout>
      <div className="card w-full max-w-sm p-6 text-center">
        <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
        <p className="mt-2 text-sm text-slate-500">{children}</p>
        {showReset ? (
          <button type="button" onClick={() => void startReset()} className="btn-primary mt-5 w-full" disabled={sending}>
            {sending ? <Spinner /> : null}
            Forgot password
          </button>
        ) : null}
        <Link to="/auth/login" className="btn-secondary mt-3 w-full">
          Go to sign in
        </Link>
      </div>
    </AuthLayout>
  );
}

/** Reads #token=... without ever putting it into a request or a log line. */
function readFragmentToken(): string {
  const match = window.location.hash.match(/token=([^&]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}
