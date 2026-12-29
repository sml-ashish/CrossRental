import { createHmac, timingSafeEqual } from "crypto";
import { env } from "../config/env";
import { storage } from "../lib/storage";
import { metaWhatsApp } from "../lib/metaWhatsApp";

/**
 * P6 WhatsApp Cloud API adapter.
 *
 * Outbound is a single approved template because WhatsApp does not allow free
 * text outside a customer service window. The template body takes six
 * parameters in this order:
 *   vendor name, RFQ number, item reference, requirement details,
 *   SML contact, portal link.
 * The approved wording is in WHATSAPP_TEMPLATE.txt at the repo root.
 *
 * Inbound arrives as Meta's webhook envelope. The controller verifies the
 * signature against the raw body before this module sees it; the parser here is
 * pure so it can be tested without a network.
 */

export interface WhatsAppSendInput {
  to: string;
  vendorName: string;
  rfqNumber: string;
  itemReference: string;
  requirementDetails: string;
  smlContact: string;
  portalUrl: string;
  /** Optional Flow button params (Phase 3). Sent only when flow is configured. */
  flowToken?: string;
  flowCraneList?: Array<{ id: string; title: string; description?: string }>;
}

/** Meta caps a rendered WhatsApp template body at 1024 characters. */
const MAX_BODY_CHARS = 1024;
/** Approved body length with {{1}}..{{6}} removed; keep in sync with WHATSAPP_TEMPLATE.txt. */
const STATIC_BODY_CHARS = 392;
const MAX_FIELD_CHARS = [35, 20, 28, 55, 110] as const;

function clip(value: string, max: number): string {
  const clean = value.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function bodyParameters(input: WhatsAppSendInput) {
  const fixed = [
    clip(input.vendorName, MAX_FIELD_CHARS[0]),
    clip(input.rfqNumber, MAX_FIELD_CHARS[1]),
    clip(input.itemReference, MAX_FIELD_CHARS[2]),
    "",
    clip(input.smlContact, MAX_FIELD_CHARS[3]),
    clip(input.portalUrl, MAX_FIELD_CHARS[4]),
  ];
  const used = STATIC_BODY_CHARS + fixed.reduce((sum, value, index) => sum + (index === 3 ? 0 : value.length), 0);
  fixed[3] = clip(input.requirementDetails, Math.max(0, MAX_BODY_CHARS - used)) || "See portal";
  return fixed.map((text) => ({ type: "text", text }));
}

export interface WhatsAppSendResult {
  sent: boolean;
  messageId?: string;
  error?: string;
}

export interface WhatsAppFlowSendInput {
  to: string;
  bodyText: string;
  ctaText: string;
  flowId: string;
  flowToken?: string;
  flowActionPayload?: Record<string, unknown>;
  headerText?: string;
  footerText?: string;
}

export function isWhatsAppConfigured(): boolean {
  return (
    env.whatsapp.provider === "meta" &&
    Boolean(env.whatsapp.phoneNumberId) &&
    Boolean(env.whatsapp.accessToken) &&
    Boolean(env.whatsapp.verifyToken) &&
    Boolean(env.whatsapp.appSecret) &&
    Boolean(env.whatsapp.templateName)
  );
}

export function whatsappStatus(): {
  enabled: boolean;
  provider: "meta" | null;
} {
  return {
    enabled: isWhatsAppConfigured(),
    provider: isWhatsAppConfigured() ? "meta" : null,
  };
}

/** Meta wants country code + digits, with no punctuation. */
export function normaliseWhatsAppNumber(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.startsWith("0") && digits.length === 11) return `91${digits.slice(1)}`;
  if (digits.length >= 11 && digits.length <= 15) return digits;
  return null;
}

export async function sendWhatsAppFlow(input: WhatsAppFlowSendInput): Promise<WhatsAppSendResult> {
  if (!isWhatsAppConfigured()) {
    return { sent: false, error: "WhatsApp is not configured on this deployment" };
  }
  if (!normaliseWhatsAppNumber(input.to)) {
    return { sent: false, error: "No valid WhatsApp number" };
  }
  try {
    const messageId = await metaWhatsApp().sendFlow({
      to: input.to,
      bodyText: input.bodyText,
      ctaText: input.ctaText,
      flowId: input.flowId,
      mode: env.whatsapp.flowMessageMode,
      flowToken: input.flowToken,
      flowActionPayload: input.flowActionPayload,
      headerText: input.headerText,
      footerText: input.footerText,
    });
    return { sent: true, messageId };
  } catch (error) {
    return { sent: false, error: error instanceof Error ? error.message : "WhatsApp could not be reached" };
  }
}

export async function sendWhatsAppTemplate(
  input: WhatsAppSendInput,
): Promise<WhatsAppSendResult> {
  if (!isWhatsAppConfigured()) {
    return { sent: false, error: "WhatsApp is not configured on this deployment" };
  }

  const to = normaliseWhatsAppNumber(input.to);
  if (!to) return { sent: false, error: "That vendor has no valid WhatsApp number" };

  const url = `https://graph.facebook.com/${env.whatsapp.apiVersion}/${env.whatsapp.phoneNumberId}/messages`;
  const components: any[] = [
        {
          type: "body",
          parameters: bodyParameters(input),
        },
      ];
  // Optional Flow button (stub-wired). Only added when a flow token is provided;
  // real Flow ID/param names come from env.
  if (input.flowToken && env.whatsapp.quoteFlowId) {
    components.push({
      type: "button",
      sub_type: "flow",
      index: "0",
      parameters: [
        {
          type: "action",
          action: {
            flow_token: input.flowToken,
            flow_action_data: {
              [env.whatsapp.quoteFlowButtonFlowTokenParam]: input.flowToken,
              [env.whatsapp.quoteFlowButtonCraneListParam]: input.flowCraneList ?? [],
            },
          },
        },
      ],
    });
  }

  const body = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: {
      name: env.whatsapp.templateName,
      language: { code: env.whatsapp.templateLanguage },
      components,
    },
  };

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.whatsapp.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as
      | { messages?: Array<{ id?: string }>; error?: { message?: string } }
      | null;

    if (!response.ok) {
      return {
        sent: false,
        error: payload?.error?.message ?? `WhatsApp rejected the message (${response.status})`,
      };
    }
    return { sent: true, messageId: payload?.messages?.[0]?.id };
  } catch (error) {
    return {
      sent: false,
      error: error instanceof Error ? error.message : "WhatsApp could not be reached",
    };
  }
}

/** Constant-time check of Meta's `X-Hub-Signature-256` header. */
export function verifyMetaSignature(rawBody: Buffer, signature: string | undefined): boolean {
  if (!signature || !env.whatsapp.appSecret) return false;
  const expected = `sha256=${createHmac("sha256", env.whatsapp.appSecret)
    .update(rawBody)
    .digest("hex")}`;
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

export async function downloadWhatsAppMedia(
  mediaId: string,
  fileName?: string | null,
): Promise<{ fileRef: string; fileName: string; mimeType: string; sizeBytes: number } | null> {
  if (!isWhatsAppConfigured()) return null;
  try {
    const meta = await fetch(
      `https://graph.facebook.com/${env.whatsapp.apiVersion}/${mediaId}`,
      { headers: { Authorization: `Bearer ${env.whatsapp.accessToken}` } },
    );
    if (!meta.ok) return null;
    const info = (await meta.json()) as { url?: string; mime_type?: string; file_size?: number };
    if (!info.url) return null;

    const file = await fetch(info.url, {
      headers: { Authorization: `Bearer ${env.whatsapp.accessToken}` },
    });
    if (!file.ok) return null;
    const buffer = Buffer.from(await file.arrayBuffer());
    const mimeType = info.mime_type ?? file.headers.get("content-type") ?? "application/octet-stream";

    if (!["application/pdf", "image/jpeg", "image/png"].includes(mimeType)) return null;
    if (buffer.length > env.storage.uploadMaxBytes) return null;
    const safeName = fileName?.replace(/[^\w.\- ]/g, "").trim().slice(0, 120) || `whatsapp-${mediaId}`;
    const stored = await storage().save(buffer, {
      fileName: safeName,
      mimeType,
      scope: "inbound",
    });
    return stored;
  } catch {
    return null;
  }
}

export interface WhatsAppMediaRef {
  id: string;
  mimeType: string | null;
  caption: string | null;
  fileName: string | null;
}

export type WhatsAppInboundKind =
  | "text"
  | "image"
  | "document"
  | "interactive_button"
  | "interactive_list"
  | "interactive_flow"
  | "button"
  | "location"
  | "unsupported";

export interface ParsedWhatsAppMessage {
  providerMessageId: string;
  from: string;
  timestamp: Date;
  kind: WhatsAppInboundKind;
  text: string;
  media: WhatsAppMediaRef[];
  interactiveId?: string;
  interactiveTitle?: string;
  flowResponse?: Record<string, unknown>;
  location?: { latitude: number; longitude: number; name?: string | null; address?: string | null };
  rawType?: string;
}

export interface ParsedWhatsAppStatus {
  id: string;
  recipientId: string | null;
  status: string;
  timestamp: Date;
  errors: string[];
}

export interface ParsedWhatsAppWebhook {
  messages: ParsedWhatsAppMessage[];
  statuses: ParsedWhatsAppStatus[];
}

interface MetaWebhookBody {
  object?: string;
  entry?: Array<{
    changes?: Array<{
      value?: {
        messages?: Array<{
          id?: string;
          from?: string;
          timestamp?: string;
          type?: string;
          text?: { body?: string };
          image?: { id?: string; mime_type?: string; caption?: string };
          document?: { id?: string; mime_type?: string; caption?: string; filename?: string };
          interactive?: {
            type?: string;
            button_reply?: { id?: string; title?: string };
            list_reply?: { id?: string; title?: string; description?: string };
            nfm_reply?: { response_json?: string; body?: string; name?: string };
          };
          button?: { text?: string; payload?: string };
          location?: { latitude?: number; longitude?: number; name?: string; address?: string };
        }>;
        statuses?: Array<{
          id?: string;
          recipient_id?: string;
          status?: string;
          timestamp?: string;
          errors?: Array<{ title?: string; message?: string; code?: number }>;
        }>;
      };
    }>;
  }>;
}

function toDate(ts: string | undefined): Date {
  const n = Number(ts);
  return Number.isFinite(n) ? new Date(n * 1000) : new Date();
}

function parseFlowResponse(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Flattens Meta's nested envelope into messages + delivery statuses. */
export function parseMetaWebhook(payload: unknown): ParsedWhatsAppWebhook {
  const body = payload as MetaWebhookBody;
  if (body?.object !== "whatsapp_business_account") return { messages: [], statuses: [] };

  const messages: ParsedWhatsAppMessage[] = [];
  const statuses: ParsedWhatsAppStatus[] = [];
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      for (const status of value?.statuses ?? []) {
        if (!status.id) continue;
        statuses.push({
          id: status.id,
          recipientId: status.recipient_id ?? null,
          status: status.status ?? "unknown",
          timestamp: toDate(status.timestamp),
          errors: (status.errors ?? []).map((e) => e.message ?? e.title ?? String(e.code ?? "error")),
        });
      }

      for (const message of value?.messages ?? []) {
        if (!message.id || !message.from) continue;
        const receivedAt = toDate(message.timestamp);
        const media: WhatsAppMediaRef[] = [];
        if (message.image?.id) {
          media.push({ id: message.image.id, mimeType: message.image.mime_type ?? null, caption: message.image.caption ?? null, fileName: null });
        }
        if (message.document?.id) {
          media.push({ id: message.document.id, mimeType: message.document.mime_type ?? null, caption: message.document.caption ?? null, fileName: message.document.filename ?? null });
        }

        const base = { providerMessageId: message.id, from: message.from, timestamp: receivedAt, rawType: message.type };
        if (message.type === "text") {
          messages.push({ ...base, kind: "text", text: message.text?.body ?? "", media: [] });
        } else if (message.type === "image" || message.type === "document") {
          const text = media.map((item) => item.caption ?? "").join("\n").trim();
          messages.push({ ...base, kind: message.type, text, media });
        } else if (message.type === "interactive") {
          const i = message.interactive;
          if (i?.type === "button_reply") {
            messages.push({ ...base, kind: "interactive_button", text: i.button_reply?.title ?? "", media: [], interactiveId: i.button_reply?.id, interactiveTitle: i.button_reply?.title ?? undefined });
          } else if (i?.type === "list_reply") {
            messages.push({ ...base, kind: "interactive_list", text: i.list_reply?.title ?? "", media: [], interactiveId: i.list_reply?.id, interactiveTitle: i.list_reply?.title ?? undefined });
          } else if (i?.type === "nfm_reply") {
            const flowResponse = parseFlowResponse(i.nfm_reply?.response_json ?? i.nfm_reply?.body);
            messages.push({ ...base, kind: "interactive_flow", text: i.nfm_reply?.name ?? "flow_reply", media: [], interactiveId: i.nfm_reply?.name, flowResponse });
          } else {
            messages.push({ ...base, kind: "unsupported", text: "", media: [] });
          }
        } else if (message.type === "button") {
          messages.push({ ...base, kind: "button", text: message.button?.text ?? "", media: [], interactiveId: message.button?.payload, interactiveTitle: message.button?.text ?? undefined });
        } else if (message.type === "location") {
          const loc = message.location;
          messages.push({ ...base, kind: "location", text: loc?.name ?? loc?.address ?? "Location shared", media: [], location: { latitude: Number(loc?.latitude), longitude: Number(loc?.longitude), name: loc?.name ?? null, address: loc?.address ?? null } });
        } else {
          messages.push({ ...base, kind: "unsupported", text: "", media: [] });
        }
      }
    }
  }
  return { messages, statuses };
}
