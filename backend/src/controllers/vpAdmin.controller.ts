import { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import type { Actor } from "../services/rfq.service";
import { emailField, shortText } from "../validation/vendorFields";
import { createVpUser, listVpUsers, updateVpUser } from "../services/vpAdmin.service";

function actorOf(req: Request): Actor {
  const user = (req as AuthedRequest).user;
  if (!user) throw AppError.unauthorized();
  return { id: user.id, email: user.email, role: user.role, vendorId: user.vendorId };
}

const vpRole = z.enum(["admin_user", "spoc", "procurement_team", "gst_team", "ap_team"]);

const createUserSchema = z.object({
  email: emailField,
  fullName: shortText.max(120).optional(),
  role: vpRole,
});

const updateUserSchema = z
  .object({
    role: vpRole.optional(),
    isActive: z.boolean().optional(),
    fullName: shortText.max(120).nullable().optional(),
  })
  .refine(
    (body) => body.role !== undefined || body.isActive !== undefined || body.fullName !== undefined,
    { message: "Nothing to change" },
  );

export const listUsers = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ users: await listVpUsers() });
});

export const createUser = asyncHandler(async (req: Request, res: Response) => {
  const body = createUserSchema.parse(req.body);
  const user = await createVpUser(body, actorOf(req));
  res.status(201).json({ user });
});

export const updateUser = asyncHandler(async (req: Request, res: Response) => {
  const body = updateUserSchema.parse(req.body);
  const user = await updateVpUser(req.params.id ?? "", body, actorOf(req));
  res.json({ user });
});
