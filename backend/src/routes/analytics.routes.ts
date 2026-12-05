import { Router } from "express";
import * as analytics from "../controllers/analytics.controller";
import { requireAuth, requireRole } from "../middleware/auth";
import { apiLimiter } from "../middleware/rateLimiter";

const router = Router();

/**
 * /api/analytics — read-only.
 *
 * Admin and Sales only. A Sales user is narrowed to their own RFQs inside the
 * analytics service; management viewers are deliberately excluded because the
 * module exposes sales-user performance and vendor negotiation detail.
 */
router.use(
  apiLimiter,
  requireAuth,
  requireRole("admin_user", "sales_user"),
);

router.get("/summary", analytics.summary);
router.get("/conversion", analytics.conversion);
router.get("/vendors", analytics.vendors);
router.get("/coverage", analytics.coverage);
router.get("/tat", analytics.tat);
router.get("/lost", analytics.lost);
router.get("/negotiation", analytics.negotiation);
router.get("/sales-users", analytics.salesUsers);

export default router;
