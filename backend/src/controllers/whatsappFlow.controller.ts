import { Request, Response } from "express";
import { asyncHandler } from "../middleware/asyncHandler";
import { getAddCraneFlowData } from "../services/whatsappFlow.service";

/**
 * Meta Flow data-exchange endpoint (Phase 2 stub).
 *
 * Real Meta Flows use encrypted requests signed with the business private key.
 * This endpoint currently supports a plain JSON mode for local/testing and
 * returns screen data for the add-crane flow. Production encryption/decryption
 * must be enabled before publishing the Flow endpoint in Meta.
 */
export const handleFlow = asyncHandler(async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as any;
  const action = body.action;
  if (action === "ping") {
    res.json({ data: { status: "active" } });
    return;
  }
  if (action === "INIT" || action === "data_exchange") {
    const screen = body.screen || "ADD_CRANE";
    if (screen === "ADD_CRANE") {
      const data = await getAddCraneFlowData();
      res.json({ screen, data });
      return;
    }
  }
  res.json({ screen: "SUCCESS", data: { ok: true } });
});
