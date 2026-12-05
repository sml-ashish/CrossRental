import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Copy, Inbox, Search, Send, X } from "lucide-react";
import { inviteVendor, listVendors, resendActivation, type QueueVendor } from "@/lib/onboarding";
import { Alert } from "@/components/ui/alert";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { BulkInviteUpload } from "@/components/vendor-bulk-invite";
import { cn } from "@/lib/cn";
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
  { value: "REJECTED", label: "Rejected" },
  { value: "APPROVED", label: "Approved" },
  { value: "DRAFT", label: "In progress" },
  { value: "ALL", label: "All" },
] as const;

const TH =
  "px-3 py-2.5 text-left text-[13px] font-semibold tracking-[0.08em] text-slate-600 uppercase whitespace-nowrap";

const CELL_CONTROL =
  "rounded-sm transition-colors hover:text-accent-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";

export function ApprovalQueuePage() {
  const { theme } = useTheme();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin_user";

  const [status, setStatus] = useState<string>("SUBMITTED");
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [notice, setNotice] = useState<{
    text: string;
    tone: "success" | "error";
  } | null>(null);

  const queryClient = useQueryClient();

  const queue = useQuery({
    queryKey: ["vendors", "queue", status, search],
    queryFn: () => listVendors(status, search),
  });

  // Search is local to the URL-free queue; a short debounce keeps the field
  // smooth while still using the server's search endpoint.
  useEffect(() => {
    if (searchInput === search) return;
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [searchInput, search]);

  const resend = useMutation({
    mutationFn: (vendorId: string) => resendActivation(vendorId),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["vendors"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      setNotice(
        result.sent
          ? { text: "A fresh activation link has been emailed.", tone: "success" }
          : { text: "The activation email did not send.", tone: "error" },
      );
    },
  });

  const clearSearch = () => {
    setSearchInput("");
    setSearch("");
  };

  const vendors = queue.data?.vendors ?? [];

  return (
    <div
      className={enquiryPageClass(
        theme,
        "flex min-h-[calc(100dvh-var(--app-header-h))] flex-col gap-4 xl:h-[calc(100dvh-var(--app-header-h))] xl:flex-row",
      )}
    >
      <section className="enq-card flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="shrink-0 border-b border-ink-800 bg-ink-900 px-5 pt-4 pb-3 sm:px-6">
          <PageBackButton className="text-slate-400 hover:text-white" />

          <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="enq-serif text-[26px] leading-tight font-semibold text-white">
                Vendor approvals
              </h1>
              <p className="mt-1 text-[14px] text-slate-500">
                Registrations and invitations, in one queue.
              </p>
            </div>
            {queue.data?.counts?.SUBMITTED !== undefined ? (
              <p className="text-[14px] text-slate-500 tabular-nums">
                <span className="enq-value-mono text-[18px] text-white">
                  {queue.data.counts.SUBMITTED}
                </span>{" "}
                awaiting review
              </p>
            ) : null}
          </div>

          <div
            role="tablist"
            aria-label="Vendor status"
            className="-mx-1 mt-4 flex gap-5 overflow-x-auto border-b border-ink-800 px-1"
          >
            {STATUS_TABS.map((tab) => {
              const active = status === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatus(tab.value)}
                  className={cn(
                    "shrink-0 border-b-2 pt-1 pb-2.5 text-[14px] leading-5 whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-500",
                    active
                      ? "-mb-px border-accent-500 text-white"
                      : "border-transparent text-slate-500 hover:text-slate-300",
                  )}
                >
                  {tab.label}
                  {queue.data?.counts?.[tab.value] !== undefined && tab.value !== "ALL" ? (
                    <span
                      className={cn(
                        "ml-1.5 text-[13px] tabular-nums",
                        active ? "text-slate-400" : "text-slate-600",
                      )}
                    >
                      {queue.data.counts[tab.value]}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setSearch(searchInput.trim());
            }}
          >
            <div className="min-w-[240px] flex-1">
              <label htmlFor="vendor-search" className="enq-label">
                Search
              </label>
              <div className="relative mt-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-500"
                  aria-hidden
                />
                <input
                  id="vendor-search"
                  type="search"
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
            <button type="submit" className="btn-secondary !h-9 !py-0 !text-[14px]">
              Search
            </button>
          </form>
        </header>

        {notice ? (
          <div className="px-5 pt-3 sm:px-6">
            <Alert tone={notice.tone} title="Activation">
              {notice.text}
            </Alert>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-auto">
          {queue.isLoading ? (
            <div className="divide-y divide-ink-800" aria-busy="true" aria-label="Loading vendors">
              {[0, 1, 2, 3].map((index) => (
                <div
                  key={index}
                  className="flex animate-pulse items-center gap-8 px-6 py-4 motion-reduce:animate-none"
                >
                  <div className="h-3 w-40 rounded bg-ink-800" />
                  <div className="hidden h-3 w-32 rounded bg-ink-800 md:block" />
                  <div className="h-5 w-24 rounded bg-ink-800" />
                  <div className="ml-auto h-3 w-20 rounded bg-ink-800" />
                </div>
              ))}
            </div>
          ) : queue.error ? (
            <div className="mx-auto max-w-xl p-6">
              <Alert tone="error" title="Could not load the queue">
                {(queue.error as Error).message}
              </Alert>
              <button
                type="button"
                onClick={() => void queue.refetch()}
                className="btn-secondary mt-3 !py-1.5 !text-[14px]"
              >
                Retry
              </button>
            </div>
          ) : vendors.length === 0 ? (
            <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-20 text-center">
              <span className="grid size-12 place-items-center rounded-full bg-ink-800 text-slate-500">
                <Inbox className="size-6" strokeWidth={1.5} aria-hidden />
              </span>
              <p className="mt-4 text-[14px] leading-relaxed text-slate-600">
                {search ? "No registrations match this search." : "Nothing in this view."}
              </p>
              <p className="mt-1 text-[13px] leading-relaxed text-slate-500">
                Registrations appear here as vendors submit them. Send an invitation to start one.
              </p>
              {search ? (
                <button
                  type="button"
                  onClick={clearSearch}
                  className="btn-secondary mt-5 !py-1.5 !text-[14px]"
                >
                  Clear search
                </button>
              ) : null}
            </div>
          ) : (
            <table className="w-full border-collapse text-[15px]">
              <caption className="sr-only">Vendor registrations in the selected status.</caption>
              <thead className="sticky top-0 z-10 border-b border-ink-800 bg-ink-900">
                <tr>
                  <th scope="col" className={cn(TH, "pl-6")}>
                    Vendor
                  </th>
                  <th scope="col" className={TH}>
                    PAN / GSTIN
                  </th>
                  <th scope="col" className={cn(TH, "hidden lg:table-cell")}>
                    Regions
                  </th>
                  <th scope="col" className={TH}>
                    Status
                  </th>
                  <th scope="col" className={TH}>
                    Documents
                  </th>
                  <th scope="col" className={cn(TH, "hidden xl:table-cell")}>
                    Updated
                  </th>
                  <th scope="col" className={cn(TH, "pr-6 text-right")}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-800 bg-ink-900">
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
          )}
        </div>
      </section>

      <aside className="enq-card flex w-full shrink-0 flex-col overflow-hidden xl:w-[320px]">
        <InviteVendorCard />
      </aside>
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
  const primary = vendor.contacts[0];

  return (
    <tr className="fiori-row align-top">
      <td className="py-3.5 pr-3 pl-6 align-top">
        <Link
          to="/app/vendors/$vendorId"
          params={{ vendorId: vendor.id }}
          className={cn(CELL_CONTROL, "font-medium text-white")}
        >
          {vendor.name ?? "Name pending"}
        </Link>
        <p className="enq-value-mono mt-0.5 text-[13px]">
          {primary?.email ?? vendor.email ?? "No email yet"}
        </p>
        {vendor.sapVendorCode ? (
          <p className="enq-label mt-1">{vendor.sapVendorCode}</p>
        ) : null}
      </td>
      <td className="px-3 py-3.5 align-top font-mono text-[14px] text-slate-300 tabular-nums">
        <p>{vendor.pan ?? "—"}</p>
        <p className="mt-0.5 text-[13px] text-slate-500">{vendor.gstn ?? ""}</p>
      </td>
      <td className="hidden px-3 py-3.5 align-top text-[14px] text-slate-500 lg:table-cell">
        {vendor.operatingRegions.join(", ") || "—"}
      </td>
      <td className="px-3 py-3.5 align-top">
        <StatusPill tone={onboardingTone(vendor.onboardingStatus)}>
          {onboardingLabel(vendor.onboardingStatus)}
        </StatusPill>
      </td>
      <td className="px-3 py-3.5 align-top text-[13px] text-slate-500 tabular-nums">
        {vendor.documents.length}/3
      </td>
      <td className="hidden px-3 py-3.5 align-top text-[13px] whitespace-nowrap text-slate-500 xl:table-cell">
        {shortDate(vendor.updatedAt)}
      </td>
      <td className="py-3.5 pr-6 pl-3 align-top whitespace-nowrap">
        <div className="flex flex-wrap items-center justify-end gap-2">
          {isAdmin && vendor.onboardingStatus === "APPROVED" ? (
            <button
              type="button"
              className="btn-secondary !py-1 !text-[13px]"
              onClick={onResend}
              disabled={resending}
              title="Issue a fresh activation link"
            >
              {resending ? <Spinner /> : <Send className="size-3.5" aria-hidden />}
              Resend
            </button>
          ) : null}
          <Link
            to="/app/vendors/$vendorId"
            params={{ vendorId: vendor.id }}
            className="inline-flex items-center gap-1 text-[14px] font-medium text-accent-400 transition-colors hover:text-accent-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
          >
            {isAdmin ? "Review" : "View"}
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        </div>
      </td>
    </tr>
  );
}

function onboardingLabel(status: string): string {
  switch (status) {
    case "DRAFT":
      return "In progress";
    case "SUBMITTED":
      return "Awaiting review";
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
function InviteVendorCard() {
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

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="border-b border-ink-800 bg-ink-900 px-5 py-4">
        <h2 className="enq-serif text-[20px] leading-tight font-semibold text-white">
          Invite a vendor
        </h2>
        <p className="mt-1 text-[13px] text-slate-500">Send a registration link by email.</p>
      </div>

      <form
        className="space-y-4 px-5 py-4"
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
        <div className="px-5 pb-4">
          <Alert tone="error" title="The invitation was not sent">
            {(invite.error as Error).message}
          </Alert>
        </div>
      ) : null}

      {link ? (
        <div className="border-t border-ink-800 px-5 py-4">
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

      <div className="mt-auto border-t border-ink-800 p-5">
        <BulkInviteUpload triggerClassName="w-full !py-2 !text-[14px]" />
      </div>
    </div>
  );
}
