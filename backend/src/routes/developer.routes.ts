import { Router } from "express";
import * as developer from "../controllers/developer.controller";
import * as settings from "../controllers/settings.controller";
import { requireAuth, requireDeveloper } from "../middleware/auth";
import { apiLimiter } from "../middleware/rateLimiter";

const router = Router();

/**
 * /api/developer — developer portal (env-listed DEVELOPER_EMAILS only).
 * Manages API integrations/keys, Salesforce integration audit logs, and
 * admin/user portal access (CR/VP flags) for both applications.
 */
router.use(apiLimiter, requireAuth, requireDeveloper);

router.get("/users", developer.listUsers);
router.post("/users", developer.createUser);
router.patch("/users/:id", developer.updateUser);

router.get("/api-keys", settings.showApiKeys);
router.post("/api-keys", settings.createKey);
router.patch("/api-keys/:id", settings.updateKey);
router.delete("/api-keys/:id", settings.deleteKey);

router.get("/integration-audit", settings.showIntegrationAudit);

export default router;
