import { Request, Response } from "express";
import { asyncHandler } from "../middleware/asyncHandler";
import { authenticateApiKey, createInvitationFromApi } from "../services/apiKey.service";
import { ingestSalesforceEnquiries } from "../services/salesforceInbound.service";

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

/**
 * POST /api/integrations/enquiries
 *
 * Salesforce pushes enquiries (Opportunities with their line items). Same
 * API-key auth as the vendor-invitations endpoint. Body:
 * { "Opportunities": [ { Id, SM_...__c, OpportunityLineItems: [ ... ] } ] }.
 * Each opportunity is mapped onto an enquiry; a retried push for an Id that
 * was already ingested returns the existing enquiry instead of duplicating.
 *
 * HTTP status: 201 = all created, 200 = all already existed, 207 = mixed
 * (some created/existing, some failed), 400 = all failed. Each result carries
 * structured field-level errors in `errors[]` for Salesforce to act on.
 */
export const pushSalesforceEnquiries = asyncHandler(async (req: Request, res: Response) => {
  const result = await ingestSalesforceEnquiries(req);
  const created = result.results.filter((r) => r.status === "created").length;
  const existing = result.results.filter((r) => r.status === "existing").length;
  const errors = result.results.filter((r) => r.status === "error").length;
  const total = result.results.length;

  // HTTP status reflects the overall outcome so Salesforce knows whether to
  // retry: 201 = all created, 200 = all already existed (idempotent), 207 =
  // mixed results, 400 = all failed validation.
  let status: number;
  if (errors === 0 && created > 0) status = 201;
  else if (errors === 0 && existing > 0) status = 200;
  else if (errors > 0 && (created > 0 || existing > 0)) status = 207;
  else status = 400;

  res.status(status).json({
    ...result,
    summary: { total, created, existing, errors },
  });
});
