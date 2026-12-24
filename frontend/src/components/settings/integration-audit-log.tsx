import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { LoadFailure } from "@/components/settings/parts";
import { formatDateTime } from "@/lib/format";
import { loadIntegrationAudit, type IntegrationAuditEntry } from "@/lib/settings";

/**
 * Integration audit log: every Salesforce event (outbound crane events) and
 * every inbound enquiry ingestion (created / existing / failed), plus API key
 * management. Newest first, capped at 200 rows.
 */

const ENTITY_LABELS: Record<string, string> = {
  salesforce_event: "Salesforce event",
  salesforce_ingestion: "Inbound enquiry",
  api_key: "API key",
};

const ACTION_STYLES: Record<string, string> = {
  queued: "bg-blue-500/15 text-blue-600",
  sent: "bg-emerald-500/15 text-emerald-600",
  failed: "bg-red-500/10 text-red-600",
  error: "bg-red-500/10 text-red-600",
  created: "bg-emerald-500/15 text-emerald-600",
  existing: "bg-slate-500/10 text-slate-500",
  api_key_created: "bg-emerald-500/15 text-emerald-600",
  api_key_updated: "bg-blue-500/15 text-blue-600",
  api_key_revoked: "bg-red-500/10 text-red-600",
};

function actionLabel(action: string): string {
  return action.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function describeValue(entry: IntegrationAuditEntry): string {
  const v = entry.newValue;
  if (!v) return "";
  const parts: string[] = [];
  if (typeof v.enquiryNo === "string") parts.push(`Enquiry ${v.enquiryNo}`);
  if (typeof v.craneCode === "string") parts.push(`Crane ${v.craneCode}`);
  if (typeof v.salesforceOpportunityId === "string") parts.push(`SF ${v.salesforceOpportunityId}`);
  if (typeof v.apiKey === "string") parts.push(`Key: ${v.apiKey}`);
  if (typeof v.type === "string") parts.push(`Type: ${v.type}`);
  if (Array.isArray(v.errors) && v.errors.length > 0) {
    parts.push(`${v.errors.length} error(s)`);
  }
  if (typeof v.error === "string") parts.push(v.error);
  return parts.join(" · ");
}

export function IntegrationAuditLog() {
  const query = useQuery({
    queryKey: ["settings", "integration-audit"],
    queryFn: () => loadIntegrationAudit(),
  });

  if (query.isPending) {
    return (
      <div className="flex items-center gap-2 py-6 text-slate-500">
        <Spinner className="size-4" />
        <span className="text-[14px]">Loading audit log…</span>
      </div>
    );
  }
  if (query.isError) {
    return (
      <LoadFailure
        title="Could not load the audit log"
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const entries = query.data;

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <p className="text-[13px] text-slate-500">
          {entries.length} entr{entries.length === 1 ? "y" : "ies"} · newest first
        </p>
        <button
          type="button"
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
          className="inline-flex size-8 items-center justify-center rounded-lg border border-ink-800 bg-ink-850 text-slate-400 transition-colors hover:text-white disabled:opacity-50"
          aria-label="Refresh audit log"
        >
          <RefreshCw className={query.isFetching ? "size-4 animate-spin" : "size-4"} aria-hidden />
        </button>
      </div>

      {entries.length === 0 ? (
        <p className="py-6 text-center text-[14px] text-slate-500">
          No integration activity recorded yet.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-ink-800">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="border-b border-ink-800 bg-ink-850 text-slate-400">
                <th className="px-3 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 font-medium">Action</th>
                <th className="px-3 py-2 font-medium">Details</th>
                <th className="px-3 py-2 font-medium">By</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id} className="border-b border-ink-800 last:border-0">
                  <td className="whitespace-nowrap px-3 py-2 text-slate-500">
                    {formatDateTime(entry.createdAt)}
                  </td>
                  <td className="px-3 py-2 text-slate-400">
                    {ENTITY_LABELS[entry.entity] ?? entry.entity}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        ACTION_STYLES[entry.action] ?? "bg-slate-500/10 text-slate-400"
                      }`}
                    >
                      {actionLabel(entry.action)}
                    </span>
                  </td>
                  <td className="max-w-[300px] px-3 py-2 text-slate-500">
                    <span className="line-clamp-2">{describeValue(entry)}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-500">
                    {entry.actorName ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
