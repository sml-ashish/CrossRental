import { useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { api, ApiError } from "@/lib/api";
import { AuthLayout } from "@/components/auth-layout";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { homeOf, useAuth } from "@/lib/auth";

/**
 * Vendor sign-in: vendor code (VN-000001) or email, + password.
 *
 * The backend returns the same generic error for an unknown account and a wrong
 * password, so this screen must not try to distinguish them either. The codes
 * that *are* safe to show — NOT_ACTIVATED, ACCOUNT_LOCKED — are actionable for
 * the person signing in.
 */
export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  // The activation page sends a vendor here, code filled in, once their link is used.
  const search = useSearch({ strict: false }) as { identifier?: string; activated?: boolean };

  const [email, setEmail] = useState(search.identifier ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(
    search.activated ? "This account is already activated. Sign in with your vendor code and password." : null,
  );
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);

    try {
      const user = await login(email.trim(), password);
      await navigate({ to: homeOf(user) });
    } catch (cause) {
      if (cause instanceof ApiError) {
        setError(cause.message);
        if (cause.code === "NOT_ACTIVATED") {
          setNotice("If the link has expired, ask your SML contact to resend your invitation.");
        }
        if (cause.code === "RATE_LIMITED") {
          setNotice("Too many attempts. Please wait a few minutes and try again.");
        }
      } else {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function onForgotPassword() {
    setError(null);
    setNotice(null);
    try {
      await api("/auth/forgot-password", { method: "POST", body: { identifier: email.trim() }, anonymous: true });
    } catch {
      // Whatever happened, the next screen says the same thing: nothing here may
      // reveal whether the account exists.
    }
    await navigate({ to: "/auth/reset-password", search: { identifier: email.trim() } });
  }

  return (
    <AuthLayout>
      <div className="card w-full max-w-sm p-6">
        <h1 className="text-lg font-semibold text-slate-900">Sign in</h1>
        <p className="mt-1 text-sm text-slate-500">
          Use your vendor code (for example VN-000001) or your email address.
        </p>

        <form onSubmit={onSubmit} className="mt-5 space-y-4" noValidate>
          {error ? <Alert>{error}</Alert> : null}
          {notice ? <Alert tone="info">{notice}</Alert> : null}

          <div>
            <label className="field-label" htmlFor="email">
              Vendor code or email
            </label>
            <input
              id="email"
              name="username"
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

          <div>
            <label className="field-label" htmlFor="password">
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              className="field-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <button type="submit" className="btn-primary w-full" disabled={submitting}>
            {submitting ? <Spinner /> : null}
            Sign in
          </button>

          <button
            type="button"
            onClick={onForgotPassword}
            className="w-full text-center text-sm text-brand-600 hover:text-brand-700"
            disabled={submitting || email.trim().length === 0}
          >
            Forgot your password?
          </button>
        </form>

        {/*
          Internal SML accounts have no password and sign in with an emailed
          code. Without this link they have no way to get there from here, and
          would only ever see the deliberately generic "Invalid email or
          password" — which looks like a bad credential rather than the wrong
          sign-in method.
        */}
        <p className="mt-5 border-t border-slate-200 pt-4 text-center text-sm text-slate-500">
          SML staff?{" "}
          <Link to="/auth/otp" className="font-medium text-brand-600 hover:text-brand-700">
            Sign in with an emailed code
          </Link>
        </p>
      </div>
    </AuthLayout>
  );
}