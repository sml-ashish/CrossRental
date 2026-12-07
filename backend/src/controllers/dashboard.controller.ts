import { Request, Response } from "express";
import { asyncHandler } from "../middleware/asyncHandler";
import { salesDashboard } from "../services/dashboard.service";

/**
 * P5 dashboards: /api/dashboard/sales — the CR team's working list (admin too).
 */

export const sales = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ dashboard: await salesDashboard() });
});
