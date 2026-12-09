import { Request, Response } from "express";
import { asyncHandler } from "../middleware/asyncHandler";
import { authenticateApiKey, createInvitationFromApi } from "../services/apiKey.service";

/**
 * POST /api/integrations/vendor-invitations
 *
 * Called by another system, not by a person: it sends an API key, not a login.
 * Body: { "vendorName": "...", "emailAddress": "...", "contactNumber": "..." }
 */
export const pushVendorInvitation = asyncHandler(async (req: Request, res: Response) => {
  const caller = await authenticateApiKey(req);
  const result = await createInvitationFromApi(req.body, caller);
  res.status(201).json(result);
});
