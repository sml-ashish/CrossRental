import { Request, Response } from "express";
import { asyncHandler } from "../middleware/asyncHandler";
import { env } from "../config/env";
import {
  downloadWhatsAppMedia,
  isWhatsAppConfigured,
  parseMetaWebhook,
  verifyMetaSignature,
} from "../services/whatsapp.service";
import { handleInboundMessage, handleInboundStatus } from "../services/whatsappBot.service";

/**
 * Meta WhatsApp Cloud API webhook.
 *
 * Verification is a GET echo of `hub.challenge`; delivery is a POST signed over
 * the exact bytes Meta sent. The route is mounted before `express.json()` so the
 * raw body is available, and a bad signature is rejected before anything is
 * written.
 */
/** Safe, secret-free capability flags for the SML send-channel UI. */
export const config = asyncHandler(async (_req: Request, res: Response) => {
  res.json({
    enabled: isWhatsAppConfigured(),
    flowMessageMode: env.whatsapp.flowMessageMode,
    addCraneFlowConfigured: Boolean(env.whatsapp.addCraneFlowId),
    quoteFlowConfigured: Boolean(env.whatsapp.quoteFlowId),
  });
});

export const verify = asyncHandler(async (req: Request, res: Response) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (
    isWhatsAppConfigured() &&
    mode === "subscribe" &&
    typeof token === "string" &&
    token === process.env["WHATSAPP_VERIFY_TOKEN"]
  ) {
    res.status(200).send(challenge);
    return;
  }
  res.status(403).send("Forbidden");
});

export const receive = asyncHandler(async (req: Request, res: Response) => {
  if (!isWhatsAppConfigured()) {
    res.status(503).json({ error: "WhatsApp is not configured" });
    return;
  }

  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  const signature = req.get("x-hub-signature-256");
  if (!verifyMetaSignature(rawBody, signature)) {
    res.status(401).json({ error: "Invalid signature" });
    return;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    res.status(400).json({ error: "Invalid JSON" });
    return;
  }

  const parsed = parseMetaWebhook(payload);
  for (const status of parsed.statuses) {
    try {
      await handleInboundStatus(status);
    } catch (error) {
      console.error("[whatsapp] status failed", status.id, error);
    }
  }

  for (const message of parsed.messages) {
    try {
      // Bot owns WhatsApp messages (Phase 1). Media attachments can be downloaded
      // in later phases when flows/quotes need them.
      await handleInboundMessage(message);
    } catch (error) {
      console.error("[whatsapp] inbound message failed", message.providerMessageId, error);
    }
  }

  res.status(200).json({ received: true });
});
