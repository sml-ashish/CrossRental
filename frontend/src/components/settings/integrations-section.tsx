import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Copy, KeyRound, Plus } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmDialog, SettingsSection } from "@/components/settings/parts";
import { formatDateTime } from "@/lib/format";
import { IntegrationAuditLog } from "@/components/settings/integration-audit-log";
import {
  createApiKey,
  loadApiKeys,
  revokeApiKey,
  setApiKeyActive,
  type ApiKeyRow,
} from "@/lib/settings";

/**
 * Integrations: another system pushing vendor invitations to Cross Rental.
 *
 * An admin creates a key here and gives it to the other system. The key is shown
 * once, when it is made, and only its fingerprint is kept. A key can be paused
 * and resumed, or revoked for good. Every call a key makes is recorded as an
 * invitation sent by the admin who created it.
 */

const REQUEST_EXAMPLE = `{
  "vendorName": "Sharma Crane Hire Pvt Ltd",
  "emailAddress": "accounts@sharmacranes.example",
  "contactNumber": "9876543210"
}`;

const RESPONSE_EXAMPLE = `{
  "status": "created",
  "invitationId": "2f1c…",
  "vendorName": "Sharma Crane Hire Pvt Ltd",
  "emailAddress": "accounts@sharmacranes.example",
  "contactNumber": "9876543210",
  "emailSent": true,
  "expiresAt": "2026-12-15T12:00:00.000Z"
}`;

function formatWhen(value: string | null): string {
  if (!value) return "Never";
  return formatDateTime(value);
}

async function copyText(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error(`Could not copy the ${what.toLowerCase()}`, { description: "Select it and copy it by hand." });
  }
}

export function IntegrationsSection() {
  const queryClient = useQueryClient();
  const keys = useQuery({ queryKey: ["settings", "api-keys"], queryFn: loadApiKeys });
  const [name, setName] = useState("");
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyRow | null>(null);

  const endpoint = `${window.location.origin}/api/integrations/vendor-invitations`;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["settings", "api-keys"] });
  const failed = (title: string) => (error: unknown) =>
    toast.error(title, {
      description: error instanceof Error ? error.message : "Please try again.",
      duration: Infinity,
    });

  const create = useMutation({
    mutationFn: () => createApiKey(name.trim()),
    onSuccess: (result) => {
      setCreated({ name: result.key.name, secret: result.secret });
      setName("");
      void refresh();
    },
    onError: failed("The key was not created"),
  });

  const toggle = useMutation({
    mutationFn: (key: ApiKeyRow) => setApiKeyActive(key.id, !key.isActive),
    onSuccess: ({ key }) => {
      toast.success(key.isActive ? `${key.name} resumed` : `${key.name} paused`);
      void refresh();
    },
    onError: failed("The key was not changed"),
  });

  const revoke = useMutation({
    mutationFn: (key: ApiKeyRow) => revokeApiKey(key.id),
    onSuccess: (_result, key) => {
      toast.success(`${key.name} revoked`);
      setRevoking(null);
      void refresh();
    },
    onError: failed("The key was not revoked"),
  });

  const rows = keys.data ?? [];

  return (
    <SettingsSection
      id="integrations"
      title="Integrations"
      summary="Let another system push vendor invitations to Cross Rental. Each invitation is created and emailed exactly as if you had used Invite vendor."
    >
      <div className="space-y-6">
        {/* ------------------------------------------------------ the endpoint */}
        <div className="rounded-xl border border-ink-800 bg-ink-850 p-4">
          <p className="text-[15px] font-medium text-white">Endpoint</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-ink-800 px-2 py-0.5 font-mono text-[13px] font-semibold text-white">POST</span>
            <code className="min-w-0 flex-1 truncate font-mono text-[14px] text-neutral-300" title={endpoint}>
              {endpoint}
            </code>
            <button type="button" className="btn-secondary !py-1 !text-[13px]" onClick={() => void copyText(endpoint, "Endpoint")}>
              <Copy className="size-3.5" aria-hidden />
              Copy
            </button>
          </div>
          <p className="mt-3 text-[14px] leading-relaxed text-slate-500">
            Send the key in an <code className="font-mono text-neutral-300">X-API-Key</code> header and a JSON body.
          </p>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <div>
              <p className="text-[13px] font-medium text-slate-500">Request</p>
              <pre className="mt-1 overflow-x-auto rounded-lg border border-ink-800 bg-ink-900 p-3 font-mono text-[13px] leading-5 text-neutral-300">
                {REQUEST_EXAMPLE}
              </pre>
            </div>
            <div>
              <p className="text-[13px] font-medium text-slate-500">Response (201)</p>
              <pre className="mt-1 overflow-x-auto rounded-lg border border-ink-800 bg-ink-900 p-3 font-mono text-[13px] leading-5 text-neutral-300">
                {RESPONSE_EXAMPLE}
              </pre>
            </div>
          </div>
          <ul className="mt-3 space-y-1 text-[14px] leading-relaxed text-slate-500">
            <li>
              <span className="font-mono text-neutral-300">400</span> a field is missing or not valid. The reply names each field.
            </li>
            <li>
              <span className="font-mono text-neutral-300">401 / 403</span> the key is missing, wrong, revoked or paused.
            </li>
            <li>
              <span className="font-mono text-neutral-300">409</span> that address already has a pending invitation, or already has an
              account. Retrying a push never emails a vendor twice.
            </li>
            <li>
              <span className="font-mono text-neutral-300">502</span> the email could not be sent, so no invitation was kept. Try again later.
            </li>
          </ul>
        </div>

        {/* ------------------------------------------------------ the new key */}
        {created ? (
          <Alert tone="success" title={`Key created for ${created.name}`}>
            <p>Copy it now. It is not shown again, and only a fingerprint is kept.</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md bg-ink-900 px-2 py-1.5 font-mono text-[13px] text-white select-all" title={created.secret}>
                {created.secret}
              </code>
              <button type="button" className="btn-secondary !py-1.5 !text-[13px]" onClick={() => void copyText(created.secret, "Key")}>
                <Copy className="size-3.5" aria-hidden />
                Copy key
              </button>
              <button type="button" className="btn-secondary !py-1.5 !text-[13px]" onClick={() => setCreated(null)}>
                Done
              </button>
            </div>
          </Alert>
        ) : null}

        {/* ------------------------------------------------------ the keys */}
        <div>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-[15px] font-medium text-white">API keys</p>
              <p className="mt-0.5 text-[14px] text-slate-500">One key per system, so you can pause or revoke one without touching the others.</p>
            </div>
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (name.trim().length >= 2 && !create.isPending) create.mutate();
              }}
            >
              <label htmlFor="api-key-name" className="sr-only">
                Key name
              </label>
              <input
                id="api-key-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. CR vendor onboarding"
                maxLength={80}
                className="field-input h-9 w-60 px-2 text-base sm:text-[14px]"
              />
              <button type="submit" className="btn-primary !py-1.5 !text-[14px]" disabled={name.trim().length < 2 || create.isPending}>
                {create.isPending ? <Spinner /> : <Plus className="size-4" aria-hidden />}
                Create key
              </button>
            </form>
          </div>

          <div className="mt-3 overflow-x-auto rounded-xl border border-ink-800">
            {keys.isLoading ? (
              <p className="px-4 py-6 text-[14px] text-slate-500">Loading keys…</p>
            ) : keys.isError ? (
              <p className="px-4 py-6 text-[14px] text-red-600">Could not load the keys. {(keys.error as Error).message}</p>
            ) : rows.length === 0 ? (
              <div className="flex items-center gap-3 px-4 py-6 text-[14px] text-slate-500">
                <KeyRound className="size-4 shrink-0" aria-hidden />
                No keys yet. Create one to let another system push vendor invitations.
              </div>
            ) : (
              <table className="w-full border-collapse text-[14px]">
                <thead className="border-b border-ink-800 text-left text-[12px] tracking-[0.08em] text-slate-500 uppercase">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Name</th>
                    <th scope="col" className="px-3 py-2.5 font-semibold">Key</th>
                    <th scope="col" className="px-3 py-2.5 font-semibold">Last used</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">Requests</th>
                    <th scope="col" className="px-3 py-2.5 font-semibold">Status</th>
                    <th scope="col" className="px-4 py-2.5"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-800">
                  {rows.map((key) => (
                    <tr key={key.id}>
                      <td className="px-4 py-3">
                        <p className="font-medium text-white">{key.name}</p>
                        <p className="text-[13px] text-slate-500">
                          Created {formatWhen(key.createdAt)} by {key.createdByEmail}
                        </p>
                      </td>
                      <td className="px-3 py-3 font-mono text-[13px] text-neutral-300">{key.keyPrefix}…</td>
                      <td className="px-3 py-3 whitespace-nowrap text-neutral-300">{formatWhen(key.lastUsedAt)}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-neutral-300">{key.requestCount}</td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <span className={key.isActive ? "text-emerald-600" : "text-amber-600"}>{key.isActive ? "Active" : "Paused"}</span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            className="btn-secondary !py-1 !text-[13px]"
                            disabled={toggle.isPending && toggle.variables?.id === key.id}
                            onClick={() => toggle.mutate(key)}
                          >
                            {key.isActive ? "Pause" : "Resume"}
                          </button>
                          <button type="button" className="btn-secondary !py-1 !text-[13px]" onClick={() => setRevoking(key)}>
                            Revoke
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* -------------------------------------------------- integration audit log */}
      <div className="mt-6 border-t border-ink-800 pt-5">
        <p className="mb-1 text-[15px] font-medium text-white">Integration audit log</p>
        <p className="mb-3 text-[14px] text-slate-500">
          Every Salesforce event (outbound crane events) and inbound enquiry ingestion, plus API key management.
        </p>
        <IntegrationAuditLog />
      </div>

      <ConfirmDialog
        open={revoking !== null}
        title={`Revoke ${revoking?.name ?? "this key"}?`}
        confirmLabel="Revoke key"
        onConfirm={() => revoking && revoke.mutate(revoking)}
        onCancel={() => setRevoking(null)}
      >
        The system using it stops working straight away and cannot be reconnected with this key. To let it push invitations again, create a
        new key and give it that one. Invitations it already created stay as they are.
      </ConfirmDialog>
    </SettingsSection>
  );
}
