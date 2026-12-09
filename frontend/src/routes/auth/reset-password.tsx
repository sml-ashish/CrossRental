import { useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { api, ApiError } from "@/lib/api";
import { AuthLayout } from "@/components/auth-layout";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";

type Stage = "email" | "code" | "password";

const SENT_NOTICE = "If that email address belongs to a vendor account, we have emailed it a 6-digit code.";

/**
 * Forgotten password, in three steps on one screen: enter the email, enter the
 * 6-digit code that was emailed, then choose a new password.
 *
 * The sign-in page's "Forgot your password?" has already sent the code, so it opens
 * this page on the second step. Every answer about the email is the same whether or
 * not it belongs to a vendor, so nothing here reveals which addresses have an account.
 */
export function ResetPasswordPage() {
  const navigate = useNavigate();
  const search = useSearch({ from: "/auth/reset-password" });

  const [stage, setStage] = useState<Stage>(search.email ? "code" : "email");
  const [email, setEmail] = useState(search.email ?? "");
  const [code, setCode] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [notice, setNotice] = useState<string | null>(search.email ? SENT_NOTICE : null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function sendCode(event?: React.FormEvent) {
    event?.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await api("/auth/forgot-password", { method: "POST", body: { email }, anonymous: true });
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
        body: { email, code },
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
      await navigate({ to: "/auth/login" });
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
            <p className="mt-1 text-sm text-slate-500">We will email you a 6-digit code.</p>
            <form onSubmit={sendCode} className="mt-5 space-y-4" noValidate>
              {error ? <Alert>{error}</Alert> : null}
              <div>
                <label className="field-label" htmlFor="reset-email">
                  Email address
                </label>
                <input
                  id="reset-email"
                  type="email"
                  autoComplete="email"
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
              <div className="flex items-center justify-between text-sm">
                <button type="button" className="text-brand-600 hover:text-brand-700" onClick={() => void sendCode()} disabled={submitting}>
                  Send a new code
                </button>
                <button
                  type="button"
                  className="text-slate-500 hover:text-slate-700"
                  onClick={() => {
                    setError(null);
                    setStage("email");
                  }}
                >
                  Use a different email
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
                />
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
              <button type="submit" className="btn-primary w-full" disabled={submitting || !password}>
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
