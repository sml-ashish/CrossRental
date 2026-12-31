import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Plus, RefreshCw, ShieldCheck, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/form";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatCalendarDate } from "@/lib/format";
import {
  createDevApiKey,
  createPortalUser,
  deleteDevApiKey,
  loadDevApiKeys,
  loadDevIntegrationAudit,
  loadPortalUsers,
  setDevApiKeyActive,
  updatePortalUser,
  type ApiKeyRow,
  type IntegrationAuditEntry,
  type PortalUser,
} from "@/lib/developer";
import { cn } from "@/lib/cn";

function err(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export function DeveloperPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<"users" | "apiKeys" | "audit">("users");

  if (!user?.isDeveloper) {
    return (
      <div className="mx-auto max-w-3xl py-10">
        <Alert tone="error" title="Access denied">This page is only available to developer accounts.</Alert>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1400px] font-[450]">
      <div className="mb-5">
        <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[12px] font-semibold tracking-[0.12em] text-slate-500 uppercase">Developer portal</p>
            <h1 className="mt-1 text-[30px] font-semibold tracking-tight text-white">Integrations & portal access</h1>
            <p className="mt-1 text-[15px] text-slate-500">
              Manage API keys, Salesforce integration audit logs, and admin access for CrossRental (CR) and Vendor Portal (VP).
            </p>
          </div>
          <Badge tone="purple" className="px-2.5 py-1">Developer</Badge>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {([
          ["users", "Admins & access"],
          ["apiKeys", "API keys"],
          ["audit", "Salesforce / integration audit"],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={cn(
              "rounded-full px-4 py-2 text-[14px] font-medium transition-colors",
              tab === id ? "bg-accent-600 text-white" : "bg-ink-850 text-slate-300 hover:text-white",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "users" ? <PortalUsersPanel /> : null}
      {tab === "apiKeys" ? <ApiKeysPanel /> : null}
      {tab === "audit" ? <AuditPanel /> : null}
    </div>
  );
}

function PortalUsersPanel() {
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ["portal-users"], queryFn: loadPortalUsers });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<PortalUser | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["portal-users"] });

  return (
    <section className="enq-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-800 px-4 py-3">
        <div>
          <h2 className="text-[16px] font-semibold text-white">Portal administrators</h2>
          <p className="text-[13px] text-slate-500">
            Add administrators for CrossRental (CR) and Vendor Portal (VP) and assign portal access. Each administrator manages SML/sales users and roles inside their own portal.
          </p>
        </div>
        <button type="button" onClick={() => setAdding(true)} className="btn-primary flex items-center gap-1.5 !py-2 !text-[14px]">
          <UserPlus className="size-4" aria-hidden /> Add administrator
        </button>
      </div>

      {users.isPending ? <div className="flex justify-center py-10"><Spinner /></div> : null}
      {users.isError ? <div className="p-4"><Alert tone="error" title="Could not load administrators">{err(users.error, "Try again.")}</Alert></div> : null}
      {users.data ? (
        <div className="overflow-x-auto">
          <table className="w-full text-[14px]">
            <thead className="border-b border-ink-800">
              <tr>
                {["Name", "Role", "CR access", "VP access", "Status", "Last sign-in", ""].map((h) => (
                  <th key={h} className="px-3 py-2.5 text-left text-[12px] font-medium tracking-[0.06em] text-slate-500 uppercase">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-800">
              {users.data.map((u) => (
                <tr key={u.id}>
                  <td className="px-3 py-3">
                    <p className="font-semibold text-white">{u.fullName ?? <span className="font-normal text-slate-500">No name</span>}</p>
                    <p className="text-[13px] text-slate-500">{u.email}</p>
                  </td>
                  <td className="px-3 py-3"><Badge tone="purple">Administrator</Badge></td>
                  <td className="px-3 py-3"><AccessPill on={u.crAccess} label="CR" /></td>
                  <td className="px-3 py-3"><AccessPill on={u.vpAccess} label="VP" /></td>
                  <td className="px-3 py-3">
                    <span className={cn("inline-flex items-center gap-1.5", u.isActive ? "text-emerald-400" : "text-slate-500")}>
                      <span className={cn("size-2 rounded-full", u.isActive ? "bg-emerald-400" : "bg-slate-500")} aria-hidden />
                      {u.isActive ? "Active" : "Deactivated"}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-slate-500">{u.lastLoginAt ? formatCalendarDate(u.lastLoginAt) : "Never"}</td>
                  <td className="px-3 py-3 text-right">
                    <button type="button" onClick={() => setEditing(u)} className="rounded-md px-2 py-1 text-[13px] font-medium text-slate-300 hover:bg-ink-850 hover:text-white">
                      Edit access
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <AddPortalUserDialog open={adding} onOpenChange={setAdding} onDone={() => { setAdding(false); toast.success("Administrator created. They can sign in via OTP."); refresh(); }} />
      <EditPortalUserDialog user={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); toast.success("Administrator updated."); refresh(); }} />
    </section>
  );
}

function AccessPill({ on, label }: { on: boolean; label: string }) {
  return (
    <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[12px] font-medium", on ? "bg-emerald-500/15 text-emerald-300" : "bg-ink-800 text-slate-500")}>
      {on ? `${label} access` : `No ${label}`}
    </span>
  );
}

function AddPortalUserDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [crAccess, setCrAccess] = useState(true);
  const [vpAccess, setVpAccess] = useState(false);
  const create = useMutation({
    mutationFn: () => createPortalUser({ email: email.trim(), fullName: fullName.trim() || undefined, crAccess, vpAccess }),
    onSuccess: () => { setEmail(""); setFullName(""); setCrAccess(true); setVpAccess(false); onDone(); },
  });
  return (
    <Dialog open={open} onOpenChange={(n) => { if (!n) create.reset(); onOpenChange(n); }} title="Add administrator"
      description="Creates a portal administrator with OTP sign-in and assigns CR/VP access. The administrator will manage SML/sales users inside their portal." className="sm:max-w-[560px]"
      footer={<div className="flex justify-end gap-2"><button type="button" onClick={() => onOpenChange(false)} className="btn-secondary !py-2 !text-[14px]">Cancel</button><button type="submit" form="add-portal-user" disabled={!email.trim() || create.isPending} className="btn-primary !py-2 !text-[14px] disabled:opacity-50">{create.isPending ? "Adding…" : "Add administrator"}</button></div>}>
      <form id="add-portal-user" onSubmit={(e) => { e.preventDefault(); if (email.trim()) create.mutate(); }} className="space-y-4">
        {create.isError ? <Alert tone="error" title="Could not add administrator">{err(create.error, "Try again.")}</Alert> : null}
        <Field label="Work email" htmlFor="pu-email" required><input id="pu-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="field-input" /></Field>
        <Field label="Full name" htmlFor="pu-name"><input id="pu-name" value={fullName} maxLength={120} onChange={(e) => setFullName(e.target.value)} className="field-input" /></Field>
        <div className="rounded-xl border border-ink-800 bg-ink-950/40 p-3">
          <p className="mb-2 text-[13px] font-medium text-slate-300">Portal access</p>
          <label className="flex items-center gap-2 py-1 text-[14px] text-slate-200"><input type="checkbox" checked={crAccess} onChange={(e) => setCrAccess(e.target.checked)} className="size-4 accent-accent-500" /> CrossRental (CR) admin access</label>
          <label className="flex items-center gap-2 py-1 text-[14px] text-slate-200"><input type="checkbox" checked={vpAccess} onChange={(e) => setVpAccess(e.target.checked)} className="size-4 accent-accent-500" /> Vendor Portal (VP) admin access</label>
          <p className="mt-2 text-[12px] text-slate-500">If both are enabled, the administrator will see a switch button between CR and VP admin panels.</p>
        </div>
      </form>
    </Dialog>
  );
}

function EditPortalUserDialog({ user, onClose, onDone }: { user: PortalUser | null; onClose: () => void; onDone: () => void }) {
  return user ? <EditPortalUserForm key={user.id} user={user} onClose={onClose} onDone={onDone} /> : null;
}

function EditPortalUserForm({ user, onClose, onDone }: { user: PortalUser; onClose: () => void; onDone: () => void }) {
  const [fullName, setFullName] = useState(user.fullName ?? "");
  const [crAccess, setCrAccess] = useState(user.crAccess);
  const [vpAccess, setVpAccess] = useState(user.vpAccess);
  const [isActive, setIsActive] = useState(user.isActive);
  const save = useMutation({
    mutationFn: () => updatePortalUser(user.id, {
      fullName: fullName.trim() || null,
      crAccess,
      vpAccess,
      isActive,
    }),
    onSuccess: onDone,
  });
  return (
    <Dialog open onOpenChange={(n) => (n ? undefined : onClose())} title="Edit administrator access" description={user.email} className="sm:max-w-[560px]"
      footer={<div className="flex justify-end gap-2"><button type="button" onClick={onClose} className="btn-secondary !py-2 !text-[14px]">Cancel</button><button type="submit" form="edit-portal-user" disabled={save.isPending} className="btn-primary !py-2 !text-[14px] disabled:opacity-50">{save.isPending ? "Saving…" : "Save"}</button></div>}>
      <form id="edit-portal-user" onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        {save.isError ? <Alert tone="error" title="Could not save">{err(save.error, "Try again.")}</Alert> : null}
        <Field label="Full name" htmlFor="ep-name"><input id="ep-name" value={fullName} maxLength={120} onChange={(e) => setFullName(e.target.value)} className="field-input" /></Field>
        <div className="rounded-xl border border-ink-800 bg-ink-950/40 p-3">
          <p className="mb-2 text-[13px] font-medium text-slate-300">Portal access</p>
          <label className="flex items-center gap-2 py-1 text-[14px] text-slate-200"><input type="checkbox" checked={crAccess} onChange={(e) => setCrAccess(e.target.checked)} className="size-4 accent-accent-500" /> CrossRental (CR) admin access</label>
          <label className="flex items-center gap-2 py-1 text-[14px] text-slate-200"><input type="checkbox" checked={vpAccess} onChange={(e) => setVpAccess(e.target.checked)} className="size-4 accent-accent-500" /> Vendor Portal (VP) admin access</label>
          <label className="mt-2 flex items-center gap-2 border-t border-ink-800 py-2 pt-3 text-[14px] text-slate-200"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} className="size-4 accent-accent-500" /> Account active</label>
        </div>
      </form>
    </Dialog>
  );
}

function ApiKeysPanel() {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ["dev-api-keys"], queryFn: loadDevApiKeys });
  const [name, setName] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => createDevApiKey(name.trim()),
    onSuccess: (res) => { setName(""); setSecret(res.secret); qc.invalidateQueries({ queryKey: ["dev-api-keys"] }); },
  });
  const toggle = useMutation({
    mutationFn: (k: ApiKeyRow) => setDevApiKeyActive(k.id, !k.isActive),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["dev-api-keys"] }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteDevApiKey(id),
    onSuccess: () => { toast.success("API key deleted."); qc.invalidateQueries({ queryKey: ["dev-api-keys"] }); },
  });

  return (
    <section className="enq-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-800 px-4 py-3">
        <div>
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-white"><KeyRound className="size-4 text-slate-400" aria-hidden /> API keys</h2>
          <p className="text-[13px] text-slate-500">Keys for external systems (e.g. Salesforce / vendor invitation push). Secret is shown once.</p>
        </div>
      </div>
      <div className="border-b border-ink-800 p-4">
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
          <div className="min-w-[260px] flex-1">
            <Field label="Key name" htmlFor="api-key-name"><input id="api-key-name" value={name} onChange={(e) => setName(e.target.value)} className="field-input" placeholder="e.g. Salesforce production" /></Field>
          </div>
          <button type="submit" disabled={!name.trim() || create.isPending} className="btn-primary !py-2 !text-[14px] disabled:opacity-50"><Plus className="mr-1 inline size-4" aria-hidden />{create.isPending ? "Creating…" : "Create key"}</button>
        </form>
        {create.isError ? <div className="mt-3"><Alert tone="error" title="Could not create key">{err(create.error, "Try again.")}</Alert></div> : null}
        {secret ? (
          <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
            <p className="text-[13px] font-medium text-amber-200">Copy this key now. It will not be shown again.</p>
            <div className="mt-2 flex items-center gap-2">
              <code className="block flex-1 overflow-x-auto rounded-md bg-black/20 px-2 py-2 text-[13px] text-amber-50">{secret}</code>
              <button type="button" className="btn-secondary !py-2 !text-[13px]" onClick={async () => { await navigator.clipboard.writeText(secret); toast.success("Copied."); }}><Copy className="mr-1 inline size-3.5" aria-hidden />Copy</button>
            </div>
          </div>
        ) : null}
      </div>

      {keys.isPending ? <div className="flex justify-center py-10"><Spinner /></div> : null}
      {keys.isError ? <div className="p-4"><Alert tone="error" title="Could not load keys">{err(keys.error, "Try again.")}</Alert></div> : null}
      {keys.data ? (
        <div className="overflow-x-auto">
          <table className="w-full text-[14px]">
            <thead className="border-b border-ink-800">
              <tr>{["Name", "Prefix", "Status", "Created by", "Last used", "Requests", ""].map((h) => <th key={h} className="px-3 py-2.5 text-left text-[12px] font-medium tracking-[0.06em] text-slate-500 uppercase">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-ink-800">
              {keys.data.length === 0 ? <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-500">No API keys yet.</td></tr> : null}
              {keys.data.map((k) => (
                <tr key={k.id}>
                  <td className="px-3 py-3 font-medium text-white">{k.name}</td>
                  <td className="px-3 py-3 font-mono text-[12px] text-slate-400">{k.keyPrefix}…</td>
                  <td className="px-3 py-3"><Badge tone={k.isActive ? "emerald" : "neutral"}>{k.isActive ? "Active" : "Disabled"}</Badge></td>
                  <td className="px-3 py-3 text-slate-400">{k.createdByEmail}</td>
                  <td className="px-3 py-3 text-slate-400">{k.lastUsedAt ? formatCalendarDate(k.lastUsedAt) : "Never"}</td>
                  <td className="px-3 py-3 text-slate-400 tabular-nums">{k.requestCount}</td>
                  <td className="px-3 py-3 text-right">
                    <div className="inline-flex gap-2">
                      <button type="button" onClick={() => toggle.mutate(k)} className="rounded-md px-2 py-1 text-[13px] text-slate-300 hover:bg-ink-850 hover:text-white">{k.isActive ? "Disable" : "Enable"}</button>
                      <button type="button" onClick={() => { if (confirm(`Delete API key "${k.name}"?`)) remove.mutate(k.id); }} className="rounded-md px-2 py-1 text-[13px] text-red-400 hover:bg-red-500/10"><Trash2 className="size-3.5" aria-hidden /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function AuditPanel() {
  const [entity, setEntity] = useState<string>("");
  const audit = useQuery({
    queryKey: ["dev-integration-audit", entity],
    queryFn: () => loadDevIntegrationAudit({ entity: entity || undefined }),
  });
  return (
    <section className="enq-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-800 px-4 py-3">
        <div>
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-white"><ShieldCheck className="size-4 text-slate-400" aria-hidden /> Integration audit</h2>
          <p className="text-[13px] text-slate-500">Salesforce events/ingestion and API-key activity.</p>
        </div>
        <div className="flex items-center gap-2">
          <select value={entity} onChange={(e) => setEntity(e.target.value)} className="field-input h-9 w-auto py-0 text-[14px]">
            <option value="">All sources</option>
            <option value="salesforce_event">Salesforce event</option>
            <option value="salesforce_ingestion">Salesforce ingestion</option>
            <option value="api_key">API key</option>
          </select>
          <button type="button" onClick={() => audit.refetch()} className="btn-secondary !py-2 !text-[13px]"><RefreshCw className="mr-1 inline size-3.5" aria-hidden />Refresh</button>
        </div>
      </div>
      {audit.isPending ? <div className="flex justify-center py-10"><Spinner /></div> : null}
      {audit.isError ? <div className="p-4"><Alert tone="error" title="Could not load audit">{err(audit.error, "Try again.")}</Alert></div> : null}
      {audit.data ? (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="border-b border-ink-800">
              <tr>{["Time", "Source", "Action", "Entity", "Actor", "Details"].map((h) => <th key={h} className="px-3 py-2.5 text-left text-[12px] font-medium tracking-[0.06em] text-slate-500 uppercase">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-ink-800">
              {audit.data.length === 0 ? <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No audit entries.</td></tr> : null}
              {audit.data.map((e: IntegrationAuditEntry) => {
                const detail =
                  (typeof e.newValue?.message === "string" && e.newValue.message) ||
                  (typeof e.newValue?.error === "string" && e.newValue.error) ||
                  (e.newValue ? JSON.stringify(e.newValue) : "");
                return (
                  <tr key={`${e.entity}-${e.id}`}>
                    <td className="px-3 py-2.5 whitespace-nowrap text-slate-400">{formatCalendarDate(e.createdAt)}</td>
                    <td className="px-3 py-2.5 text-slate-300">{e.entity}</td>
                    <td className="px-3 py-2.5 text-slate-300">{e.action}</td>
                    <td className="px-3 py-2.5 text-slate-400">{e.entityId || "—"}</td>
                    <td className="px-3 py-2.5 text-slate-400">{e.actorName ?? e.actorRole ?? "—"}</td>
                    <td className="max-w-[420px] truncate px-3 py-2.5 text-slate-500" title={detail}>{detail || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
