import { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import { AuthedRequest } from "../middleware/auth";
import { inviteVendorSchema } from "../validation/inviteFields";
import { inviteVendor } from "../services/onboarding.service";
import { resendRegistrationLink } from "../services/approval.service";
import { recordAudit } from "../services/audit.service";
import {
  assertOwnInvitedVendor,
  listOwnInvitedVendors,
} from "../services/vpInvites.service";

function actorOf(req: Request): AuthedRequest["user"] {
  const user = (req as AuthedRequest).user;
  if (!user) throw AppError.unauthorized();
  return user;
}

const vpInviteSchema = inviteVendorSchema.extend({
  /** SPOC's choice: invite the vendor to CrossRental (CR) or Vendor Portal (VP / SConnect). */
  portal: z.enum(["CR", "VP"]),
});

export const listInvites = asyncHandler(async (req: Request, res: Response) => {
  const actor = actorOf(req);
  res.json(await listOwnInvitedVendors(actor));
});

export const createInvite = asyncHandler(async (req: Request, res: Response) => {
  const actor = actorOf(req);
  const body = vpInviteSchema.parse(req.body);
  const result = await inviteVendor(
    { name: body.name, email: body.email, contactNumber: body.contactNumber },
    actor,
    body.portal,
  );
  res.status(result.createdVendor ? 201 : 200).json({ ...result, portal: body.portal });
});

export const resendInvite = asyncHandler(async (req: Request, res: Response) => {
  const actor = actorOf(req);
  const vendorId = typeof req.params.vendorId === "string" ? req.params.vendorId : "";
  await assertOwnInvitedVendor(actor.id, vendorId);
  const result = await resendRegistrationLink(vendorId, actor);
  await recordAudit({
    entity: "vendor",
    entityId: vendorId,
    action: "vp_invite_resent",
    newValue: { sent: result.sent, vendorCode: result.vendorCode },
    actor,
    ipAddress: req.ip,
  });
  res.json({ ...result, vendorId });
});
