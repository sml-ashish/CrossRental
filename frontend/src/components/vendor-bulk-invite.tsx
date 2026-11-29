import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, FileSpreadsheet, Mail, Upload } from "lucide-react";
import {
  downloadInviteTemplate,
  importBulkInvitations,
  previewBulkInvitations,
  type InviteImportResult,
  type InviteRowResult,
} from "@/lib/onboarding";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/data-table";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";

/**
 * Bulk vendor invitations (admin and sales).
 *
 * Two-step by design: pick the file, **check** it, then import. The check is the
 * same server-side parse and validation the import runs, with `dryRun` — so the
 * preview cannot promise an invitation the import will refuse, and a sheet with
 * a renamed column is caught before anything is sent.
 *
 * Duplicates and bad rows are reported per row and never stop the rest. A row is
 * skipped when its email already has an account, already has a live invitation,
 * or appears earlier in the same file — mirroring the backend rather than adding
 * frontend-only rules.
 */

const MAX_BYTES = 5 * 1024 * 1024;

function statusTone(status: InviteRowResult["status"]): BadgeTone {
  switch (status) {
    case "imported":
    case "valid":
      return "emerald";
    case "skipped":
      return "amber";
    case "failed":
      return "red";
  }
}

function statusLabel(status: InviteRowResult["status"]): string {
  return status === "valid" ? "Ready" : status[0]!.toUpperCase() + status.slice(1);
}

function ReportTable({ rows }: { rows: InviteRowResult[] }) {
  return (
    <div className="max-h-72 overflow-y-auto border border-ink-800 bg-ink-900">
      <Table>
        <THead>
          <TR>
            <TH className="w-16">Row</TH>
            <TH>Vendor</TH>
            <TH>Email</TH>
            <TH className="w-24">Status</TH>
            <TH>Detail</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((row) => (
            <TR key={row.row}>
              <TD className="text-[13px] tabular-nums text-slate-500">{row.row}</TD>
              <TD className="text-[13px]">{row.name ?? "—"}</TD>
              <TD className="font-mono text-[13px]">{row.email ?? "—"}</TD>
              <TD>
                <Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>
              </TD>
              <TD className="text-[13px]">
                {row.message ? <p className="text-slate-300">{row.message}</p> : null}
                {row.warnings.map((warning) => (
                  <p key={warning} className="mt-0.5 text-amber-600">
                    {warning}
                  </p>
                ))}
                {!row.message && row.warnings.length === 0 ? (
                  <span className="text-slate-500">—</span>
                ) : null}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

function Summary({ result }: { result: InviteImportResult }) {
  const { summary } = result;
  const parts = [
    `${summary.total} row${summary.total === 1 ? "" : "s"}`,
    result.dryRun ? `${summary.valid} ready` : `${summary.imported} invited`,
    `${summary.skipped} skipped`,
    `${summary.failed} failed`,
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px]">
      <p className="font-medium text-white">{parts.join(" · ")}</p>
      {summary.emailFailed > 0 ? (
        <p className="text-[13px] text-amber-600">
          {summary.emailFailed} invitation{summary.emailFailed === 1 ? "" : "s"} created but not
          emailed
        </p>
      ) : null}
    </div>
  );
}

export function BulkInviteUpload({ triggerClassName }: { triggerClassName?: string } = {}) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<InviteImportResult | null>(null);
  const [result, setResult] = useState<InviteImportResult | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();

  const check = useMutation({
    mutationFn: (next: File) => previewBulkInvitations(next),
    onSuccess: (data) => setPreview(data),
  });

  const run = useMutation({
    mutationFn: (next: File) => importBulkInvitations(next),
    onSuccess: (data) => {
      setResult(data);
      void queryClient.invalidateQueries({ queryKey: ["vendors"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
    },
  });

  const template = useMutation({ mutationFn: downloadInviteTemplate });

  function reset() {
    setFile(null);
    setPreview(null);
    setResult(null);
    setFileError(null);
    check.reset();
    run.reset();
    if (inputRef.current) inputRef.current.value = "";
  }

  function close() {
    setOpen(false);
    reset();
  }

  function choose(next: File | undefined) {
    if (!next) return;
    setFileError(null);
    setResult(null);
    setPreview(null);

    const isXlsx = next.name.toLowerCase().endsWith(".xlsx");
    if (!isXlsx) {
      setFileError("Choose an .xlsx file. Export or save your sheet as Excel first.");
      return;
    }
    if (next.size > MAX_BYTES) {
      setFileError("That file is larger than 5 MB. Split it into smaller uploads.");
      return;
    }

    setFile(next);
    check.mutate(next);
  }

  const ready = preview?.rows.filter((row) => row.status === "valid").length ?? 0;
  const busy = check.isPending || run.isPending;

  return (
    <>
      <button
        type="button"
        className={cn("btn-secondary w-full", triggerClassName ?? "mt-3 px-3 py-2 text-[14px]")}
        onClick={() => setOpen(true)}
      >
        <Upload className="size-4" aria-hidden />
        Bulk invite from Excel
      </button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) setOpen(true);
          else close();
        }}
        title="Bulk invite vendors"
        description="One invitation per valid row, emailed to that address. Up to 250 rows per upload."
        className="sm:max-w-[880px]"
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button type="button" className="btn-secondary !py-1.5 !text-[14px]" onClick={close}>
              {result ? "Done" : "Cancel"}
            </button>
            <button
              type="button"
              className="btn-primary !py-1.5 !text-[14px]"
              disabled={!file || !preview || ready === 0 || busy || Boolean(result)}
              onClick={() => file && run.mutate(file)}
            >
              <Mail className="size-4" aria-hidden />
              {run.isPending
                ? "Sending…"
                : ready > 0
                  ? `Send ${ready} invitation${ready === 1 ? "" : "s"}`
                  : "Send invitations"}
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-secondary !py-1.5 !text-[14px]"
              onClick={() => template.mutate()}
              disabled={template.isPending}
            >
              <Download className="size-4" aria-hidden />
              {template.isPending ? "Preparing…" : "Download template"}
            </button>
            <button
              type="button"
              className="btn-secondary !py-1.5 !text-[14px]"
              onClick={() => inputRef.current?.click()}
              disabled={busy}
            >
              <FileSpreadsheet className="size-4" aria-hidden />
              {file ? "Choose a different file" : "Choose .xlsx file"}
            </button>
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="hidden"
              onChange={(event) => choose(event.target.files?.[0])}
            />
            {file ? (
              <span className="truncate text-[13px] text-slate-500" title={file.name}>
                {file.name}
              </span>
            ) : null}
          </div>

          {template.isError ? (
            <Alert tone="error" title="The template could not be downloaded">
              {(template.error as Error).message}
            </Alert>
          ) : null}

          {fileError ? <Alert tone="error" title="That file cannot be used">{fileError}</Alert> : null}

          {check.isError ? (
            <Alert tone="error" title="The file could not be checked">
              {(check.error as Error).message}
            </Alert>
          ) : null}

          {check.isPending ? (
            <div className="flex items-center gap-2 text-[14px] text-slate-500">
              <Spinner /> Checking the sheet…
            </div>
          ) : null}

          {preview && !result ? (
            <div className="space-y-3">
              <Summary result={preview} />
              {preview.summary.valid === 0 ? (
                <Alert tone="info" title="Nothing can be invited from this file">
                  Fix the failed rows, or add vendors that are not already invited, then choose the
                  corrected file.
                </Alert>
              ) : null}
              <ReportTable rows={preview.rows} />
            </div>
          ) : null}

          {run.isError ? (
            <Alert tone="error" title="The import did not finish">
              {(run.error as Error).message}
            </Alert>
          ) : null}

          {result ? (
            <div className="space-y-3">
              <Alert
                tone={
                  result.summary.failed > 0 || result.summary.emailFailed > 0 ? "info" : "success"
                }
                title={`Import finished — ${result.summary.imported} invitation${
                  result.summary.imported === 1 ? "" : "s"
                } sent`}
              >
                Each valid row got its own invitation email. Rows that failed can be fixed and
                uploaded again; emails already invited are skipped.
              </Alert>
              <Summary result={result} />
              <ReportTable rows={result.rows} />
            </div>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}
