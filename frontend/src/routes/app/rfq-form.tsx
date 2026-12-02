import { useEffect } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Spinner } from "@/components/ui/spinner";

/**
 * Draft editing used to be a standalone form. It is now the same field window
 * shown when an RFQ is raised, opened over the RFQ detail workspace, so an old
 * bookmark lands there instead of on a page that no longer exists.
 */
export function RfqEditRedirectPage() {
  const { rfqId } = useParams({ strict: false }) as { rfqId: string };
  const navigate = useNavigate();

  useEffect(() => {
    if (!rfqId) return;
    void navigate({
      to: "/app/rfqs/$rfqId",
      params: { rfqId },
      search: { edit: "fields" },
      replace: true,
    });
  }, [rfqId, navigate]);

  return (
    <div className="flex items-center gap-2 text-[14px] text-slate-500">
      <Spinner /> Opening field selection
    </div>
  );
}
