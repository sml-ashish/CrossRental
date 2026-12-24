import { Request, Response } from "express";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import { ACCEPTED_UPLOAD_LABEL, validateUpload } from "../middleware/upload";
import * as threads from "../services/thread.service";
import { awardQuotation } from "../services/award.service";
import type { ActorInput } from "../services/thread.service";

/** HTTP shaping only. The service owns access, turns, warnings and versions. */

function actorOf(req: Request): ActorInput {
  const user = (req as AuthedRequest).user;
  if (!user) throw AppError.unauthorized();
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    vendorId: user.vendorId,
  };
}

function param(req: Request, key: string): string {
  const value = req.params[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw AppError.badRequest(`Missing ${key}`);
  }
  return value.trim();
}

export const listForRfq = asyncHandler(async (req: Request, res: Response) => {
  res.json(await threads.listThreads(param(req, "rfqId"), actorOf(req)));
});

/**
 * Cranes the vendor may choose from when quoting outside SML's shortlist.
 * Returns every active crane held by an approved vendor, not just the caller's.
 */
export const candidates = asyncHandler(async (req: Request, res: Response) => {
  res.json(await threads.quoteCandidates(param(req, "rfqId"), actorOf(req)));
});

/**
 * Starts a quote on a crane the vendor chose itself. Any existing active crane
 * record is accepted; SML's tagged cranes remain the default, not the boundary.
 */
export const start = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await threads.startVendorThread(param(req, "rfqId"), actorOf(req), req.body));
});

export const get = asyncHandler(async (req: Request, res: Response) => {
  res.json(await threads.getThread(param(req, "id"), actorOf(req)));
});

export const craneCheck = asyncHandler(async (req: Request, res: Response) => {
  res.json(await threads.craneQuoteCheck(param(req, "id"), actorOf(req)));
});

export const preview = asyncHandler(async (req: Request, res: Response) => {
  res.json(await threads.previewOffer(param(req, "id"), actorOf(req), req.body));
});

/**
 * All offers arrive at the one documented endpoint. The action is derived from
 * the caller's role and the thread's turn, never trusted from the body — except
 * the explicit SML-only `log_vendor_offer` action.
 */
const OFFER_ACTIONS = ["send_quote", "update_offer", "counter", "edit_counter"];

export const postOffer = asyncHandler(async (req: Request, res: Response) => {
  const id = param(req, "id");
  const actor = actorOf(req);
  const sml = actor.role === "admin_user" || actor.role === "sales_user";
  const requested = typeof req.body?.action === "string" ? req.body.action : undefined;
  // An offer SML types in for the vendor is the vendor's offer, whether it says so
  // with the explicit action or by flagging it "on behalf of the vendor".
  if (sml && (requested === "log_vendor_offer" || (requested === undefined && req.body?.onBehalfOfVendor === true))) {
    res.status(201).json(await threads.appendOffer(id, actor, "log_vendor_offer", req.body));
    return;
  }
  await threads.assertThreadRfqOpen(id, actor);
  const detail = await threads.getThread(id, actor);
  const allowed = detail.thread.allowedActions;
  const current = detail.thread.currentOffer;
  // With no action named, only the one unambiguous move is assumed. A vendor
  // whose own offer is with SML has to say it is updating it.
  const fallback = sml
    ? detail.thread.status === "WAITING_FOR_SML"
      ? "counter"
      : "edit_counter"
    : !current
      ? "send_quote"
      : current.offeredBy === "SML"
        ? "counter"
        : undefined;
  const action = requested ?? fallback;
  if (!action || !OFFER_ACTIONS.includes(action) || !allowed.includes(action)) {
    // A named action that is not open right now is refused, never swapped for
    // another one: a vendor "sending" a quote on SML's turn must not become an update.
    const message =
      action === "send_quote" && current
        ? "This crane quote already has an open offer."
        : "This action is not available on this crane quote.";
    res.status(409).json({ error: message, code: "NOT_YOUR_TURN" });
    return;
  }
  res.status(201).json(
    await threads.appendOffer(id, actor, action as Parameters<typeof threads.appendOffer>[2], req.body),
  );
});

export const updateOffer = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await threads.appendOffer(param(req, "id"), actorOf(req), "update_offer", req.body));
});

export const counter = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await threads.appendOffer(param(req, "id"), actorOf(req), "counter", req.body));
});

export const editCounter = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await threads.appendOffer(param(req, "id"), actorOf(req), "edit_counter", req.body));
});

export const logVendorOffer = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(
    await threads.appendOffer(param(req, "id"), actorOf(req), "log_vendor_offer", req.body),
  );
});

/**
 * The vendor's quote document for a logged offer. Uploaded before the offer is
 * saved; the offer body then carries the returned reference.
 */
export const quoteDocument = asyncHandler(async (req: Request, res: Response) => {
  const file = validateUpload(req.file ?? undefined);
  if (!file) {
    throw AppError.badRequest(`Attach a ${ACCEPTED_UPLOAD_LABEL} quote document`);
  }
  res.status(201).json(await threads.uploadQuoteDocument(param(req, "id"), file, actorOf(req)));
});

/** Downloads a quotation attachment to whoever can read the thread. */
export const downloadAttachment = asyncHandler(async (req: Request, res: Response) => {
  const { attachment, buffer } = await threads.downloadAttachment(
    param(req, "id"),
    param(req, "attachmentId"),
    actorOf(req),
  );
  res.setHeader("Content-Type", attachment.mimeType ?? "application/octet-stream");
  res.setHeader("Content-Length", String(buffer.length));
  res.setHeader("Content-Disposition", `attachment; filename="${attachment.fileName.replace(/"/g, "")}"`);
  res.send(buffer);
});

/**
 * One endpoint, two different decisions.
 *
 * A vendor accepting SML's counter is recorded and sent back to SML; it must
 * not book a crane. Only SML's acceptance reaches the shared award path. The
 * version check happens before any booking or email, and the thread is marked
 * awarded only after the award itself has committed.
 */
export const accept = asyncHandler(async (req: Request, res: Response) => {
  const id = param(req, "id");
  const actor = actorOf(req);
  if (actor.role === "vendor_user") {
    res.json(await threads.acceptCounter(id, actor, req.body));
    return;
  }
  const prepared = await threads.prepareAccept(id, actor, req.body);
  const result = await awardQuotation(prepared.rfqId, prepared.quotationId, req.body, actor);
  await threads.markThreadAwarded(id, prepared.expectedVersion);
  res.json({ result });
});

export const reject = asyncHandler(async (req: Request, res: Response) => {
  res.json(await threads.rejectThread(param(req, "id"), actorOf(req), req.body));
});

export const withdraw = asyncHandler(async (req: Request, res: Response) => {
  res.json(await threads.closeThread(param(req, "id"), actorOf(req), "withdraw", req.body));
});

export const decline = asyncHandler(async (req: Request, res: Response) => {
  res.json(await threads.closeThread(param(req, "id"), actorOf(req), "decline", req.body));
});

export const close = asyncHandler(async (req: Request, res: Response) => {
  res.json(await threads.closeThread(param(req, "id"), actorOf(req), "close", req.body));
});
