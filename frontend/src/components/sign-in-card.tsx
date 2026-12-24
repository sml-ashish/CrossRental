import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { homeOf, ROLE_HOME, useAuth } from "@/lib/auth";
import { loadSsoStatus, startSso } from "@/lib/sso";
import { cn } from "@/lib/cn";

type Tab = "vendor" | "staff";

const SERIF: React.CSSProperties = { fontFamily: "'Playfair Display', serif" };

const TABS: { id: Tab; label: string }[] = [
  { id: "vendor", label: "Vendor" },
  { id: "staff", label: "SML staff" },
];

/**
 * The sign-in card on the home page. Vendors sign in with their vendor code (or
 * email) and password; SML staff with an emailed code (or Microsoft, when single
 * sign-on is on). Someone already signed in gets a way back into the app.
 */
export function SignInCard({
  identifier,
  activated,
  initialTab = "vendor",
}: {
  identifier?: string;
  activated?: boolean;
  initialTab?: Tab;
}) {
  const { user, isAuthenticated, logout } = useAuth();
  const [tab, setTab] = useState<Tab>(initialTab);
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ vendor: null, staff: null });

  if (isAuthenticated && user) {
    const name = user.vendor?.vendorCode ?? user.fullName ?? user.email;
    return (
      <div className="card p-7">
        <h2 className="text-[1.75rem] leading-tight font-medium" style={SERIF}>Welcome back</h2>
        <p className="mt-2 text-sm text-white/60">
          You are signed in as <span className="font-medium text-white">{name}</span>.
        </p>
        <Link to={homeOf(user)} className="btn-primary mt-6 w-full">
          Open crossrental
          <ArrowRight className="size-4" aria-hidden />
        </Link>
        <button type="button" onClick={logout} className="mt-3 w-full text-center text-sm text-white/50 hover:text-white">
          Sign out
        </button>
      </div>
    );
  }

  // Arrow keys move between the two tabs, as in any tab list.
  function onTabKey(event: React.KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next: Tab = tab === "vendor" ? "staff" : "vendor";
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="card p-7">
      <h2 className="text-[1.75rem] leading-tight font-medium" style={SERIF}>Sign in</h2>

      <div
        role="tablist"
        aria-label="Who is signing in"
        className="relative mt-5 grid grid-cols-2 rounded-full border border-white/10 bg-white/[0.03] p-1"
      >
        {/* The pill slides to the chosen tab; the form below swaps at once. */}
        <span
          aria-hidden
          className={cn(
            "absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-full bg-white/10 transition-transform duration-250 ease-[cubic-bezier(0.2,0,0,1)]",
            tab === "staff" && "translate-x-full",
          )}
        />
        {TABS.map((item) => (
          <button
            key={item.id}
            ref={(node) => {
              tabRefs.current[item.id] = node;
            }}
            type="button"
            role="tab"
            id={`sign-in-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`sign-in-panel-${item.id}`}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => setTab(item.id)}
            onKeyDown={onTabKey}
            className={cn(
              "relative rounded-full py-2 text-sm font-medium transition-colors duration-150",
              tab === item.id ? "text-white" : "text-white/50 hover:text-white/80",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Both stay mounted, so switching tabs keeps what was typed. */}
      <div role="tabpanel" id="sign-in-panel-vendor" aria-labelledby="sign-in-tab-vendor" hidden={tab !== "vendor"} className="mt-5">
        <VendorSignIn identifier={identifier} activated={activated} />
      </div>
      <div role="tabpanel" id="sign-in-panel-staff" aria-labelledby="sign-in-tab-staff" hidden={tab !== "staff"} className="mt-5">
        <StaffSignIn />
      </div>
    </div>
  );
}

/**
 * Vendor code (VN-000001) or email, and password.
 *
 * The backend returns the same generic error for an unknown account and a wrong
 * password, so this form must not try to tell them apart either. The codes that
 * are safe to show (NOT_ACTIVATED, ACCOUNT_LOCKED) tell the vendor what to do.
 */
function VendorSignIn({ identifier: initialIdentifier, activated }: { identifier?: string; activated?: boolean }) {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [identifier, setIdentifier] = useState(initialIdentifier ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(
    activated ? "This account is already activated. Sign in with your vendor code and password." : null,
  );
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const user = await login(identifier.trim(), password);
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
    const name = identifier.trim();
    setError(null);
    setNotice(null);
    if (!name) {
      await navigate({ to: "/auth/reset-password" });
      return;
    }
    try {
      await api("/auth/forgot-password", { method: "POST", body: { identifier: name }, anonymous: true });
    } catch {
      // Whatever happened, the next screen says the same thing: nothing here may
      // reveal whether the account exists.
    }
    await navigate({ to: "/auth/reset-password", search: { identifier: name } });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {error ? <Alert>{error}</Alert> : null}
      {notice ? <Alert tone="info">{notice}</Alert> : null}

      <div>
        <label className="field-label" htmlFor="sign-in-identifier">
          Vendor code or email
        </label>
        <input
          id="sign-in-identifier"
          name="username"
          type="text"
          autoCapitalize="none"
          spellCheck={false}
          autoComplete="username"
          placeholder="VN-000001"
          required
          className="field-input"
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
        />
      </div>

      <div>
        <label className="field-label" htmlFor="sign-in-password">
          Password
        </label>
        <input
          id="sign-in-password"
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
        onClick={() => void onForgotPassword()}
        className="w-full text-center text-sm text-[#FF6A33] hover:text-[#FF8A5C] disabled:text-white/30"
        disabled={submitting}
      >
        Forgot your password?
      </button>
      <p className="text-center text-xs text-white/40">New vendors join by invitation from the SML team.</p>
    </form>
  );
}

type StaffStage = "email" | "code";

/**
 * SML staff: work email, then a 6-digit emailed code. The backend alone decides
 * whether the address is an internal account and answers the same either way,
 * so the "check your inbox" line is shown regardless.
 */
function StaffSignIn() {
  const { loginWithOtp } = useAuth();
  const navigate = useNavigate();

  const [stage, setStage] = useState<StaffStage>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [ssoError, setSsoError] = useState<string | null>(null);
  const [ssoStarting, setSsoStarting] = useState(false);

  const sso = useQuery({ queryKey: ["sso-status"], queryFn: loadSsoStatus, staleTime: 5 * 60 * 1000 });

  async function onSso() {
    setSsoError(null);
    setSsoStarting(true);
    try {
      window.location.assign(await startSso());
    } catch (cause) {
      setSsoError(cause instanceof ApiError ? cause.message : "Single sign-on is unavailable right now.");
      setSsoStarting(false);
    }
  }

  async function onRequestCode(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api<{ message: string; devCode?: string }>("/auth/otp/request", {
        method: "POST",
        body: { email },
        anonymous: true,
      });
      setMessage(res.message);
      setDevCode(res.devCode ?? null);
      setStage("code");
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function onVerify(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const user = await loginWithOtp(email, code);
      await navigate({ to: ROLE_HOME[user.role] });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      {sso.data?.enabled ? (
        <>
          <button type="button" className="btn-secondary w-full" disabled={ssoStarting} onClick={() => void onSso()}>
            {ssoStarting ? <Spinner /> : null}
            Sign in with Microsoft
          </button>
          <div className="my-4 flex items-center gap-3 text-xs tracking-wide text-white/40 uppercase">
            <span className="h-px flex-1 bg-white/10" />
            or
            <span className="h-px flex-1 bg-white/10" />
          </div>
          {ssoError ? (
            <div className="mb-4">
              <Alert>{ssoError}</Alert>
            </div>
          ) : null}
        </>
      ) : null}

      {stage === "email" ? (
        <form onSubmit={onRequestCode} className="space-y-4" noValidate>
          {error ? <Alert>{error}</Alert> : null}
          <div>
            <label className="field-label" htmlFor="otp-email">
              Work email
            </label>
            <input
              id="otp-email"
              type="email"
              autoComplete="username"
              required
              className="field-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <p className="mt-1.5 text-xs text-white/40">We will email you a one-time sign-in code.</p>
          </div>
          <button type="submit" className="btn-primary w-full" disabled={submitting}>
            {submitting ? <Spinner /> : null}
            Send code
          </button>
        </form>
      ) : (
        <form onSubmit={onVerify} className="space-y-4" noValidate>
          {error ? <Alert>{error}</Alert> : null}
          {message ? <Alert tone="info">{message}</Alert> : null}

          <div>
            <label className="field-label" htmlFor="otp-email-locked">
              Work email
            </label>
            <input id="otp-email-locked" type="email" className="field-input" value={email} readOnly disabled />
            {devCode ? (
              <p className="mt-1.5 text-xs text-white/50">
                UAT sign-in code:{" "}
                <span className="font-mono font-semibold tracking-[0.2em] text-white">{devCode}</span>
              </p>
            ) : null}
          </div>

          <div>
            <label className="field-label" htmlFor="otp-code">
              Sign-in code
            </label>
            <input
              id="otp-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              className="field-input text-center text-lg tracking-[0.3em]"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
            <p className="mt-1.5 text-xs text-white/40">Valid for 10 minutes.</p>
          </div>

          <button type="submit" className="btn-primary w-full" disabled={submitting || code.length !== 6}>
            {submitting ? <Spinner /> : null}
            Verify and sign in
          </button>

          <button
            type="button"
            onClick={() => {
              setStage("email");
              setCode("");
              setDevCode(null);
              setError(null);
              setMessage(null);
            }}
            className="w-full text-center text-sm text-white/50 hover:text-white"
          >
            Use a different email
          </button>
        </form>
      )}
    </div>
  );
}
