import { useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { api, ApiError } from "@/lib/api";
import { AuthLayout } from "@/components/auth-layout";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { PasswordChecklist, passwordMeetsRules } from "@/components/password-checklist";

type Stage = "email" | "code" | "password";

const SENT_NOTICE =
  "If that vendor code or email belongs to a vendor account, we have emailed a 6-digit code to the account's email address.";

/**
 * Forgotten password, in three steps on one screen: enter the vendor code or
 * email, enter the 6-digit code that was emailed, then choose a new password.
 * This is also how a locked account is unlocked.
 *
 * The sign-in page's "Forgot your password?" has already sent the code, so it opens
 * this page on the second step. Every answer is the same whether or not the
 * account exists, so nothing here reveals which accounts there are.
 */
export function ResetPasswordPage() {
  const navigate = useNavigate();
  const search = useSearch({ from: "/auth/reset-password" });

  const [stage, setStage] = useState<Stage>(search.identifier ? "code" : "email");
  const [email, setEmail] = useState(search.identifier ?? "");
  const [code, setCode] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [notice, setNotice] = useState<string | null>(search.identifier ? SENT_NOTICE : null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function sendCode(event?: React.FormEvent) {
    event?.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await api("/auth/forgot-password", { method: "POST", body: { identifier: email.trim() }, anonymous: true });
      setCode("");
      setNotice(SENT_NOTICE);
      setStage("code");
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function verifyCode(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api<{ resetToken: string }>("/auth/forgot-password/verify", {
        method: "POST",
        body: { identifier: email.trim(), code },
        anonymous: true,
      });
      setResetToken(res.resetToken);
      setNotice(null);
      setStage("password");
    } catch (cause) {
      setError(
        cause instanceof ApiError ? (cause.fieldError("code") ?? cause.message) : "Something went wrong. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function savePassword(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      await api("/auth/reset-password", { method: "POST", body: { token: resetToken, password }, anonymous: true });
      await navigate({ to: "/auth/login", search: { identifier: email.trim() } });
    } catch (cause) {
      setError(
        cause instanceof ApiError ? (cause.fieldError("password") ?? cause.message) : "Something went wrong. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout>
      <div className="card w-full max-w-sm p-6">
        {stage === "email" ? (
          <>
            <h1 className="text-lg font-semibold text-slate-900">Reset your password</h1>
            <p className="mt-1 text-sm text-slate-500">
              We will email a 6-digit code to the email address on your account.
            </p>
            <form onSubmit={sendCode} className="mt-5 space-y-4" noValidate>
              {error ? <Alert>{error}</Alert> : null}
              <div>
                <label className="field-label" htmlFor="reset-email">
                  Vendor code or email
                </label>
                <input
                  id="reset-email"
                  type="text"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoComplete="username"
                  required
                  className="field-input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <button type="submit" className="btn-primary w-full" disabled={submitting || email.trim().length === 0}>
                {submitting ? <Spinner /> : null}
                Send code
              </button>
            </form>
          </>
        ) : null}

        {stage === "code" ? (
          <>
            <h1 className="text-lg font-semibold text-slate-900">Enter the code</h1>
            {notice ? <p className="mt-1 text-sm text-slate-500">{notice}</p> : null}
            <form onSubmit={verifyCode} className="mt-5 space-y-4" noValidate>
              {error ? <Alert>{error}</Alert> : null}
              <div>
                <label className="field-label" htmlFor="reset-code">
                  6-digit code for {email}
                </label>
                <input
                  id="reset-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  className="field-input text-center font-mono text-lg tracking-[0.4em]"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                />
              </div>
              <button type="submit" className="btn-primary w-full" disabled={submitting || code.length !== 6}>
                {submitting ? <Spinner /> : null}
                Verify code
              </button>
              <div className="flex flex-col items-start gap-3 pt-1 text-sm">
                <button type="button" className="text-brand-600 hover:text-brand-700" onClick={() => void sendCode()} disabled={submitting}>
                  Send a new code
                </button>
                <button
                  type="button"
                  className="text-left text-slate-500 hover:text-slate-700"
                  onClick={() => {
                    setError(null);
                    setStage("email");
                  }}
                >
                  Use a different vendor code or email
                </button>
              </div>
            </form>
          </>
        ) : null}

        {stage === "password" ? (
          <>
            <h1 className="text-lg font-semibold text-slate-900">Choose a new password</h1>
            <p className="mt-1 text-sm text-slate-500">Your code was accepted.</p>
            <form onSubmit={savePassword} className="mt-5 space-y-4" noValidate>
              {error ? <Alert>{error}</Alert> : null}
              <div>
                <label className="field-label" htmlFor="new-password">
                  New password
                </label>
                <input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  className="field-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-describedby="reset-password-rules"
                />
                <div className="mt-2">
                  <PasswordChecklist password={password} id="reset-password-rules" />
                </div>
              </div>
              <div>
                <label className="field-label" htmlFor="confirm-password">
                  Confirm password
                </label>
                <input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  className="field-input"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </div>
              <button type="submit" className="btn-primary w-full" disabled={submitting || !passwordMeetsRules(password)}>
                {submitting ? <Spinner /> : null}
                Save new password
              </button>
            </form>
          </>
        ) : null}

        <Link to="/auth/login" className="mt-5 block text-center text-sm text-slate-500 hover:text-slate-700">
          Back to sign in
        </Link>
      </div>
    </AuthLayout>
  );
}
