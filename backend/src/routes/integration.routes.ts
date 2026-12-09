import { Router } from "express";
import * as integration from "../controllers/integration.controller";

const router = Router();

/**
 * /api/integrations: endpoints for other systems, authenticated with an API key
 * that an admin creates under Settings. The key is checked inside the handler,
 * so a bad key and a bad body are answered in one consistent shape.
 */
router.post("/vendor-invitations", integration.pushVendorInvitation);

export default router;
