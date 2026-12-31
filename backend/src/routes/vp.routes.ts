import { Router } from "express";
import * as vpAdmin from "../controllers/vpAdmin.controller";
import * as vpInvites from "../controllers/vpInvites.controller";
import * as onboarding from "../controllers/onboarding.controller";
import {
  requireAuth,
  requireVpAdmin,
  requireVpInviteStaff,
  requireVpOnboardingAccess,
} from "../middleware/auth";
import { apiLimiter } from "../middleware/rateLimiter";
import { uploadSingle } from "../middleware/upload";

const router = Router();

/**
 * Vendor Portal (VP / SConnect) API namespace.
 * Mounted at /api/vp (and /vp for convenience).
 */
router.get("/health", (_req, res) => {
  res.json({ status: "ok", portal: "vendor-portal", time: new Date().toISOString() });
});

// Admin panel: only users with role `admin_user` and Vendor Portal access.
const adminRouter = Router();
adminRouter.use(requireAuth, requireVpAdmin);
adminRouter.get("/users", vpAdmin.listUsers);
adminRouter.post("/users", vpAdmin.createUser);
adminRouter.patch("/users/:id", vpAdmin.updateUser);

router.use("/admin", apiLimiter, adminRouter);

// Vendor invitations for SPOCs (and VP admins): SPOCs only ever see vendors
// whose live invitation they created. Invites target CR or VP per the SPOC's choice.
const invitesRouter = Router();
invitesRouter.use(requireAuth, requireVpInviteStaff);
invitesRouter.get("/", vpInvites.listInvites);
invitesRouter.post("/", vpInvites.createInvite);
invitesRouter.post("/:vendorId/resend", vpInvites.resendInvite);

router.use("/invites", apiLimiter, invitesRouter);

// Onboarding form inside SConnect:
// - vendor self-onboarding at /vp/onboarding (scoped to the session's vendorId)
// - assisted onboarding at /vp/onboarding/:vendorId/* (same handlers, same
//   validation and submit flow as CrossRental; ownership verified in scopeOf).
const onboardingRouter = Router();

onboardingRouter.get("/document-types", apiLimiter, onboarding.getDocumentTypes);
onboardingRouter.get("/reference-data", apiLimiter, onboarding.getReferenceData);
onboardingRouter.get("/city-suggestions", apiLimiter, onboarding.getCitySuggestions);

onboardingRouter.use(apiLimiter, requireAuth, requireVpOnboardingAccess);

// Static / self paths first so `:vendorId` never swallows reserved words.
onboardingRouter.get("/", onboarding.getOnboarding);
onboardingRouter.put("/", onboarding.saveOnboardingDraft);
onboardingRouter.post("/submit", onboarding.submitOnboarding);
onboardingRouter.post("/withdraw", onboarding.withdrawOnboarding);
onboardingRouter.post("/check/:step", onboarding.checkOnboardingStepHandler);
onboardingRouter.post(
  "/documents/:docType",
  uploadSingle("file"),
  onboarding.uploadDocument,
);
onboardingRouter.get("/documents/:docType", onboarding.downloadDocument);

// Assisted onboarding for one invited vendor (same handlers, explicit vendorId).
onboardingRouter.get("/:vendorId", onboarding.getOnboarding);
onboardingRouter.put("/:vendorId", onboarding.saveOnboardingDraft);
onboardingRouter.post("/:vendorId/submit", onboarding.submitOnboarding);
onboardingRouter.post("/:vendorId/withdraw", onboarding.withdrawOnboarding);
onboardingRouter.post("/:vendorId/check/:step", onboarding.checkOnboardingStepHandler);
onboardingRouter.post(
  "/:vendorId/documents/:docType",
  uploadSingle("file"),
  onboarding.uploadDocument,
);
onboardingRouter.get("/:vendorId/documents/:docType", onboarding.downloadDocument);

router.use("/onboarding", onboardingRouter);

export default router;
