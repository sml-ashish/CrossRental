import { api } from "@/lib/api";

/**
 * P5 internal dashboards: the CR team's working list and the read-only
 * management aggregate. Both are computed server-side; nothing here filters by
 * role, because the API already scopes the data.
 */

export type AlertKind =
  | "RFQ_SLA"
  | "NO_VENDOR_RESPONSE"
  | "BOOKING_UNCONFIRMED"
  | "STALE_FLEET"
  | "ONBOARDING_REQUEST"
  | "EMAIL_FAILURE"
  | "UNMATCHED_QUOTATION";

export interface AlertItem {
  id: string;
  kind: AlertKind;
  tone: "error" | "warning" | "info";
  title: string;
  detail: string;
  to: string;
  count?: number;
}

export interface SalesDashboard {
  counts: {
    newEnquiries: number;
    pendingSourcing: number;
    rfqSent: number;
    quotesReceived: number;
    finalised: number;
    lostEnquiries: number;
    overdueRfqs: number;
    needsAction: number;
  };
  linesAtEachStage: Record<string, number>;
  thresholds: { alertRfqSlaHours: number };
  alerts: AlertItem[];
}

export async function loadSalesDashboard(): Promise<SalesDashboard> {
  const res = await api<{ dashboard: SalesDashboard }>("/dashboard/sales");
  return res.dashboard;
}
