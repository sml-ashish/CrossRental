import express, { Router } from "express";
import * as whatsapp from "../controllers/whatsapp.controller";
import * as whatsappFlow from "../controllers/whatsappFlow.controller";

const router = Router();

/**
 * Mounted before the JSON parser in `index.ts`: Meta signs the raw bytes, so
 * this route must see the body untouched.
 */
router.get("/webhook", whatsapp.verify);
router.post("/webhook", express.raw({ type: "application/json", limit: "2mb" }), whatsapp.receive);
// Flow data-exchange endpoint (Phase 2). JSON mode for local testing; Meta
// production encryption must be added before publishing.
router.post("/flow", express.json({ limit: "1mb" }), whatsappFlow.handleFlow);

export default router;
