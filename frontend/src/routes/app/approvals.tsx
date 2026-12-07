import { toast } from "sonner";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Copy, Inbox, Search, Send, UserPlus, X } from "lucide-react";
import { inviteVendor, listVendors, resendActivation, type QueueVendor } from "@/lib/onboarding";
import { Alert } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { Tabs } from "@/components/ui/tabs";
import { cn } from "@/lib/cn";
import { BulkInviteUpload } from "@/components/vendor-bulk-invite";
import { useAuth } from "@/lib/auth";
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
  { value: "SUBMITTED", label: "Awaiting review" },
  { value: "CORRECTION_REQUESTED", label: "Sent back" },
  { value: "REJECTED", label: "Rejected" },
  { value: "APPROVED", label: "Approved" },
  { value: "DRAFT", label: "In progress" },
  { value: "ALL", label: "All" },
] as const;

type StatusTab = (typeof STATUS_TABS)[number]["value"];

const TH = "px-3 py-2.5 text-left text-[12px] font-semibold tracking-[0.08em] text-slate-500 uppercase whitespace-nowrap";
const TD = "px-3 py-3 whitespace-nowrap text-neutral-300";

export function ApprovalQueuePage() {
  const { theme } = useTheme();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin_user";

  const [status, setStatus] = useState<StatusTab>("SUBMITTED");
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);

  const queryClient = useQueryClient();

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

  const resend = useMutation({
    mutationFn: (vendorId: string) => resendActivation(vendorId),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["vendors"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      if (result.sent) toast.success("A fresh activation link has been emailed.");
      else toast.error("The activation email did not send.");
    },
  });

  const clearSearch = () => {
    setSearchInput("");
    setSearch("");
  };

  const vendors = queue.data?.vendors ?? [];
  const counts = queue.data?.counts;
  const awaiting = counts?.["SUBMITTED"] ?? 0;

  return (
    <div className={enquiryPageClass(theme, "enq-detail")}>
      {/* ---------------------------------------------------- header */}
      <header className="pb-4">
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
        <div className="mt-3 flex w-full flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className="font-mono text-[14px] tracking-[0.12em] text-slate-500 uppercase">Vendors</p>
            <h1 className="enq-serif mt-1 text-[32px] leading-tight font-semibold text-white">Vendor approvals</h1>
            <p className="mt-1.5 text-[16px] text-slate-500">Invitations, registrations and decisions in one place.</p>
          </div>
          {counts ? (
            <p className="text-[15px] text-slate-500">
              <span className="enq-value text-[22px] font-semibold tabular-nums">{awaiting}</span>{" "}
              {awaiting === 1 ? "registration awaits" : "registrations await"} review
            </p>
          ) : null}
        </div>
      </header>

      <div className="w-full space-y-4">
        {/* ---------------------------------------------------- tabs + search */}
        <div className="sticky top-[49px] z-20 -mx-1 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 bg-ink-950/95 px-1 backdrop-blur">
          <Tabs
            value={status}
            onChange={setStatus}
            label="Registration status"
            idPrefix="queue-tab"
            className="min-w-0 flex-1"
            tabs={STATUS_TABS.map((tab) => ({
              value: tab.value,
              label: tab.label,
              count: tab.value === "ALL" ? undefined : counts?.[tab.value],
            }))}
          />
          <div className="relative mb-1.5 w-full sm:w-[320px]">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-500" aria-hidden />
            <input
              type="search"
              aria-label="Search registrations"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Company, email, PAN or vendor code"
              className="field-input h-9 w-full py-0 pr-9 pl-9 text-[14px]"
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

        {/* ---------------------------------------------------- list */}
        <section className="enq-card overflow-hidden" role="tabpanel" id={`queue-tab-panel-${status}`} aria-labelledby={`queue-tab-${status}`}>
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
                {search ? "Try a company name, email, PAN or vendor code." : "Invite a vendor to start a registration."}
              </p>
              {search ? (
                <button type="button" onClick={clearSearch} className="btn-secondary mt-5 !py-1.5 !text-[14px]">
                  Clear search
                </button>
              ) : (
                <button type="button" onClick={() => setInviteOpen(true)} className="btn-primary mt-5 !py-1.5 !text-[14px]">
                  <UserPlus className="size-4" aria-hidden />
                  Invite vendor
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[14px]">
                <caption className="sr-only">Vendor registrations in the selected status.</caption>
                <thead className="border-b border-ink-800">
                  <tr>
                    <th scope="col" className={cn(TH, "pl-5 sm:pl-6")}>Vendor</th>
                    <th scope="col" className={TH}>Location</th>
                    <th scope="col" className={TH}>PAN</th>
                    <th scope="col" className={TH}>GSTIN</th>
                    <th scope="col" className={TH}>Vendor code</th>
                    <th scope="col" className={cn(TH, "text-right")}>Documents</th>
                    <th scope="col" className={TH}>Updated</th>
                    <th scope="col" className={TH}>Status</th>
                    <th scope="col" className={cn(TH, "pr-5 sm:pr-6")}>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-800">
                  {vendors.map((vendor) => (
                    <QueueRow
                      key={vendor.id}
                      vendor={vendor}
                      isAdmin={isAdmin}
                      onResend={() => resend.mutate(vendor.id)}
                      resending={resend.isPending && resend.variables === vendor.id}
                    />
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

function QueueRow({
  vendor,
  isAdmin,
  onResend,
  resending,
}: {
  vendor: QueueVendor;
  isAdmin: boolean;
  onResend: () => void;
  resending: boolean;
}) {
  const navigate = useNavigate();
  const primary = vendor.contacts[0];
  const open = () => void navigate({ to: "/app/vendors/$vendorId", params: { vendorId: vendor.id } });

  return (
    // The name is the real link (keyboard and screen readers); the row click is a mouse shortcut.
    <tr className="group cursor-pointer transition-colors hover:bg-ink-800/40" onClick={open}>
      <td className="py-3 pr-3 pl-5 sm:pl-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-ink-800 text-[12px] font-semibold text-neutral-300">
            {initials(vendor.name ?? "?")}
          </span>
          <div className="min-w-0">
            <Link
              to="/app/vendors/$vendorId"
              params={{ vendorId: vendor.id }}
              onClick={(event) => event.stopPropagation()}
              className="block max-w-[280px] truncate font-medium text-white group-hover:text-accent-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
            >
              {vendor.name ?? "Name pending"}
            </Link>
            <p className="max-w-[280px] truncate text-[13px] text-slate-500">{primary?.email ?? vendor.email ?? "No email yet"}</p>
          </div>
        </div>
      </td>
      <td className={TD}>{[vendor.city, vendor.stateCode].filter(Boolean).join(", ") || "—"}</td>
      <td className={cn(TD, "font-mono text-[13px] tabular-nums")}>{vendor.pan ?? "—"}</td>
      <td className={cn(TD, "font-mono text-[13px] tabular-nums")}>{vendor.gstn ?? "—"}</td>
      <td className={cn(TD, "font-mono text-[13px] tabular-nums")}>{vendor.sapVendorCode ?? "—"}</td>
      <td className={cn(TD, "text-right tabular-nums")}>{vendor.documents.length}</td>
      <td className={TD}>{shortDate(vendor.updatedAt)}</td>
      <td className="px-3 py-3 whitespace-nowrap">
        <StatusPill tone={onboardingTone(vendor.onboardingStatus)}>{onboardingLabel(vendor.onboardingStatus)}</StatusPill>
      </td>
      <td className="py-3 pr-5 pl-3 sm:pr-6">
        <div className="flex items-center justify-end gap-1">
          {isAdmin && vendor.onboardingStatus === "APPROVED" ? (
            <button
              type="button"
              className="rounded-md p-1.5 text-neutral-400 transition-colors hover:bg-ink-800 hover:text-white disabled:opacity-50"
              onClick={(event) => {
                event.stopPropagation();
                onResend();
              }}
              disabled={resending}
              title="Resend activation link"
              aria-label={`Resend activation link to ${vendor.name ?? "this vendor"}`}
            >
              {resending ? <Spinner /> : <Send className="size-4" aria-hidden />}
            </button>
          ) : null}
          <ChevronRight className="size-4 text-slate-600 transition-colors group-hover:text-neutral-300" aria-hidden />
        </div>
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

const EMPTY_TITLES: Record<StatusTab, string> = {
  SUBMITTED: "Nothing awaiting review",
  CORRECTION_REQUESTED: "Nothing sent back",
  REJECTED: "No rejected registrations",
  APPROVED: "No approved vendors yet",
  DRAFT: "No registrations in progress",
  ALL: "No registrations yet",
};

function onboardingLabel(status: string): string {
  switch (status) {
    case "DRAFT":
      return "In progress";
    case "SUBMITTED":
      return "Awaiting review";
    case "CORRECTION_REQUESTED":
      return "Correction requested";
    case "APPROVED":
      return "Approved";
    case "REJECTED":
      return "Rejected";
    case "SUSPENDED":
      return "Suspended";
    default:
      return status.replaceAll("_", " ").toLowerCase();
  }
}

function onboardingTone(status: string): StatusPillTone {
  switch (status) {
    case "SUBMITTED":
      return "amber";
    case "CORRECTION_REQUESTED":
      return "blue";
    case "APPROVED":
      return "emerald";
    case "REJECTED":
    case "SUSPENDED":
      return "red";
    default:
      return "neutral";
  }
}

function shortDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/**
 * Sends a registration invitation.
 *
 * The returned link is shown so the sender can pass it on by another channel if
 * the email does not arrive. The backend never stores the token in clear, so it
 * cannot be shown again later — a second invitation is the only way to get a
 * new one.
 */
function InviteVendorDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [contactNumber, setContactNumber] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [emailSent, setEmailSent] = useState(true);
  const [copied, setCopied] = useState(false);

  const invite = useMutation({
    mutationFn: () =>
      inviteVendor({
        name: name.trim(),
        email: email.trim(),
        contactNumber: contactNumber.trim(),
      }),
    onSuccess: (result) => {
      // Matches the link the backend emails, so a pasted copy behaves identically.
      setLink(`${window.location.origin}/onboarding/start?token=${encodeURIComponent(result.token)}`);
      setEmailSent(result.emailSent);
      setCopied(false);
      setName("");
      setEmail("");
      setContactNumber("");
    },
  });

  const complete = name.trim().length >= 2 && email.trim() !== "" && contactNumber.trim() !== "";

  const close = () => {
    setLink(null);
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
      description="They receive a registration link by email."
      className="sm:max-w-[480px]"
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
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
            onChange={(event) => setName(event.target.value)}
            placeholder="Registered company name"
            className="field-input h-9 px-2 text-[14px]"
            required
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="invite-email" className="enq-label">
            Email address
          </label>
          <input
            id="invite-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="vendor@example.com"
            className="field-input h-9 px-2 text-[14px]"
            required
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="invite-contact-number" className="enq-label">
            Contact number
          </label>
          <input
            id="invite-contact-number"
            type="tel"
            value={contactNumber}
            onChange={(event) => setContactNumber(event.target.value)}
            placeholder="9876543210"
            className="field-input h-9 px-2 text-[14px]"
            required
          />
          <p className="text-[13px] leading-5 text-slate-500">
            A 10-digit mobile number. +91 or a leading 0 is removed.
          </p>
        </div>

        <button
          type="submit"
          className="btn-primary w-full !py-2 !text-[14px]"
          disabled={invite.isPending || !complete}
        >
          {invite.isPending ? <Spinner /> : null}
          Send invitation
        </button>
      </form>

      {invite.isError ? (
        <div className="pt-4">
          <Alert tone="error" title="The invitation was not sent">
            {(invite.error as Error).message}
          </Alert>
        </div>
      ) : null}

      {link ? (
        <div className="pt-4">
          <Alert
            tone={emailSent ? "success" : "error"}
            title={emailSent ? "Invitation created" : "Invitation created — email not sent"}
          >
            <p className="text-[13px] leading-5">
              {emailSent
                ? "A copy of the link, in case the email does not arrive. It cannot be shown again."
                : "Copy the link below and send it to the vendor directly. It cannot be shown again."}
            </p>
            <div className="mt-2 flex gap-2">
              <input
                readOnly
                value={link}
                onFocus={(event) => event.currentTarget.select()}
                className="field-input h-9 px-2 font-mono text-[13px]"
                aria-label="Registration link"
              />
              <button
                type="button"
                className="btn-secondary shrink-0 !py-1.5 !text-[13px]"
                onClick={() => {
                  void navigator.clipboard?.writeText(link);
                  setCopied(true);
                }}
              >
                <Copy className="size-3.5" aria-hidden />
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </Alert>
        </div>
      ) : null}
    </Dialog>
  );
}
