import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { MessageChannel } from "@/lib/rfqs";
import { useWhatsAppConfig } from "@/lib/whatsapp";

/**
 * Shared send-channel selection for every RFQ send entry point.
 *
 * Email is checked by default; WhatsApp is opt-in and only selectable when the
 * backend reports WhatsApp configured. The server enforces the same rule on
 * POST /rfqs/:id/send, so a stale UI can never send an invalid channel.
 */
export function useSendChannels() {
  const config = useWhatsAppConfig();
  const whatsappEnabled = config.data?.enabled === true && config.isSuccess;
  const [channels, setChannels] = useState<MessageChannel[]>(["EMAIL"]);

  useEffect(() => {
    if (!whatsappEnabled) {
      setChannels((prev) => (prev.includes("WHATSAPP") ? prev.filter((c) => c !== "WHATSAPP") : prev));
    }
  }, [whatsappEnabled]);

  const effectiveChannels = whatsappEnabled
    ? channels
    : channels.filter((channel) => channel !== "WHATSAPP");

  return { channels: effectiveChannels, setChannels, whatsappEnabled };
}

export function SendChannelPicker({
  channels,
  setChannels,
  whatsappEnabled,
  className = "",
}: {
  channels: MessageChannel[];
  setChannels: Dispatch<SetStateAction<MessageChannel[]>>;
  whatsappEnabled: boolean;
  className?: string;
}) {
  function toggle(channel: MessageChannel, checked: boolean) {
    setChannels((prev) => {
      const next = new Set(prev);
      if (checked) next.add(channel);
      else next.delete(channel);
      return Array.from(next);
    });
  }

  return (
    <div className={`flex flex-wrap items-center gap-3 text-[13px] text-slate-400 ${className}`}>
      <span className="text-slate-500">Send by</span>
      <label className="inline-flex items-center gap-2">
        <input
          type="checkbox"
          checked={channels.includes("EMAIL")}
          onChange={(event) => toggle("EMAIL", event.target.checked)}
        />
        Email
      </label>
      <label
        className={`inline-flex items-center gap-2 ${whatsappEnabled ? "" : "cursor-not-allowed opacity-50"}`}
        title={whatsappEnabled ? undefined : "WhatsApp is not configured on this deployment"}
      >
        <input
          type="checkbox"
          checked={channels.includes("WHATSAPP")}
          disabled={!whatsappEnabled}
          onChange={(event) => toggle("WHATSAPP", event.target.checked)}
        />
        WhatsApp
      </label>
      {!whatsappEnabled ? <span className="text-slate-500">(not configured)</span> : null}
      {channels.length === 0 ? (
        <span className="text-amber-500">Choose at least one channel.</span>
      ) : null}
    </div>
  );
}
