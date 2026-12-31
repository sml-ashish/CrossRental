import { useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Search, UserPlus } from "lucide-react";
import {
  createVpUser,
  loadVpUsers,
  updateVpUser,
  VP_ROLE_LABELS,
  VP_ROLE_NOTES,
  VP_ROLES,
  type VpRole,
  type VpUser,
} from "@/lib/vpAdmin";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatCalendarDate } from "@/lib/format";
import { cn } from "@/lib/cn";
import { useTheme } from "@/lib/theme";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/form";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";

const ROLE_TONE: Record<VpRole, BadgeTone> = {
  admin_user: "purple",
  spoc: "blue",
  procurement_team: "emerald",
  gst_team: "amber",
  ap_team: "neutral",
};

const TH =
  "px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] whitespace-nowrap text-slate-500 uppercase";
const TD = "px-3 py-3 align-middle whitespace-nowrap";

type StatusFilter = "active" | "inactive" | "all";

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export function VpAdminPage() {
  const { theme } = useTheme();
  const { user: me } = useAuth();
  const queryClient = useQueryClient();
  const users = useQuery({ queryKey: ["vp-admin-users"], queryFn: loadVpUsers });

  const [search, setSearch] = useState("");
  const [role, setRole] = useState<VpRole | "">("");
  const [status, setStatus] = useState<StatusFilter>("active");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<VpUser | null>(null);

  const all = useMemo(() => users.data ?? [], [users.data]);
  const counts = useMemo(() => {
    const map = new Map<VpRole, number>();
    for (const r of VP_ROLES) {
      map.set(r, all.filter((u) => u.isActive && u.role === r).length);
    }
    return {
      byRole: map,
      inactive: all.filter((u) => !u.isActive).length,
    };
  }, [all]);

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return all
      .filter((u) => (status === "all" ? true : status === "active" ? u.isActive : !u.isActive))
      .filter((u) => (role ? u.role === role : true))
      .filter((u) => !needle || `${u.fullName ?? ""} ${u.email}`.toLowerCase().includes(needle))
      .sort((a, b) => (a.fullName ?? a.email).localeCompare(b.fullName ?? b.email));
  }, [all, search, role, status]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["vp-admin-users"] });

  return (
    <div className={enquiryPageClass(theme, "font-[450]")}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
          <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
            Admin panel
          </h1>
          <p className="mt-1 text-[15px] text-slate-500">
            Vendor Portal user management. Only administrators can access this page and create users.
            Users sign in with a one-time code sent to their email.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="btn-primary flex items-center gap-1.5 !py-2 !text-[14px]"
        >
          <UserPlus className="size-4" aria-hidden />
          Create user
        </button>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {VP_ROLES.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={role === r}
            onClick={() => setRole((prev) => (prev === r ? "" : r))}
            className={cn(
              "enq-card flex flex-col items-start gap-1 px-3.5 py-3 text-left transition-[border-color,scale] duration-150 active:scale-[0.98]",
              role === r && "!border-accent-500/60",
            )}
          >
            <span className="text-[13px] text-slate-500">{VP_ROLE_LABELS[r]}</span>
            <span className="text-[22px] leading-none font-semibold text-white tabular-nums">
              {users.isPending ? "–" : counts.byRole.get(r)}
            </span>
          </button>
        ))}
      </div>

      <section className="enq-card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 px-4 py-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-500"
              aria-hidden
            />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Name or email"
              aria-label="Search users"
              className="field-input h-9 w-64 py-0 pr-3 pl-8 text-[14px]"
            />
          </div>
          <select
            value={role}
            onChange={(event) => setRole(event.target.value as VpRole | "")}
            aria-label="Role"
            className="field-input h-9 w-auto py-0 text-[14px]"
          >
            <option value="">All roles</option>
            {VP_ROLES.map((r) => (
              <option key={r} value={r}>
                {VP_ROLE_LABELS[r]}
              </option>
            ))}
          </select>
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as StatusFilter)}
            aria-label="Status"
            className="field-input h-9 w-auto py-0 text-[14px]"
          >
            <option value="active">Active</option>
            <option value="inactive">Deactivated ({counts.inactive})</option>
            <option value="all">All ({all.length})</option>
          </select>
          <span className="ml-auto text-[14px] text-slate-500 tabular-nums">
            {rows.length} user{rows.length === 1 ? "" : "s"}
          </span>
        </div>

        {users.isPending ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : users.isError ? (
          <div className="p-4">
            <Alert tone="error" title="Could not load users">
              {errorText(users.error, "Try again in a moment.")}
            </Alert>
          </div>
        ) : rows.length === 0 ? (
          <p className="px-4 py-12 text-center text-[15px] text-slate-500">
            No users yet. Click <strong>Create user</strong> to add a Vendor Portal user.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[14px]">
              <thead className="border-b border-ink-800">
                <tr>
                  <th className={TH}>Name</th>
                  <th className={TH}>Role</th>
                  <th className={TH}>Status</th>
                  <th className={TH}>Last sign-in</th>
                  <th className={TH}>Added</th>
                  <th className={cn(TH, "text-right")}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-800">
                {rows.map((u) => {
                  const isMe = u.id === me?.id;
                  return (
                    <tr key={u.id} className={cn(!u.isActive && "opacity-60")}>
                      <td className={TD}>
                        <p className="font-semibold text-white">
                          {u.fullName ?? <span className="font-normal text-slate-500">No name</span>}
                          {isMe ? <span className="ml-2 text-[12px] font-medium text-slate-500">You</span> : null}
                        </p>
                        <p className="text-[13px] text-slate-500">{u.email}</p>
                      </td>
                      <td className={TD}>
                        <Badge tone={ROLE_TONE[u.role] ?? "neutral"} className="px-2 py-0 text-[12px]">
                          {VP_ROLE_LABELS[u.role] ?? u.role}
                        </Badge>
                      </td>
                      <td className={TD}>
                        <span className="flex items-center gap-1.5 text-slate-600">
                          <span
                            className={cn("size-2 rounded-full", u.isActive ? "bg-emerald-500" : "bg-slate-400")}
                            aria-hidden
                          />
                          {u.isActive ? "Active" : "Deactivated"}
                        </span>
                      </td>
                      <td className={cn(TD, "text-slate-600")}>
                        {u.lastLoginAt ? formatCalendarDate(u.lastLoginAt) : "Never"}
                      </td>
                      <td className={cn(TD, "text-slate-600")}>{formatCalendarDate(u.createdAt)}</td>
                      <td className={cn(TD, "text-right")}>
                        <button
                          type="button"
                          onClick={() => setEditing(u)}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[13px] font-medium text-slate-600 hover:bg-ink-850 hover:text-white"
                        >
                          <Pencil className="size-3.5" aria-hidden />
                          Edit
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <CreateVpUserDialog
        open={adding}
        onOpenChange={setAdding}
        onDone={(created) => {
          setAdding(false);
          toast.success(
            `${created.fullName ?? created.email} created as ${VP_ROLE_LABELS[created.role]}. A sign-in email was sent.`,
          );
          void refresh();
        }}
      />
      <EditVpUserDialog
        user={editing}
        onClose={() => setEditing(null)}
        onDone={(updated) => {
          setEditing(null);
          toast.success(`${updated.fullName ?? updated.email} was updated.`);
          void refresh();
        }}
      />
    </div>
  );
}

function RolePicker({ value, onChange }: { value: VpRole; onChange: (role: VpRole) => void }) {
  return (
    <div role="radiogroup" aria-label="Role" className="space-y-1.5">
      {VP_ROLES.map((r) => (
        <label
          key={r}
          className={cn(
            "flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 text-[14px]",
            value === r ? "border-accent-500/60 bg-accent-500/5" : "border-ink-800 bg-ink-900",
          )}
        >
          <input
            type="radio"
            name="vp-role"
            checked={value === r}
            onChange={() => onChange(r)}
            className="mt-0.5 size-4 shrink-0 accent-accent-500"
          />
          <span>
            <span className="font-semibold text-white">{VP_ROLE_LABELS[r]}</span>
            <span className="mt-0.5 block text-[13px] text-slate-500">{VP_ROLE_NOTES[r]}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

function CreateVpUserDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: (user: VpUser) => void;
}) {
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState<VpRole>("spoc");

  const create = useMutation({
    mutationFn: () =>
      createVpUser({ email: email.trim(), fullName: fullName.trim() || undefined, role }),
    onSuccess: (user) => {
      setEmail("");
      setFullName("");
      setRole("spoc");
      onDone(user);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (email.trim()) create.mutate();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) create.reset();
        onOpenChange(next);
      }}
      title="Create user"
      description="Creates a Vendor Portal user with the selected role. They sign in with a one-time code sent to their email — no password is set."
      className="sm:max-w-[520px]"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => onOpenChange(false)} className="btn-secondary !py-2 !text-[14px]">
            Cancel
          </button>
          <button
            type="submit"
            form="create-vp-user-form"
            disabled={!email.trim() || create.isPending}
            className="btn-primary !py-2 !text-[14px] disabled:opacity-50"
          >
            {create.isPending ? "Creating…" : "Create user"}
          </button>
        </div>
      }
    >
      <form id="create-vp-user-form" onSubmit={submit} className="space-y-4">
        {create.isError ? (
          <Alert tone="error" title="Could not create user">
            {errorText(create.error, "Try again in a moment.")}
          </Alert>
        ) : null}
        <Field label="Full name" htmlFor="vp-user-name">
          <input
            id="vp-user-name"
            value={fullName}
            maxLength={120}
            autoComplete="off"
            onChange={(event) => setFullName(event.target.value)}
            className="field-input"
          />
        </Field>
        <Field label="Work email" htmlFor="vp-user-email" required>
          <input
            id="vp-user-email"
            type="email"
            required
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="field-input"
          />
        </Field>
        <Field label="Role" htmlFor="vp-user-role" required>
          <RolePicker value={role} onChange={setRole} />
        </Field>
      </form>
    </Dialog>
  );
}

function EditVpUserDialog({
  user,
  onClose,
  onDone,
}: {
  user: VpUser | null;
  onClose: () => void;
  onDone: (user: VpUser) => void;
}) {
  if (!user) return null;
  return <EditVpUserForm key={user.id} user={user} onClose={onClose} onDone={onDone} />;
}

function EditVpUserForm({
  user,
  onClose,
  onDone,
}: {
  user: VpUser;
  onClose: () => void;
  onDone: (user: VpUser) => void;
}) {
  const [fullName, setFullName] = useState(user.fullName ?? "");
  const [role, setRole] = useState<VpRole>(user.role);
  const [isActive, setIsActive] = useState(user.isActive);

  const save = useMutation({
    mutationFn: () =>
      updateVpUser(user.id, { fullName: fullName.trim() || null, role, isActive }),
    onSuccess: onDone,
  });

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Edit user"
      description={user.email}
      className="sm:max-w-[520px]"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary !py-2 !text-[14px]">
            Cancel
          </button>
          <button
            type="submit"
            form="edit-vp-user-form"
            disabled={save.isPending}
            className="btn-primary !py-2 !text-[14px] disabled:opacity-50"
          >
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>
      }
    >
      <form
        id="edit-vp-user-form"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="space-y-4"
      >
        {save.isError ? (
          <Alert tone="error" title="Could not save changes">
            {errorText(save.error, "Try again in a moment.")}
          </Alert>
        ) : null}
        <Field label="Full name" htmlFor="edit-vp-name">
          <input
            id="edit-vp-name"
            value={fullName}
            maxLength={120}
            onChange={(e) => setFullName(e.target.value)}
            className="field-input"
          />
        </Field>
        <Field label="Role" htmlFor="edit-vp-role">
          <RolePicker value={role} onChange={setRole} />
        </Field>
        <label className="flex items-center gap-2 text-[14px] text-white">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
            className="size-4 accent-accent-500"
          />
          Account active
        </label>
      </form>
    </Dialog>
  );
}
