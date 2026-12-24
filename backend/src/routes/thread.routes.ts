import { Router } from "express";
import * as threads from "../controllers/thread.controller";
import { requireAuth } from "../middleware/auth";
import { apiLimiter } from "../middleware/rateLimiter";
import { uploadSingle } from "../middleware/upload";

const router = Router();

/**
 * /api/threads — the single quote-thread surface.
 *
 * Access is checked in the service: vendors see only their own thread, and
 * only the party whose turn it is may write. The same endpoints are used by both
 * audiences; `allowedActions` on each response tells the UI what to render.
 */
router.use(apiLimiter, requireAuth);

router.get("/:id", threads.get);
router.get("/:id/crane-check", threads.craneCheck);
router.post("/:id/offers/preview", threads.preview);
router.post("/:id/offers", threads.postOffer);
// The vendor's quote document for a logged offer, then the download of any
// quotation attachment to whoever can read the thread.
router.post("/:id/quote-document", uploadSingle("file"), threads.quoteDocument);
router.get("/:id/attachments/:attachmentId", threads.downloadAttachment);
router.post("/:id/accept", threads.accept);
router.post("/:id/reject", threads.reject);
router.post("/:id/withdraw", threads.withdraw);
router.post("/:id/decline", threads.decline);
router.post("/:id/close", threads.close);

export default router;
