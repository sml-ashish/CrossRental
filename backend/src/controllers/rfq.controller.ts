import { Request, Response } from "express";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import * as rfqs from "../services/rfq.service";
import type { Actor } from "../services/rfq.service";
import { awardQuotation } from "../services/award.service";
import { markQuotation } from "../services/quotation.service";
import { closeThreadForRejectedQuote } from "../services/thread.service";

/**
 * HTTP shaping for internal RFQ work (brief 7.9).
 *
 * No rules here. Every function in the service is internal-only and re-checks
 * that itself, so there is no route that reaches an RFQ operation with a vendor
 * token — and no way for a future route to forget the check.
 */

function actorOf(req: Request): Actor {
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

export const list = asyncHandler(async (req: Request, res: Response) => {
  const rows = await rfqs.listRfqs(req.query, actorOf(req));
  res.json({ rfqs: rows });
});

export const detail = asyncHandler(async (req: Request, res: Response) => {
  res.json({ rfq: await rfqs.getRfqDetail(param(req, "rfqId"), actorOf(req)) });
});

export const audit = asyncHandler(async (req: Request, res: Response) => {
  res.json(await rfqs.getRfqAudit(param(req, "rfqId"), actorOf(req)));
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json({ rfq: await rfqs.createRfq(req.body, actorOf(req)) });
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  res.json({
    rfq: await rfqs.updateRfq(param(req, "rfqId"), req.body, actorOf(req)),
  });
});

/** Candidate picker: matching vendor cranes grouped by vendor, nearest first. */
export const candidates = asyncHandler(async (req: Request, res: Response) => {
  res.json({
    candidates: await rfqs.getCandidates(
      param(req, "rfqId"),
      req.query,
      actorOf(req),
    ),
  });
});

/** Approved vendors with an active user — the picker's "everyone else" list. */
export const approvedVendors = asyncHandler(
  async (req: Request, res: Response) => {
    res.json({
      vendors: await rfqs.listApprovedVendors(req.query, actorOf(req)),
    });
  },
);

export const send = asyncHandler(async (req: Request, res: Response) => {
  res.json({
    result: await rfqs.sendRfq(param(req, "rfqId"), req.body, actorOf(req)),
  });
});

/** Remind one vendor on the RFQ about the cranes it has not quoted yet. */
export const remindVendor = asyncHandler(async (req: Request, res: Response) => {
  res.json({
    result: await rfqs.remindVendor(param(req, "rfqId"), param(req, "vendorId"), actorOf(req)),
  });
});

export const confirmSitePin = asyncHandler(
  async (req: Request, res: Response) => {
    res.json({
      rfq: await rfqs.confirmSitePin(
        param(req, "rfqId"),
        req.body,
        actorOf(req),
      ),
    });
  },
);

export const cancel = asyncHandler(async (req: Request, res: Response) => {
  res.json({
    result: await rfqs.cancelRfq(param(req, "rfqId"), req.body, actorOf(req)),
  });
});

/**
 * Award (brief 6.7): award a quotation, mark the rest Rejected, reserve the
 * crane, close the RFQ and email the vendors. The business rules live in
 * `award.service.ts`, which the later sales-side comparison screens will call
 * too; this handler only parses paths and shapes the response.
 */
export const award = asyncHandler(async (req: Request, res: Response) => {
  res.json({
    result: await awardQuotation(
      param(req, "rfqId"),
      param(req, "quotationId"),
      req.body,
      actorOf(req),
    ),
  });
});

/**
 * Reject a quotation (P3, BPD 6.15) with a reason. The rejection is final: the
 * quote's negotiation is closed and the vendor is told. The award outcomes stay
 * in `award.service.ts`. The services own the rules.
 */
export const mark = asyncHandler(async (req: Request, res: Response) => {
  const actor = actorOf(req);
  const result = await markQuotation(param(req, "rfqId"), param(req, "quotationId"), req.body, actor);
  await closeThreadForRejectedQuote(result.mark.threadId, actor, result.mark.reasonText);
  res.json({ result });
});
