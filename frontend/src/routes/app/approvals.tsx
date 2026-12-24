import { toast } from "sonner";
import { mobileDigits } from "@/lib/onboardingRules";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Inbox, Search, UserPlus, X } from "lucide-react";
import { inviteVendor, listVendors, type QueueVendor } from "@/lib/onboarding";
import { Alert } from "@/components/ui/alert";
import { ApiError } from "@/lib/api";
import { Dialog } from "@/components/ui/dialog";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { cn } from "@/lib/cn";
import { onboardingLabel, ONBOARDING_STATUS_LABELS as STATUS } from "@/lib/onboardingStatus";
import { BulkInviteUpload } from "@/components/vendor-bulk-invite";
import { InviteCredentials, type InviteOutcome } from "@/components/invite-credentials";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";

/**
 * Vendor approval queue (brief 7.3).
 *
 * Sales can search registrations and send invitations; only an admin sees the
 * resend control and the Review action that leads to a decision. The backend
 * still owns that boundary — hiding a control is only a courtesy.
 */

const STATUS_TABS = [
  { value: "SUBMITTED", label: STATUS.SUBMITTED!, dot: "bg-amber-400" },
  { value: "CORRECTION_REQUESTED", label: STATUS.CORRECTION_REQUESTED!, dot: "bg-sky-400" },
  { value: "DRAFT", label: STATUS.DRAFT!, dot: "bg-neutral-500" },
  { value: "APPROVED", label: "Approved", dot: "bg-emerald-400" },
  { value: "REJECTED", label: STATUS.REJECTED!, dot: "bg-red-400" },
  { value: "ALL", label: "All", dot: "bg-transparent" },
] as const;

type StatusTab = (typeof STATUS_TABS)[number]["value"];

const TH = "px-3 py-2.5 text-left text-[12px] font-semibold tracking-[0.08em] text-slate-500 uppercase whitespace-nowrap";
const TD = "px-3 py-3.5 whitespace-nowrap text-neutral-300";

export function ApprovalQueuePage() {
  const { theme } = useTheme();

  // Open on "All": the review queue can be empty while approved vendors exist,
  // and a empty default tile would hide them behind a click.
  const [status, setStatus] = useState<StatusTab>("ALL");
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);

  const queue = useQuery({
    queryKey: ["vendors", "queue", status, search],
    queryFn: () => listVendors(status, search),
  });

  // A short debounce keeps typing smooth while still using the server search.
  useEffect(() => {
    if (searchInput.trim() === search) return;
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [searchInput, search]);

  const clearSearch = () => {
    setSearchInput("");
    setSearch("");
  };

  const vendors = queue.data?.vendors ?? [];
  const counts = queue.data?.counts;

  return (
    <div className={enquiryPageClass(theme, "enq-detail")}>
      {/* ---------------------------------------------------- header */}
      <header className="pb-5">
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <PageBackButton className="text-neutral-400 hover:text-white" />
          <div className="flex flex-wrap items-center gap-2">
            <BulkInviteUpload triggerClassName="!w-auto !py-1.5 !text-[14px]" />
            <button type="button" className="btn-primary !py-1.5 !text-[14px]" onClick={() => setInviteOpen(true)}>
              <UserPlus className="size-4" aria-hidden />
              Invite vendor
            </button>
          </div>
        </div>
        <div className="mt-3">
          <p className="font-mono text-[14px] tracking-[0.12em] text-slate-500 uppercase">Vendors</p>
          <h1 className="enq-serif mt-1 text-[32px] leading-tight font-semibold text-white">Vendors</h1>
        </div>
      </header>

      <div className="w-full space-y-5">
        {/* ---------------------------------------------------- status filter */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" role="group" aria-label="Filter by registration status">
          {STATUS_TABS.map((tab) => {
            const active = status === tab.value;
            const count =
              tab.value === "ALL"
                ? counts
                  ? STATUS_TABS.reduce((sum, other) => sum + (other.value === "ALL" ? 0 : (counts[other.value] ?? 0)), 0)
                  : undefined
                : counts?.[tab.value];
            return (
              <button
                key={tab.value}
                type="button"
                aria-pressed={active}
                onClick={() => setStatus(tab.value)}
                className={cn(
                  "enq-card rounded-xl border px-4 py-3 text-left transition-[color,background-color,border-color,scale] duration-150 ease-out-strong active:scale-[0.97] [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500",
                  active ? "border-accent-500/70 bg-ink-800/60" : "border-transparent hover:bg-ink-800/40",
                )}
              >
                <span className="flex items-center gap-2 text-[13px] text-slate-500">
                  {tab.value === "ALL" ? null : <span className={cn("size-2 rounded-full", tab.dot)} aria-hidden />}
                  {tab.label}
                </span>
                <span className="enq-value mt-1 block text-[28px] leading-none font-semibold text-white tabular-nums">{count ?? "–"}</span>
              </button>
            );
          })}
        </div>

        {/* ---------------------------------------------------- toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[15px] text-neutral-300" aria-live="polite">
            <span className="font-medium text-white">{status === "ALL" ? "All registrations" : STATUS_TABS.find((tab) => tab.value === status)?.label}</span>
            {queue.data ? <span className="text-slate-500"> · {vendors.length}</span> : null}
          </p>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <div className="relative w-full sm:w-[300px]">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-500" aria-hidden />
              <input
                type="search"
                aria-label="Search registrations"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Company, email, PAN or vendor code"
                className="field-input h-9 w-full py-0 pr-9 pl-9 text-base sm:text-[14px]"
              />
              {searchInput ? (
                <button
                  type="button"
                  onClick={clearSearch}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-slate-500 transition-colors hover:text-white"
                >
                  <X className="size-4" aria-hidden />
                </button>
              ) : null}
            </div>
          </div>
        </div>

        {/* ---------------------------------------------------- list */}
        <section className="enq-card overflow-hidden">
          {queue.isLoading ? (
            <ul className="divide-y divide-ink-800" aria-busy="true" aria-label="Loading vendors">
              {[0, 1, 2, 3, 4].map((index) => (
                <li key={index} className="flex animate-pulse items-center gap-4 px-5 py-4 motion-reduce:animate-none sm:px-6">
                  <div className="size-10 rounded-full bg-ink-800" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3 w-48 rounded bg-ink-800" />
                    <div className="h-3 w-32 rounded bg-ink-800" />
                  </div>
                  <div className="h-5 w-24 rounded-full bg-ink-800" />
                </li>
              ))}
            </ul>
          ) : queue.error ? (
            <div className="mx-auto max-w-xl p-6">
              <Alert tone="error" title="Could not load the queue">
                {(queue.error as Error).message}
              </Alert>
              <button type="button" onClick={() => void queue.refetch()} className="btn-secondary mt-3 !py-1.5 !text-[14px]">
                Retry
              </button>
            </div>
          ) : vendors.length === 0 ? (
            <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-16 text-center">
              <span className="grid size-12 place-items-center rounded-full bg-ink-800 text-slate-500">
                <Inbox className="size-6" strokeWidth={1.5} aria-hidden />
              </span>
              <p className="mt-4 text-[15px] font-medium text-white">
                {search ? "No registrations match this search" : EMPTY_TITLES[status]}
              </p>
              <p className="mt-1 text-[14px] leading-relaxed text-slate-500">
                {search ? "Try a company name, email, PAN or vendor code." : EMPTY_BODIES[status]}
              </p>
              {search ? (
                <button type="button" onClick={clearSearch} className="btn-secondary mt-5 !py-1.5 !text-[14px]">
                  Clear search
                </button>
              ) : status === "ALL" ? (
                <button type="button" onClick={() => setInviteOpen(true)} className="btn-primary mt-5 !py-1.5 !text-[14px]">
                  <UserPlus className="size-4" aria-hidden />
                  Invite vendor
                </button>
              ) : null}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[14px]">
                <caption className="sr-only">Vendor registrations in the selected status.</caption>
                <thead className="border-b border-ink-800">
                  <tr>
                    <th scope="col" className={cn(TH, "pl-5 sm:pl-6")}>Vendor</th>
                    <th scope="col" className={cn(TH, "hidden md:table-cell")}>Primary contact</th>
                    <th scope="col" className={cn(TH, "hidden md:table-cell")}>Location</th>
                    <th scope="col" className={cn(TH, "hidden text-right sm:table-cell")}>Docs</th>
                    <th scope="col" className={cn(TH, "hidden text-right sm:table-cell")}>Fleet</th>
                    <th scope="col" className={cn(TH, "hidden lg:table-cell")}>Admin remarks</th>
                    <th scope="col" className={cn(TH, "pr-5 sm:pr-6")}>Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-800">
                  {vendors.map((vendor) => (
                    <QueueRow key={vendor.id} vendor={vendor} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <InviteVendorDialog open={inviteOpen} onClose={() => setInviteOpen(false)} />
    </div>
  );
}

function QueueRow({ vendor }: { vendor: QueueVendor }) {
  const navigate = useNavigate();
  const primary = vendor.contacts[0];
  const invitedOnly = vendor.invitedOnly === true;
  const open = () => {
    if (!invitedOnly) void navigate({ to: "/app/vendors/$vendorId", params: { vendorId: vendor.id } });
  };
  const needsReview = vendor.onboardingStatus === "SUBMITTED";
  // Invited: the login from the invitation is not activated yet (shown instead of "Pending with vendor").
  const invited = vendor.invited === true && !invitedOnly;
  const inviteExpired = invited && vendor.inviteExpiresAt ? new Date(vendor.inviteExpiresAt).getTime() < Date.now() : false;

  return (
    // The name is the real link (keyboard and screen readers); the row click is a mouse shortcut.
    <tr
      className={cn(
        "group transition-colors hover:bg-ink-800/40",
        invitedOnly ? "cursor-default" : "cursor-pointer",
        needsReview && "bg-amber-400/[0.04]",
      )}
      onClick={open}
    >
      <td className="py-3.5 pr-3 pl-5 sm:pl-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-ink-800 text-[13px] font-semibold text-neutral-300">
            {initials(vendor.name ?? "?")}
          </span>
          <div className="min-w-0">
            {invitedOnly ? (
              <span className="block max-w-[160px] truncate font-medium text-white sm:max-w-[280px]">
                {vendor.name ?? "Name pending"}
              </span>
            ) : (
              <Link
                to="/app/vendors/$vendorId"
                params={{ vendorId: vendor.id }}
                onClick={(event) => event.stopPropagation()}
                className="block max-w-[160px] truncate font-medium sm:max-w-[280px] text-white group-hover:text-accent-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
              >
                {vendor.name ?? "Name pending"}
              </Link>
            )}
            <p className="max-w-[160px] truncate text-[13px] text-slate-500 sm:max-w-[280px]">
              {[vendor.vendorCode, primary?.email ?? vendor.email].filter(Boolean).join(" · ") || "No email yet"}
            </p>
          </div>
        </div>
      </td>
      <td className={cn(TD, "hidden md:table-cell")}>
        <span className="block max-w-[200px] truncate">{primary?.name ?? "—"}</span>
        <span className="block text-[13px] text-slate-500 tabular-nums">{primary?.mobile ?? "—"}</span>
      </td>
      <td className={cn(TD, "hidden md:table-cell")}>{[vendor.city, vendor.stateCode].filter(Boolean).join(", ") || "—"}</td>
      <td className={cn(TD, "hidden text-right tabular-nums sm:table-cell")}>{vendor.documents.length}</td>
      <td className={cn(TD, "hidden text-right tabular-nums sm:table-cell")}>{vendor.totalFleetSize || "—"}</td>
      <td className="hidden px-3 py-3.5 text-[14px] lg:table-cell">
        <span className="block max-w-[260px] truncate text-neutral-400" title={vendor.adminRemarks ?? undefined}>
          {invitedOnly
            ? "Old invitation link, no longer works · invite again"
            : invited
              ? inviteExpired
                ? "Activation link expired · resend from the vendor's page"
                : "Not activated yet"
              : vendor.adminRemarks || "—"}
        </span>
      </td>
      <td className="py-3.5 pr-5 pl-3 whitespace-nowrap sm:pr-6">
        {invited || invitedOnly ? (
          <StatusPill tone="neutral">{inviteExpired || invitedOnly ? "Invited · link expired" : "Invited"}</StatusPill>
        ) : (
          <StatusPill tone={onboardingTone(vendor.onboardingStatus)}>{onboardingLabel(vendor.onboardingStatus)}</StatusPill>
        )}
      </td>
    </tr>
  );
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

const EMPTY_BODIES: Record<StatusTab, string> = {
  SUBMITTED: "Registrations appear here once a vendor submits.",
  CORRECTION_REQUESTED: "Registrations you send back for correction appear here.",
  REJECTED: "Rejected registrations appear here.",
  APPROVED: "Approved vendors appear here.",
  DRAFT: "Registrations sent to a vendor that the vendor has not yet submitted appear here.",
  ALL: "Invite a vendor to start a registration.",
};

const EMPTY_TITLES: Record<StatusTab, string> = {
  SUBMITTED: "Nothing under review",
  CORRECTION_REQUESTED: "Nothing needs correction",
  REJECTED: "No rejected registrations",
  APPROVED: "No approved vendors yet",
  DRAFT: "Nothing pending with vendors",
  ALL: "No registrations yet",
};

function onboardingTone(status: string): StatusPillTone {
  switch (status) {
    case "SUBMITTED":
      return "amber";
    case "CORRECTION_REQUESTED":
      return "blue";
    case "APPROVED":
      return "emerald";
    case "REJECTED":
      return "red";
    default:
      return "neutral";
  }
}

/**
 * Invites a vendor: the backend creates the vendor with its code and a login
 * with a temporary password, and emails both with an activation link. If the
 * email does not go out, those details are shown here once to pass on; in a
 * testing environment they are shown even when it did go out.
 */
function InviteVendorDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [contactNumber, setContactNumber] = useState("");
  const [outcome, setOutcome] = useState<{ result: InviteOutcome; email: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const queryClient = useQueryClient();

  const invite = useMutation({
    mutationFn: () => {
      setFieldErrors({});
      return inviteVendor({
        name: name.trim(),
        email: email.trim(),
        contactNumber: contactNumber.trim(),
      });
    },
    onSuccess: (result) => {
      // The new vendor appears under "Pending with vendor" straight away.
      void queryClient.invalidateQueries({ queryKey: ["vendors"] });
      setOutcome({ result, email: email.trim() });
      setName("");
      setEmail("");
      setContactNumber("");
    },
    onError: (error) => {
      // A message about one box goes under that box; anything else stays a toast.
      const named = error instanceof ApiError ? error.details.filter((detail) => detail.path) : [];
      if (named.length > 0) {
        setFieldErrors(Object.fromEntries(named.map((detail) => [detail.path as string, detail.message])));
        return;
      }
      toast.error("The invitation was not sent", { description: error.message, duration: Infinity });
    },
  });

  const close = () => {
    setOutcome(null);
    setFieldErrors({});
    invite.reset();
    onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title="Invite a vendor"
      description="They receive their vendor code, a temporary password and an activation link by email."
      className="sm:max-w-[480px]"
    >
      <form
        className="space-y-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          // Blank boxes get the app's own message under them, not the browser's popup.
          const missing: Record<string, string> = {};
          if (!name.trim()) missing["name"] = "Enter the vendor's registered company name";
          if (!email.trim()) missing["email"] = "Enter the vendor's email address";
          if (!contactNumber.trim()) missing["contactNumber"] = "Enter a 10-digit mobile number";
          if (Object.keys(missing).length > 0) {
            setFieldErrors(missing);
            const first = missing["name"] ? "invite-name" : missing["email"] ? "invite-email" : "invite-contact-number";
            document.getElementById(first)?.focus();
            return;
          }
          invite.mutate();
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor="invite-name" className="enq-label">
            Vendor name
          </label>
          <input
            id="invite-name"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setFieldErrors(({ name: _cleared, ...rest }) => rest);
            }}
            aria-invalid={Boolean(fieldErrors["name"])}
            aria-describedby={fieldErrors["name"] ? "invite-name-error" : undefined}
            placeholder="Registered company name"
            className="field-input h-9 px-2 text-base sm:text-[14px]"
            minLength={2}
            required
          />
          {fieldErrors["name"] ? (
            <p id="invite-name-error" className="text-[13px] leading-5 text-red-600">
              {fieldErrors["name"]}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="invite-email" className="enq-label">
            Email address
          </label>
          <input
            id="invite-email"
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setFieldErrors(({ email: _cleared, ...rest }) => rest);
            }}
            aria-invalid={Boolean(fieldErrors["email"])}
            aria-describedby={fieldErrors["email"] ? "invite-email-error" : undefined}
            placeholder="vendor@example.com"
            className="field-input h-9 px-2 text-base sm:text-[14px]"
            required
          />
          {fieldErrors["email"] ? (
            <p id="invite-email-error" className="text-[13px] leading-5 text-red-600">
              {fieldErrors["email"]}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="invite-contact-number" className="enq-label">
            Contact number
          </label>
          <input
            id="invite-contact-number"
            type="tel"
            value={contactNumber}
            onChange={(event) => {
              setContactNumber(mobileDigits(event.target.value));
              setFieldErrors(({ contactNumber: _cleared, ...rest }) => rest);
            }}
            aria-invalid={Boolean(fieldErrors["contactNumber"])}
            aria-describedby={fieldErrors["contactNumber"] ? "invite-contact-number-error" : undefined}
            placeholder="9876543210"
            inputMode="numeric"
            className="field-input h-9 px-2 text-base sm:text-[14px]"
            required
          />
          {fieldErrors["contactNumber"] ? (
            <p id="invite-contact-number-error" className="text-[13px] leading-5 text-red-600">
              {fieldErrors["contactNumber"]}
            </p>
          ) : null}
          <p className="text-[13px] leading-5 text-slate-500">
            A 10-digit mobile number. +91 or a leading 0 is removed.
          </p>
        </div>

        <button
          type="submit"
          className="btn-primary w-full !py-2 !text-[14px]"
          disabled={invite.isPending}
        >
          {invite.isPending ? <Spinner /> : null}
          Send invitation
        </button>
      </form>

      {outcome ? (
        <div className="pt-4">
          <InviteCredentials outcome={outcome.result} email={outcome.email} />
        </div>
      ) : null}
    </Dialog>
  );
}
