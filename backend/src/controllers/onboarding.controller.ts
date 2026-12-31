import { Request, Response } from "express";
import { citiesWithDistricts } from "../lib/cityList";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import { prisma } from "../lib/database";
import { AuthedRequest, isVpInviteStaff } from "../middleware/auth";
import { assertOwnInvitedVendor } from "../services/vpInvites.service";
import { uploadedFile, validateUpload } from "../middleware/upload";
import {
  checkOnboardingStep,
  withdrawSubmission,
  isEditableStatus,
  loadVendorDraft,
  REQUIRED_DOCUMENTS,
  shapeDraft,
  REQUIRED_DOCUMENT_LABELS,
  saveDraft,
} from "../services/onboarding.service";
import {
  listOnboardingDocuments,
  readOnboardingDocument,
  uploadOnboardingDocument,
} from "../services/documents.service";
import { describeCorrectionFields } from "../utils/correctionFields";

/**
 * Onboarding endpoints (brief 7.2), for the signed-in vendor.
 *
 * The vendor is always taken from the session, never from the request body,
 * so a vendor cannot ask for another vendor's draft by passing a vendorId.
 * (Registration links that worked without an account were retired when logins
 * started being created at invitation.)
 */

interface Scope {
  vendorId: string;
  actor: AuthedRequest["user"];
  ipAddress?: string;
  /** True when VP staff are filling the form for a vendor they invited. */
  assisted: boolean;
}

async function scopeOf(req: Request): Promise<Scope> {
  const user = (req as AuthedRequest).user;
  if (!user) throw AppError.unauthorized();
  if (user.role === "vendor_user") {
    if (!user.vendorId) throw AppError.forbidden("Your account is not linked to a vendor");
    // Always the session's vendor — a vendor_user can never pass another vendorId.
    return { vendorId: user.vendorId, actor: user, ipAddress: req.ip, assisted: false };
  }

  const vendorId = typeof req.params.vendorId === "string" ? req.params.vendorId : "";
  if (!vendorId || !isVpInviteStaff(user)) {
    // Internal users have no implicit onboarding draft of their own.
    throw AppError.forbidden("Use the vendor detail page to edit a registration");
  }
  // Assisted onboarding: only for a vendor this SPOC/admin invited. 404 otherwise.
  await assertOwnInvitedVendor(user.id, vendorId);
  return { vendorId, actor: user, ipAddress: req.ip, assisted: true };
}

// --- reads ------------------------------------------------------------------

export const getOnboarding = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeOf(req);
  const { vendorId } = scope;
  const [draft, documents, invitation, vendor] = await Promise.all([
    loadVendorDraft(vendorId),
    listOnboardingDocuments(vendorId),
    prisma.vendorInvitation.findFirst({
      where: { vendorId },
      orderBy: { createdAt: "desc" },
      select: { companyName: true, contactName: true, email: true, contactNumber: true },
    }),
    prisma.vendor.findUnique({ where: { id: vendorId }, select: { vendorCode: true } }),
  ]);
  if (!draft) throw AppError.notFound("Onboarding record not found");

  return res.json({
    vendorId,
    vendorCode: vendor?.vendorCode ?? null,
    // What SML typed when inviting, for the form's first open.
    prefill: {
      companyName: invitation?.companyName ?? null,
      contactName: invitation?.contactName ?? null,
      email: invitation?.email ?? null,
      contactNumber: invitation?.contactNumber ?? null,
    },
    status: draft.onboardingStatus,
    rejectionRemarks:
      draft.onboardingStatus === "CORRECTION_REQUESTED" || draft.onboardingStatus === "REJECTED"
        ? (draft.decisions[0]?.remarks ?? draft.adminRemarks)
        : null,
    // The fields SML ticked when they sent the form back, with the names the
    // form shows. Only meaningful while a correction is open.
    correctionFields:
      draft.onboardingStatus === "CORRECTION_REQUESTED"
        ? describeCorrectionFields(draft.decisions[0]?.correctionFields ?? [])
        : [],
    canEdit: isEditableStatus(draft.onboardingStatus),
    // Shaped for the form: blanks instead of nulls. Staff in assisted mode never
    // receive decrypted bank credentials — only the mask, and bankDataFrom keeps
    // the stored values when the fields are left blank.
    draft: {
      ...shapeDraft(draft),
      ...(scope.assisted ? { bankAccountNo: "", bankIfsc: "" } : {}),
    },
    documents,
    missingDocuments: requiredMissing(documents.map((d) => d.docType)),
  });
});

/**
 * The state list for the registration form.
 *
 * The authenticated `/vendors/reference-data` also returns crane types, which
 * are not needed to register and are not worth exposing on a public route.
 * States are public reference data — the same rows the fleet filters use — so
 * they are safe to serve without a session.
 */
export const getReferenceData = asyncHandler(async (_req: Request, res: Response) => {
  const states = await prisma.state.findMany({
    orderBy: { name: "asc" },
    select: { code: true, name: true },
  });
  res.json({ states });
});

/**
 * Town and district suggestions for the onboarding address, for one state.
 * Public like the states list: the form needs it before sign-in data loads,
 * and it is reference data only.
 */
export const getCitySuggestions = asyncHandler(async (req: Request, res: Response) => {
  const state = typeof req.query["state"] === "string" ? req.query["state"].trim().toUpperCase() : "";
  if (!/^[A-Z]{2}$/.test(state)) throw AppError.badRequest("Choose a state first");
  res.json({ cities: citiesWithDistricts(state) });
});

/** The form's document checklist, for rendering before anything is uploaded. */
export const getDocumentTypes = asyncHandler(async (_req: Request, res: Response) => {
  res.json({
    required: REQUIRED_DOCUMENTS.map((docType) => ({
      docType,
      label: REQUIRED_DOCUMENT_LABELS[docType],
      required: true,
    })),
    optional: [{ docType: "OTHER", label: REQUIRED_DOCUMENT_LABELS.OTHER ?? "Other document", required: false }],
  });
});

// --- writes -----------------------------------------------------------------

export const saveOnboardingDraft = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeOf(req);

  const result = await saveDraft({
    vendorId: scope.vendorId,
    input: req.body,
    mode: "draft",
    actor: scope.actor,
    ipAddress: scope.ipAddress,
  });

  res.json(result);
});

export const submitOnboarding = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeOf(req);

  const result = await saveDraft({
    vendorId: scope.vendorId,
    input: req.body,
    mode: "submit",
    actor: scope.actor,
    ipAddress: scope.ipAddress,
  });

  res.json(result);
});

/** The vendor takes back a submitted registration to make changes. */
export const withdrawOnboarding = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeOf(req);
  res.json(await withdrawSubmission({ vendorId: scope.vendorId, actor: scope.actor, ipAddress: scope.ipAddress }));
});

/** "Next" on the form: checks one step with the submit rules, saves nothing. */
export const checkOnboardingStepHandler = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeOf(req);
  res.json(
    await checkOnboardingStep({
      vendorId: scope.vendorId,
      step: typeof req.params.step === "string" ? req.params.step : "",
      input: req.body,
    }),
  );
});

// --- documents --------------------------------------------------------------

export const uploadDocument = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeOf(req);
  const vendorId = scope.vendorId;

  const docType = typeof req.params.docType === "string" ? req.params.docType : "";
  const file = uploadedFile(req);
  const validated = validateUpload(file);
  if (!validated) throw AppError.badRequest("No file was uploaded");

  const document = await uploadOnboardingDocument({
    vendorId,
    docType,
    buffer: validated.buffer,
    fileName: validated.fileName,
    mimeType: validated.mimeType,
    uploadedBy: scope.actor.id,
  });

  res.status(201).json({ document });
});

export const downloadDocument = asyncHandler(async (req: Request, res: Response) => {
  const { vendorId } = await scopeOf(req);

  const docType = typeof req.params.docType === "string" ? req.params.docType : "";
  const file = await readOnboardingDocument({ vendorId, docType });

  res.setHeader("Content-Type", file.mimeType);
  res.setHeader("Content-Length", String(file.buffer.length));
  // Force a download rather than rendering the file inline in a browser tab,
  // so an uploaded document cannot execute in the portal's origin.
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${file.fileName.replace(/"/g, "")}"`,
  );
  res.send(file.buffer);
});

function requiredMissing(uploaded: string[]): string[] {
  const have = new Set(uploaded);
  return REQUIRED_DOCUMENTS.filter((docType) => !have.has(docType));
}