import { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import type { Actor } from "../services/rfq.service";
import { emailField, shortText } from "../validation/vendorFields";
import { createPortalAdmin, listPortalAdmins, updatePortalAdmin } from "../services/developer.service";

function actorOf(req: Request): Actor {
  const user = (req as AuthedRequest).user;
  if (!user) throw AppError.unauthorized();
  return { id: user.id, email: user.email, role: user.role, vendorId: user.vendorId };
}

const internalRole = z.enum(["admin_user", "sales_user"]);

const createUserSchema = z.object({
  email: emailField,
  fullName: shortText.max(120).optional(),
  crAccess: z.boolean().default(false),
  vpAccess: z.boolean().default(false),
});

const updateUserSchema = z
  .object({
    isActive: z.boolean().optional(),
    fullName: shortText.max(120).nullable().optional(),
    crAccess: z.boolean().optional(),
    vpAccess: z.boolean().optional(),
  })
  .refine(
    (body) =>
      body.isActive !== undefined ||
      body.fullName !== undefined ||
      body.crAccess !== undefined ||
      body.vpAccess !== undefined,
    { message: "Nothing to change" },
  );

export const listUsers = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ users: await listPortalAdmins() });
});

export const createUser = asyncHandler(async (req: Request, res: Response) => {
  const body = createUserSchema.parse(req.body);
  const user = await createPortalAdmin(body, actorOf(req));
  res.status(201).json({ user });
});

export const updateUser = asyncHandler(async (req: Request, res: Response) => {
  const body = updateUserSchema.parse(req.body);
  const user = await updatePortalAdmin(req.params.id ?? "", body, actorOf(req));
  res.json({ user });
});
