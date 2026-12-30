import { Router } from "express";
import * as settings from "../controllers/settings.controller";
import { requireAuth, requireCapability, requireDeveloper } from "../middleware/auth";
import { apiLimiter } from "../middleware/rateLimiter";

const router = Router();

/**
 * /api/settings — SML-side configuration (brief 6.4 / phase A).
 *
 * Admin-only on both ends: changing the day basis changes how every
 * quotation total is worked out thereafter, and reading it is a
 * sales question the RFQ form answers with hints instead.
 */
router.use(apiLimiter, requireAuth);

router.get("/", requireCapability("vendor:approve"), settings.show);
router.patch("/", requireCapability("vendor:approve"), settings.update);

// Master lists: admin-editable, admin-readable.
router.get("/master-lists", requireCapability("vendor:approve"), settings.showMasterLists);
router.put("/master-lists/:name", requireCapability("vendor:approve"), settings.updateMasterList);

// P5 admin configuration: per-km assumptions and email wording.
router.get(
  "/mobilisation-rates",
  requireCapability("vendor:approve"),
  settings.showMobilisationRates,
);
router.post(
  "/mobilisation-rates",
  requireCapability("vendor:approve"),
  settings.createRate,
);
router.patch(
  "/mobilisation-rates/:id",
  requireCapability("vendor:approve"),
  settings.updateRate,
);

router.get(
  "/email-templates",
  requireCapability("vendor:approve"),
  settings.showEmailTemplates,
);
router.put(
  "/email-templates/:key",
  requireCapability("vendor:approve"),
  settings.updateTemplate,
);

// API keys for other systems that push vendor invitations. Developer-only: these
// grant external access, so only the dedicated developer account manages them.
router.get("/api-keys", requireDeveloper, settings.showApiKeys);
router.post("/api-keys", requireDeveloper, settings.createKey);
router.patch("/api-keys/:id", requireDeveloper, settings.updateKey);
router.delete("/api-keys/:id", requireDeveloper, settings.deleteKey);

// Integration audit log: Salesforce events, inbound enquiries, API key management.
router.get("/integration-audit", requireDeveloper, settings.showIntegrationAudit);

export default router;
