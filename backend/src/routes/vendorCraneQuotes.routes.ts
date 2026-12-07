import { Router, type Request, type Response } from "express";
import { requireAuth, type AuthedRequest } from "../middleware/auth";
import { apiLimiter } from "../middleware/rateLimiter";
import { asyncHandler } from "../middleware/asyncHandler";
import { vendorCraneQuotes } from "../services/vendorCraneQuotes.service";

const router = Router();

/**
 * /api/vendor/crane-quotes — the vendor's own cranes across its live RFQs, with
 * the latest offer on each, for comparing and deciding (vendor only; the service
 * re-checks the role and scopes every row to the signed-in vendor).
 */
router.use(apiLimiter, requireAuth);

router.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const user = (req as AuthedRequest).user;
    res.json(
      await vendorCraneQuotes({
        id: user.id,
        email: user.email,
        role: user.role,
        vendorId: user.vendorId,
      }),
    );
  }),
);

export default router;
