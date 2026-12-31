import { useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { ClipboardList, Eye, PencilLine, RefreshCw, Search, UserPlus } from "lucide-react";
import {
  inviteVendorViaVp,
  loadMyVpInvitedVendors,
  PORTAL_LABELS,
  resendVpInvite,
  type InviteTargetPortal,
  type VpInvitedVendor,
} from "@/lib/vpInvites";
import { ApiError } from "@/lib/api";
import { formatCalendarDate, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/cn";
import { useTheme } from "@/lib/theme";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { PageBackButton } from "@/components/ui/page-back-button";
import { InviteCredentials, type InviteOutcome } from "@/components/invite-credentials";
import { OnboardingPage } from "@/routes/onboarding/start";

const STAGE_TONE: Record<VpInvitedVendor["stage"], BadgeTone> = {
  invited: "amber",
  activated: "blue",
  draft: "blue",
  submitted: "purple",
  correction: "orange",
  approved: "emerald",
  rejected: "red",
};

type TabKey = "progress" | "invites";
type StageGroup = "" | "invited" | "inProgress" | "submitted" | "approved" | "rejected";

const TH =
  "px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] whitespace-nowrap text-slate-500 uppercase";
const TD = "px-3 py-3 align-middle";

function matchesStageGroup(row: VpInvitedVendor, group: StageGroup): boolean {
  switch (group) {
    case "":
      return true;
    case "invited":
      return row.stage === "invited";
    case "inProgress":
      return row.stage === "activated" || row.stage === "draft" || row.stage === "correction";
    case "submitted":
      return row.stage === "submitted";
    case "approved":
      return row.stage === "approved";
    case "rejected":
      return row.stage === "rejected";
  }
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export function VpInvitesPage() {
  const { theme } = useTheme();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["vp-invited-vendors"], queryFn: loadMyVpInvitedVendors });

  const [tab, setTab] = useState<TabKey>("progress");
  const [stageGroup, setStageGroup] = useState<StageGroup>("");
  const [portalFilter, setPortalFilter] = useState<InviteTargetPortal | "">("");
  const [search, setSearch] = useState("");
  const [inviteState, setInviteState] = useState<"all" | "pending" | "expired">("all");
  const [inviting, setInviting] = useState(false);
  const [resendingId, setResendingId] = useState<string | null>(null);

  const all = useMemo(() => query.data?.vendors ?? [], [query.data]);
  const counts = query.data?.counts;

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const now = Date.now();
    return all
      .filter((v) => (tab === "progress" ? matchesStageGroup(v, stageGroup) : true))
      .filter((v) => (portalFilter ? v.portal === portalFilter : true))
      .filter((v) => {
        if (tab !== "invites" || inviteState === "all") return true;
        if (inviteState === "pending") return !v.activated;
        return !v.activated && Boolean(v.inviteExpiresAt && Date.parse(v.inviteExpiresAt) < now);
      })
      .filter(
        (v) =>
          !needle ||
          `${v.name ?? ""} ${v.vendorCode ?? ""} ${v.email ?? ""} ${v.contactNumber ?? ""}`
            .toLowerCase()
            .includes(needle),
      );
  }, [all, tab, stageGroup, portalFilter, inviteState, search]);

  const resend = useMutation({
    mutationFn: (vendorId: string) => resendVpInvite(vendorId),
    onMutate: (vendorId) => setResendingId(vendorId),
    onSettled: () => setResendingId(null),
    onSuccess: (result, vendorId) => {
      const row = all.find((v) => v.id === vendorId);
      if (result.sent) {
        toast.success(`Invitation resent to ${row?.email ?? "the vendor"}`, {
          description: `A fresh temporary password and 7-day activation link were emailed for ${result.vendorCode}.`,
        });
      } else {
        toast.error("The invitation email could not be sent", {
          description: "The temporary password and link were refreshed. Check email delivery and resend again.",
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["vp-invited-vendors"] });
    },
    onError: (error) => {
      toast.error("Could not resend invitation", { description: errorText(error, "Try again in a moment.") });
    },
  });

  return (
    <div className={enquiryPageClass(theme, "font-[450]")}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
          <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
            Vendor invitations
          </h1>
          <p className="mt-1 max-w-3xl text-[15px] text-slate-500">
            Invite vendors to CrossRental or the Vendor Portal with the same onboarding form and application
            process. You see only the vendors you have invited, and can fill the form for them when needed.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setInviting(true)}
          className="btn-primary flex items-center gap-1.5 !py-2 !text-[14px]"
        >
          <UserPlus className="size-4" aria-hidden />
          Invite vendor
        </button>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {(
          [
            ["", "All my vendors", counts?.total],
            ["invited", "Invited", counts?.invited],
            ["inProgress", "In progress", counts?.inProgress],
            ["submitted", "Submitted", counts?.submitted],
            ["approved", "Approved", counts?.approved],
            ["rejected", "Rejected", counts?.rejected],
          ] as const
        ).map(([key, label, value]) => (
          <button
            key={label}
            type="button"
            aria-pressed={tab === "progress" && stageGroup === key}
            onClick={() => {
              setTab("progress");
              setStageGroup((prev) => (prev === key ? "" : key));
            }}
            className={cn(
              "enq-card flex flex-col items-start gap-1 px-3.5 py-3 text-left transition-[border-color,scale] duration-150 active:scale-[0.98]",
              tab === "progress" && stageGroup === key && "!border-accent-500/60",
            )}
          >
            <span className="text-[13px] text-slate-500">{label}</span>
            <span className="text-[22px] leading-none font-semibold text-white tabular-nums">
              {query.isPending ? "–" : value ?? 0}
            </span>
          </button>
        ))}
      </div>

      <section className="enq-card overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-ink-800 px-4 py-3">
          <div role="tablist" aria-label="Vendor invitation views" className="flex rounded-lg bg-ink-950 p-0.5">
            {(
              [
                ["progress", "Track progress", <ClipboardList key="i" className="size-4" aria-hidden />],
                ["invites", "Manage invites", <RefreshCw key="i" className="size-4" aria-hidden />],
              ] as const
            ).map(([key, label, icon]) => (
              <button
                key={key}
                role="tab"
                type="button"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[14px] font-medium transition-colors",
                  tab === key ? "bg-ink-850 text-white" : "text-slate-500 hover:text-white",
                )}
              >
                {icon}
                {label}
              </button>
            ))}
          </div>

          <div className="relative ml-auto">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-500"
              aria-hidden
            />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Company, code, email or mobile"
              aria-label="Search my invited vendors"
              className="field-input h-9 w-64 py-0 pr-3 pl-8 text-[14px]"
            />
          </div>

          <select
            value={portalFilter}
            onChange={(event) => setPortalFilter(event.target.value as InviteTargetPortal | "")}
            aria-label="Portal"
            className="field-input h-9 w-auto py-0 text-[14px]"
          >
            <option value="">All portals</option>
            <option value="VP">Vendor Portal</option>
            <option value="CR">CrossRental</option>
          </select>

          {tab === "invites" ? (
            <select
              value={inviteState}
              onChange={(event) => setInviteState(event.target.value as "all" | "pending" | "expired")}
              aria-label="Invite status"
              className="field-input h-9 w-auto py-0 text-[14px]"
            >
              <option value="all">All invites</option>
              <option value="pending">Awaiting activation</option>
              <option value="expired">Link expired</option>
            </select>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-800 px-4 py-2 text-[13px] text-slate-500">
          <span>
            Showing your invited vendors only ({rows.length} of {all.length}). CrossRental: {counts?.cr ?? 0} ·
            Vendor Portal: {counts?.vp ?? 0}.
          </span>
          {tab === "progress" && stageGroup ? (
            <button
              type="button"
              onClick={() => setStageGroup("")}
              className="font-medium text-accent-400 hover:underline"
            >
              Clear stage filter
            </button>
          ) : null}
        </div>

        {query.isPending ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : query.isError ? (
          <div className="p-4">
            <Alert tone="error" title="Could not load your vendors">
              {errorText(query.error, "Try again in a moment.")}
            </Alert>
          </div>
        ) : rows.length === 0 ? (
          <div className="px-4 py-12 text-center text-[15px] text-slate-500">
            <p>
              {all.length === 0
                ? "You haven't invited any vendors yet."
                : "No vendors match these filters."}
            </p>
            {all.length === 0 ? (
              <button
                type="button"
                onClick={() => setInviting(true)}
                className="btn-primary mt-4 inline-flex items-center gap-1.5 !py-2 !text-[14px]"
              >
                <UserPlus className="size-4" aria-hidden />
                Invite your first vendor
              </button>
            ) : null}
          </div>
        ) : tab === "progress" ? (
          <ProgressTable rows={rows} />
        ) : (
          <InvitesTable
            rows={rows}
            resendingId={resendingId}
            onResend={(id) => resend.mutate(id)}
          />
        )}
      </section>

      <InviteVendorDialog
        open={inviting}
        onOpenChange={setInviting}
        onInvited={() => {
          void queryClient.invalidateQueries({ queryKey: ["vp-invited-vendors"] });
        }}
      />
    </div>
  );
}

function PortalBadge({ portal }: { portal: InviteTargetPortal }) {
  return (
    <Badge tone={portal === "VP" ? "purple" : "blue"} className="px-2 py-0 text-[12px]">
      {PORTAL_LABELS[portal]}
    </Badge>
  );
}

function VendorIdentity({ vendor }: { vendor: VpInvitedVendor }) {
  return (
    <div className="min-w-0">
      <p className="font-semibold text-white">
        {vendor.name ?? <span className="font-normal text-slate-500">Name to be confirmed</span>}
      </p>
      <p className="text-[13px] text-slate-500">{vendor.email ?? "No email"}</p>
      <p className="text-[13px] text-slate-500">
        {vendor.vendorCode ? <span className="font-mono text-slate-400">{vendor.vendorCode}</span> : null}
        {vendor.vendorCode && vendor.contactNumber ? " · " : ""}
        {vendor.contactNumber ?? ""}
      </p>
    </div>
  );
}

function ProgressTable({ rows }: { rows: VpInvitedVendor[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[14px]">
        <thead className="border-b border-ink-800">
          <tr>
            <th className={TH}>Vendor</th>
            <th className={TH}>Portal</th>
            <th className={TH}>Application progress</th>
            <th className={TH}>Invite &amp; activity</th>
            <th className={cn(TH, "text-right")}>Onboarding form</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-ink-800">
          {rows.map((v) => (
            <tr key={v.id}>
              <td className={cn(TD, "min-w-[220px]")}>
                <VendorIdentity vendor={v} />
              </td>
              <td className={cn(TD, "whitespace-nowrap")}>
                <PortalBadge portal={v.portal} />
              </td>
              <td className={cn(TD, "min-w-[260px]")}>
                <div className="flex items-center gap-2">
                  <Badge tone={STAGE_TONE[v.stage]} className="px-2 py-0 text-[12px]">
                    {v.stageLabel}
                  </Badge>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <div
                    className="h-1.5 w-28 overflow-hidden rounded-full bg-ink-800"
                    role="progressbar"
                    aria-valuenow={v.progressPercent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`Progress for ${v.name ?? v.email ?? "vendor"}`}
                  >
                    <div
                      className={cn(
                        "h-full rounded-full transition-[width]",
                        v.stage === "approved" ? "bg-emerald-500" : v.stage === "rejected" ? "bg-red-500" : "bg-accent-500",
                      )}
                      style={{ width: `${v.progressPercent}%` }}
                    />
                  </div>
                  <span className="text-[12px] text-slate-500 tabular-nums">
                    {v.progressPercent}% · {v.stepsDone}/{v.stepsTotal} sections
                  </span>
                </div>
                {v.stage === "correction" || (v.onboardingStatus === "DRAFT" && v.missingDocuments.length > 0 && v.activated) ? (
                  <p className="mt-1 text-[12px] text-slate-500">
                    {v.stage === "correction"
                      ? "SML asked for corrections"
                      : `${v.missingDocuments.length} required document${v.missingDocuments.length === 1 ? "" : "s"} still missing`}
                  </p>
                ) : null}
              </td>
              <td className={cn(TD, "min-w-[190px] text-[13px] text-slate-500")}>
                <p>Invited {v.invitedAt ? formatCalendarDate(v.invitedAt) : "—"}</p>
                <p className="mt-0.5">
                  {v.activatedAt
                    ? `Activated ${formatCalendarDate(v.activatedAt)}`
                    : v.inviteExpiresAt
                      ? `Link expires ${formatCalendarDate(v.inviteExpiresAt)}`
                      : "Link sent"}
                </p>
                {v.submittedAt ? <p className="mt-0.5">Submitted {formatCalendarDate(v.submittedAt)}</p> : null}
              </td>
              <td className={cn(TD, "text-right whitespace-nowrap")}>
                <Link
                  to="/app/vendor-invitations/$vendorId/form"
                  params={{ vendorId: v.id }}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium",
                    v.canFillForm
                      ? "bg-accent-500 text-white hover:opacity-90"
                      : "border border-ink-800 text-slate-300 hover:bg-ink-850 hover:text-white",
                  )}
                >
                  {v.canFillForm ? (
                    <PencilLine className="size-3.5" aria-hidden />
                  ) : (
                    <Eye className="size-3.5" aria-hidden />
                  )}
                  {v.canFillForm ? "Fill form" : "View form"}
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InvitesTable({
  rows,
  resendingId,
  onResend,
}: {
  rows: VpInvitedVendor[];
  resendingId: string | null;
  onResend: (vendorId: string) => void;
}) {
  const now = Date.now();
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[14px]">
        <thead className="border-b border-ink-800">
          <tr>
            <th className={TH}>Vendor</th>
            <th className={TH}>Portal</th>
            <th className={TH}>Invitation &amp; link</th>
            <th className={TH}>Vendor status</th>
            <th className={cn(TH, "text-right")}>Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-ink-800">
          {rows.map((v) => {
            const expired = !v.activated && Boolean(v.inviteExpiresAt && Date.parse(v.inviteExpiresAt) < now);
            return (
              <tr key={v.id}>
                <td className={cn(TD, "min-w-[210px]")}>
                  <VendorIdentity vendor={v} />
                </td>
                <td className={cn(TD, "whitespace-nowrap")}>
                  <PortalBadge portal={v.portal} />
                </td>
                <td className={cn(TD, "min-w-[200px] text-[13px] text-slate-500")}>
                  <p>Sent {v.invitedAt ? formatDateTime(v.invitedAt) : "—"}</p>
                  {v.activated ? (
                    <Badge tone="emerald" className="mt-1 px-2 py-0 text-[11px]">
                      Activated
                    </Badge>
                  ) : expired ? (
                    <Badge tone="red" className="mt-1 px-2 py-0 text-[11px]">
                      Link expired — resend
                    </Badge>
                  ) : (
                    <p className="mt-1">
                      Link valid until {v.inviteExpiresAt ? formatCalendarDate(v.inviteExpiresAt) : "—"}
                    </p>
                  )}
                </td>
                <td className={cn(TD, "whitespace-nowrap")}>
                  <Badge tone={STAGE_TONE[v.stage]} className="px-2 py-0 text-[12px]">
                    {v.stageLabel}
                  </Badge>
                </td>
                <td className={cn(TD, "whitespace-nowrap text-right")}>
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onResend(v.id)}
                      disabled={!v.canResend || resendingId === v.id}
                      title={
                        v.canResend
                          ? "Email a fresh temporary password and activation link"
                          : v.activated
                            ? "Already activated — the vendor can sign in with their password"
                            : "An invitation can be resent while the form is still with the vendor"
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-ink-800 px-2.5 py-1.5 text-[13px] font-medium text-slate-300 hover:bg-ink-850 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <RefreshCw className={cn("size-3.5", resendingId === v.id && "animate-spin")} aria-hidden />
                      {resendingId === v.id ? "Sending…" : "Resend invite"}
                    </button>
                    <Link
                      to="/app/vendor-invitations/$vendorId/form"
                      params={{ vendorId: v.id }}
                      className="inline-flex items-center gap-1 rounded-md bg-accent-500 px-2.5 py-1.5 text-[13px] font-medium text-white hover:opacity-90"
                    >
                      {v.canFillForm ? (
                        <PencilLine className="size-3.5" aria-hidden />
                      ) : (
                        <Eye className="size-3.5" aria-hidden />
                      )}
                      {v.canFillForm ? "Fill form" : "View form"}
                    </Link>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function InviteVendorDialog({
  open,
  onOpenChange,
  onInvited,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInvited: () => void;
}) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [contactNumber, setContactNumber] = useState("");
  const [portal, setPortal] = useState<InviteTargetPortal>("VP");
  const [outcome, setOutcome] = useState<{ result: InviteOutcome & { vendorId: string; portal: InviteTargetPortal }; email: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const invite = useMutation({
    mutationFn: () => {
      setFieldErrors({});
      return inviteVendorViaVp({
        name: name.trim(),
        email: email.trim(),
        contactNumber: contactNumber.trim(),
        portal,
      });
    },
    onSuccess: (result) => {
      onInvited();
      setOutcome({
        result: { vendorCode: result.vendorCode, emailSent: result.emailSent, vendorId: result.vendorId, portal: result.portal },
        email: email.trim(),
      });
      setName("");
      setEmail("");
      setContactNumber("");
    },
    onError: (error) => {
      const named = error instanceof ApiError ? error.details.filter((detail) => detail.path) : [];
      if (named.length > 0) {
        setFieldErrors(Object.fromEntries(named.map((detail) => [detail.path as string, detail.message])));
        return;
      }
      toast.error("The invitation was not sent", { description: errorText(error, "Try again."), duration: Infinity });
    },
  });

  const close = (next: boolean) => {
    if (!next) {
      setOutcome(null);
      setFieldErrors({});
      invite.reset();
    }
    onOpenChange(next);
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    const missing: Record<string, string> = {};
    if (!name.trim()) missing["name"] = "Enter the vendor's registered company name";
    if (!email.trim()) missing["email"] = "Enter the vendor's email address";
    if (!contactNumber.trim()) missing["contactNumber"] = "Enter a 10-digit mobile number";
    if (Object.keys(missing).length > 0) {
      setFieldErrors(missing);
      return;
    }
    invite.mutate();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title={outcome ? "Vendor invited" : "Invite a vendor"}
      description={
        outcome
          ? undefined
          : "They receive their vendor code, a temporary password and an activation link by email — the exact same invitation process as CrossRental."
      }
      className="sm:max-w-[500px]"
      footer={
        outcome ? (
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => close(false)} className="btn-secondary !py-2 !text-[14px]">
              Done
            </button>
            <button
              type="button"
              onClick={() => {
                const vendorId = outcome.result.vendorId;
                close(false);
                void navigate({ to: "/app/vendor-invitations/$vendorId/form", params: { vendorId } });
              }}
              className="btn-primary !py-2 !text-[14px]"
            >
              Fill the form for them now
            </button>
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => close(false)} className="btn-secondary !py-2 !text-[14px]">
              Cancel
            </button>
            <button
              type="submit"
              form="vp-invite-vendor-form"
              disabled={invite.isPending}
              className="btn-primary !py-2 !text-[14px] disabled:opacity-50"
            >
              {invite.isPending ? "Sending…" : "Send invitation"}
            </button>
          </div>
        )
      }
    >
      {outcome ? (
        <div className="space-y-3">
          <InviteCredentials outcome={outcome.result} email={outcome.email} />
          <p className="text-[13px] text-slate-500">
            Portal chosen: <strong>{PORTAL_LABELS[outcome.result.portal]}</strong>. You can start filling their
            registration form now, or let them fill it after they activate.
          </p>
        </div>
      ) : (
        <form id="vp-invite-vendor-form" className="space-y-4" noValidate onSubmit={submit}>
          <div className="flex flex-col gap-1">
            <label htmlFor="vp-invite-name" className="enq-label">
              Vendor name
            </label>
            <input
              id="vp-invite-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setFieldErrors(({ name: _cleared, ...rest }) => rest);
              }}
              placeholder="Registered company name"
              className="field-input h-9 px-2 text-base sm:text-[14px]"
              minLength={2}
              maxLength={200}
              required
            />
            {fieldErrors["name"] ? <p className="text-[13px] text-red-600">{fieldErrors["name"]}</p> : null}
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="vp-invite-email" className="enq-label">
              Email address
            </label>
            <input
              id="vp-invite-email"
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setFieldErrors(({ email: _cleared, ...rest }) => rest);
              }}
              placeholder="vendor@example.com"
              className="field-input h-9 px-2 text-base sm:text-[14px]"
              required
            />
            {fieldErrors["email"] ? <p className="text-[13px] text-red-600">{fieldErrors["email"]}</p> : null}
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="vp-invite-contact" className="enq-label">
              Contact number
            </label>
            <input
              id="vp-invite-contact"
              type="tel"
              inputMode="numeric"
              value={contactNumber}
              onChange={(e) => {
                setContactNumber(e.target.value.replace(/\D/g, "").slice(0, 10));
                setFieldErrors(({ contactNumber: _cleared, ...rest }) => rest);
              }}
              placeholder="10-digit mobile number"
              className="field-input h-9 px-2 text-base sm:text-[14px]"
              required
            />
            {fieldErrors["contactNumber"] ? (
              <p className="text-[13px] text-red-600">{fieldErrors["contactNumber"]}</p>
            ) : null}
          </div>

          <fieldset className="space-y-2">
            <legend className="enq-label">Which portal is this vendor for?</legend>
            {(
              [
                ["VP", "Vendor Portal (SConnect)", "Vendor gets Vendor Portal access and fills the standard onboarding form."],
                ["CR", "CrossRental", "Vendor gets CrossRental access and fills the exact same onboarding form."],
              ] as const
            ).map(([value, title, note]) => (
              <label
                key={value}
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 text-[14px]",
                  portal === value ? "border-accent-500/60 bg-accent-500/5" : "border-ink-800 bg-ink-900",
                )}
              >
                <input
                  type="radio"
                  name="invite-portal"
                  value={value}
                  checked={portal === value}
                  onChange={() => setPortal(value)}
                  className="mt-0.5 size-4 shrink-0 accent-accent-500"
                />
                <span>
                  <span className="font-semibold text-white">{title}</span>
                  <span className="mt-0.5 block text-[13px] text-slate-500">{note}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </form>
      )}
    </Dialog>
  );
}

/** Assisted onboarding screen for a SPOC / VP admin, outside the app nav shell. */
export function VpAssistedOnboardingPage() {
  const params = useParams({ strict: false }) as { vendorId?: string };
  const navigate = useNavigate();
  const vendorId = params.vendorId;
  if (!vendorId) return null;
  return (
    <OnboardingPage
      assistedVendorId={vendorId}
      onAssistedBack={() => {
        void navigate({ to: "/app/vendor-invitations" });
      }}
    />
  );
}
