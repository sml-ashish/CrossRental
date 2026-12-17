import { Router } from "express";
import * as onboarding from "../controllers/onboarding.controller";
import { requireAuth, requireCapability } from "../middleware/auth";
import { uploadSingle } from "../middleware/upload";
import { apiLimiter } from "../middleware/rateLimiter";

const router = Router();

/**
 * /api/onboarding — the signed-in vendor's registration form.
 *
 * A vendor whose registration is not approved yet can reach these routes and
 * nothing else in the vendor portal (see requireAuth). The two reference
 * lists stay public: they are what the form renders from.
 *
 * Everything here is rate limited: `apiLimiter` is already applied to all of
 * `/api` in index.ts, and the write paths get it again explicitly so that
 * adding this router elsewhere cannot accidentally leave them unmetered.
 */

router.get("/document-types", apiLimiter, onboarding.getDocumentTypes);
router.get("/reference-data", apiLimiter, onboarding.getReferenceData);
router.get("/city-suggestions", apiLimiter, onboarding.getCitySuggestions);

router.get("/", apiLimiter, requireAuth, requireCapability("fleet:edit_own"), onboarding.getOnboarding);
router.put("/", apiLimiter, requireAuth, requireCapability("fleet:edit_own"), onboarding.saveOnboardingDraft);
router.post("/submit", apiLimiter, requireAuth, requireCapability("fleet:edit_own"), onboarding.submitOnboarding);
router.post("/withdraw", apiLimiter, requireAuth, requireCapability("fleet:edit_own"), onboarding.withdrawOnboarding);
router.post("/check/:step", apiLimiter, requireAuth, requireCapability("fleet:edit_own"), onboarding.checkOnboardingStepHandler);
router.post(
  "/documents/:docType",
  apiLimiter,
  requireAuth,
  requireCapability("fleet:edit_own"),
  uploadSingle("file"),
  onboarding.uploadDocument,
);
router.get(
  "/documents/:docType",
  apiLimiter,
  requireAuth,
  requireCapability("fleet:edit_own"),
  onboarding.downloadDocument,
);

export default router;