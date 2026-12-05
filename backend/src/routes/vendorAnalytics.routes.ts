import { Router } from "express";
import * as analytics from "../controllers/vendorAnalytics.controller";
import { requireAuth, requireRole } from "../middleware/auth";
import { apiLimiter } from "../middleware/rateLimiter";

const router = Router();

/**
 * /api/vendor/analytics — read-only, vendor accounts only.
 *
 * Mounted under the same `/api/vendor` family as the vendor dashboard and
 * quotation inbox. Scoping to the caller's own vendor lives in the service, so a
 * route re-mounted without this guard still cannot return another vendor's
 * figures.
 */
router.use(apiLimiter, requireAuth, requireRole("vendor_user"));

router.get("/summary", analytics.summary);
router.get("/attention", analytics.attention);
router.get("/history", analytics.history);

export default router;
