import { toast } from "sonner";
import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Search, UserPlus } from "lucide-react";
import {
  createAdminUser,
  loadAdminUsers,
  updateAdminUser,
  type AdminUser,
  type InternalRole,
} from "@/lib/admin";
import { ApiError } from "@/lib/api";
import { roleLabel, useAuth } from "@/lib/auth";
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

/**
 * Users (admin): every SML staff account (Administrator, Sales, Management
 * Viewer). Add a user, fix a name, change a role, deactivate or reactivate an
 * account, or email a fresh sign-in code. Staff sign in by one-time code, so
 * there is no password here.
 *
 * The server owns every rule: an admin cannot deactivate their own account, and
 * the last active administrator can be neither demoted nor deactivated. Its
 * refusal is shown as is. Vendor users are managed from each vendor's page.
 */

const ROLES: InternalRole[] = ["admin_user", "sales_user"];

const ROLE_TONE: Record<InternalRole, BadgeTone> = {
  admin_user: "purple",
  sales_user: "blue",
};

const ROLE_NOTE: Record<InternalRole, string> = {
  admin_user: "Everything, including users, settings and vendor approval.",
  sales_user: "Enquiries, Match cranes, RFQs, quotes and awards.",
};

const TH =
  "px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] whitespace-nowrap text-slate-500 uppercase";
const TD = "px-3 py-3 align-middle whitespace-nowrap";

type StatusFilter = "active" | "inactive" | "all";

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export function UsersPage() {
  const { theme } = useTheme();
  const { user: me } = useAuth();
  const queryClient = useQueryClient();
  const users = useQuery({ queryKey: ["admin-users"], queryFn: loadAdminUsers });

  const [search, setSearch] = useState("");
  const [role, setRole] = useState<InternalRole | "">("");
  const [status, setStatus] = useState<StatusFilter>("active");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<AdminUser | null>(null);
  const [toggling, setToggling] = useState<AdminUser | null>(null);

  const all = useMemo(() => users.data ?? [], [users.data]);
  const counts = useMemo(
    () => ({
      active: all.filter((u) => u.isActive).length,
      inactive: all.filter((u) => !u.isActive).length,
      byRole: new Map(ROLES.map((r) => [r, all.filter((u) => u.isActive && u.role === r).length])),
    }),
    [all],
  );

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return all
      .filter((u) => (status === "all" ? true : status === "active" ? u.isActive : !u.isActive))
      .filter((u) => (role ? u.role === role : true))
      .filter((u) => !needle || `${u.fullName ?? ""} ${u.email}`.toLowerCase().includes(needle))
      .sort((a, b) => (a.fullName ?? a.email).localeCompare(b.fullName ?? b.email));
  }, [all, search, role, status]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-users"] });

  return (
    <div className={enquiryPageClass(theme, "font-[450]")}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
          <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
            Users
          </h1>
          <p className="mt-1 text-[15px] text-slate-500">
            SML staff accounts. Staff sign in with a one-time code sent to their email — no password.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="btn-primary flex items-center gap-1.5 !py-2 !text-[14px]"
        >
          <UserPlus className="size-4" aria-hidden />
          Add user
        </button>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {ROLES.map((r) => (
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
            <span className="text-[13px] text-slate-500">{roleLabel(r)}</span>
            <span className="text-[22px] leading-none font-semibold text-white tabular-nums">
              {users.isPending ? "–" : counts.byRole.get(r)}
            </span>
          </button>
        ))}
        <button
          type="button"
          aria-pressed={status === "inactive"}
          onClick={() => setStatus((prev) => (prev === "inactive" ? "active" : "inactive"))}
          className={cn(
            "enq-card flex flex-col items-start gap-1 px-3.5 py-3 text-left transition-[border-color,scale] duration-150 active:scale-[0.98]",
            status === "inactive" && "!border-accent-500/60",
          )}
        >
          <span className="text-[13px] text-slate-500">Deactivated</span>
          <span className="text-[22px] leading-none font-semibold text-white tabular-nums">
            {users.isPending ? "–" : counts.inactive}
          </span>
        </button>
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
            onChange={(event) => setRole(event.target.value as InternalRole | "")}
            aria-label="Role"
            className="field-input h-9 w-auto py-0 text-[14px]"
          >
            <option value="">All roles</option>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {roleLabel(r)}
              </option>
            ))}
          </select>
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as StatusFilter)}
            aria-label="Status"
            className="field-input h-9 w-auto py-0 text-[14px]"
          >
            <option value="active">Active ({counts.active})</option>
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
          <p className="px-4 py-12 text-center text-[15px] text-slate-500">No user matches these filters.</p>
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
                  const internal = u.role as InternalRole;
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
                        <Badge tone={ROLE_TONE[internal] ?? "neutral"} className="px-2 py-0 text-[12px]">
                          {roleLabel(u.role)}
                        </Badge>
                      </td>
                      <td className={TD}>
                        <span className="flex items-center gap-1.5 text-slate-700">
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
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditing(u);
                            }}
                            className="flex items-center gap-1 rounded-md px-2 py-1 text-[13px] font-medium text-slate-600 hover:bg-ink-850 hover:text-white"
                          >
                            <Pencil className="size-3.5" aria-hidden />
                            Edit
                          </button>
                          {!isMe ? (
                            <button
                              type="button"
                              onClick={() => {
                                setToggling(u);
                              }}
                              className={cn(
                                "rounded-md px-2 py-1 text-[13px] font-medium hover:bg-ink-850",
                                u.isActive ? "text-red-600" : "text-emerald-700",
                              )}
                            >
                              {u.isActive ? "Deactivate" : "Reactivate"}
                            </button>
                          ) : null}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <AddUserDialog
        open={adding}
        onOpenChange={setAdding}
        onDone={(created) => {
          setAdding(false);
          toast.success(
            `${created.fullName ?? created.email} was added as ${roleLabel(created.role)} and emailed a link to the sign-in page.`,
          );
          void refresh();
        }}
      />
      <EditUserDialog
        user={editing}
        onClose={() => setEditing(null)}
        onDone={(updated) => {
          setEditing(null);
          toast.success(`${updated.fullName ?? updated.email} was updated.`);
          void refresh();
        }}
      />
      <ToggleActiveDialog
        user={toggling}
        onClose={() => setToggling(null)}
        onDone={(updated) => {
          setToggling(null);
          toast.success(
            `${updated.fullName ?? updated.email} was ${updated.isActive ? "reactivated" : "deactivated"}.`,
          );
          void refresh();
        }}
      />
    </div>
  );
}

function RolePicker({
  value,
  onChange,
  disabled,
}: {
  value: InternalRole;
  onChange: (role: InternalRole) => void;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label="Role" className="space-y-1.5">
      {ROLES.map((r) => (
        <label
          key={r}
          className={cn(
            "flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 text-[14px]",
            value === r ? "border-accent-500/60 bg-accent-500/5" : "border-ink-800 bg-ink-900",
          )}
        >
          <input
            type="radio"
            name="role"
            checked={value === r}
            disabled={disabled}
            onChange={() => onChange(r)}
            className="mt-0.5 size-4 shrink-0 accent-accent-500"
          />
          <span>
            <span className="font-semibold text-white">{roleLabel(r)}</span>
            <span className="mt-0.5 block text-[13px] text-slate-600">{ROLE_NOTE[r]}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

function AddUserDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: (user: AdminUser) => void;
}) {
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState<InternalRole>("sales_user");
  const create = useMutation({
    mutationFn: () =>
      createAdminUser({ email: email.trim(), fullName: fullName.trim() || undefined, role }),
    onSuccess: (user) => {
      setEmail("");
      setFullName("");
      setRole("sales_user");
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
      title="Add user"
      description="They get an email with a link to the sign-in page, then a one-time code sent to their email. No password is needed."
      className="sm:max-w-[520px]"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => onOpenChange(false)} className="btn-secondary !py-2 !text-[14px]">
            Cancel
          </button>
          <button
            type="submit"
            form="add-user-form"
            disabled={!email.trim() || create.isPending}
            className="btn-primary !py-2 !text-[14px] disabled:opacity-50"
          >
            {create.isPending ? "Adding…" : "Add user"}
          </button>
        </div>
      }
    >
      <form id="add-user-form" onSubmit={submit} className="space-y-4">
        {create.isError ? (
          <Alert tone="error" title="Could not add the user">
            {errorText(create.error, "Try again in a moment.")}
          </Alert>
        ) : null}
        <Field label="Work email" htmlFor="user-email" required>
          <input
            id="user-email"
            type="email"
            required
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="field-input"
          />
        </Field>
        <Field label="Full name" htmlFor="user-name">
          <input
            id="user-name"
            value={fullName}
            maxLength={120}
            onChange={(event) => setFullName(event.target.value)}
            className="field-input"
          />
        </Field>
        <div>
          <p className="field-label">Role</p>
          <RolePicker value={role} onChange={setRole} />
        </div>
      </form>
    </Dialog>
  );
}

function EditUserDialog({
  user,
  onClose,
  onDone,
}: {
  user: AdminUser | null;
  onClose: () => void;
  onDone: (user: AdminUser) => void;
}) {
  return user ? (
    <EditUserForm key={user.id} user={user} onClose={onClose} onDone={onDone} />
  ) : null;
}

function EditUserForm({
  user,
  onClose,
  onDone,
}: {
  user: AdminUser;
  onClose: () => void;
  onDone: (user: AdminUser) => void;
}) {
  const [fullName, setFullName] = useState(user.fullName ?? "");
  const [role, setRole] = useState<InternalRole>(user.role as InternalRole);
  const nameChanged = (fullName.trim() || null) !== user.fullName;
  const roleChanged = role !== user.role;
  const save = useMutation({
    mutationFn: () =>
      updateAdminUser(user.id, {
        ...(nameChanged ? { fullName: fullName.trim() || null } : {}),
        ...(roleChanged ? { role } : {}),
      }),
    onSuccess: onDone,
  });

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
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
            form="edit-user-form"
            disabled={(!nameChanged && !roleChanged) || save.isPending}
            className="btn-primary !py-2 !text-[14px] disabled:opacity-50"
          >
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>
      }
    >
      <form
        id="edit-user-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (nameChanged || roleChanged) save.mutate();
        }}
        className="space-y-4"
      >
        {save.isError ? (
          <Alert tone="error" title="Could not save">
            {errorText(save.error, "Try again in a moment.")}
          </Alert>
        ) : null}
        <Field label="Full name" htmlFor="edit-user-name">
          <input
            id="edit-user-name"
            value={fullName}
            maxLength={120}
            onChange={(event) => setFullName(event.target.value)}
            className="field-input"
          />
        </Field>
        <div>
          <p className="field-label">Role</p>
          <RolePicker value={role} onChange={setRole} />
          {roleChanged ? (
            <p className="mt-2 text-[13px] text-slate-500">
              The new role applies the next time they sign in.
            </p>
          ) : null}
        </div>
      </form>
    </Dialog>
  );
}

function ToggleActiveDialog({
  user,
  onClose,
  onDone,
}: {
  user: AdminUser | null;
  onClose: () => void;
  onDone: (user: AdminUser) => void;
}) {
  const toggle = useMutation({
    mutationFn: (target: AdminUser) => updateAdminUser(target.id, { isActive: !target.isActive }),
    onSuccess: onDone,
  });
  const deactivating = user?.isActive ?? true;
  const name = user ? (user.fullName ?? user.email) : "";

  return (
    <Dialog
      open={user !== null}
      onOpenChange={(next) => {
        if (!next) {
          toggle.reset();
          onClose();
        }
      }}
      title={deactivating ? `Deactivate ${name}?` : `Reactivate ${name}?`}
      description={
        deactivating
          ? "They are signed out straight away and cannot sign in until reactivated. Their history stays."
          : "They can sign in again with a one-time code sent to their email."
      }
      className="sm:max-w-[480px]"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary !py-2 !text-[14px]">
            Cancel
          </button>
          <button
            type="button"
            disabled={!user || toggle.isPending}
            onClick={() => user && toggle.mutate(user)}
            className={cn(
              "btn-primary !py-2 !text-[14px] disabled:opacity-50",
              deactivating && "!border-red-600 !bg-red-600 hover:!bg-red-700",
            )}
          >
            {toggle.isPending ? "Saving…" : deactivating ? "Deactivate" : "Reactivate"}
          </button>
        </div>
      }
    >
      {toggle.isError ? (
        <Alert tone="error" title="Could not change the account">
          {errorText(toggle.error, "Try again in a moment.")}
        </Alert>
      ) : (
        <p className="text-[14px] text-slate-600">{user?.email}</p>
      )}
    </Dialog>
  );
}
