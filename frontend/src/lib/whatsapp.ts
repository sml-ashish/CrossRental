import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/**
 * Secret-free WhatsApp capability flags from the server. The backend is the
 * only source of truth for whether a channel can be selected, so the send UI
 * disables WhatsApp when the deployment has no WhatsApp credentials.
 */

export interface WhatsAppConfig {
  enabled: boolean;
  flowMessageMode: "draft" | "published";
  addCraneFlowConfigured: boolean;
  quoteFlowConfigured: boolean;
}

export function useWhatsAppConfig() {
  return useQuery({
    queryKey: ["whatsapp-config"],
    queryFn: () => api<WhatsAppConfig>("/whatsapp/config"),
    staleTime: 5 * 60_000,
    retry: false,
  });
}
