/**
 * The fields SML can ask a vendor to correct, grouped as the onboarding form
 * presents them.
 *
 * The keys are the form's own field names, so the vendor screen can mark the
 * matching input without a second mapping. Document fields use the upload
 * keys (`panCopy`, `cancelledCheque`, ...), and `contacts` covers the whole
 * contact block because the number of contacts is not fixed.
 */

export type CorrectionStep = "company" | "registration" | "bank" | "declaration";

export interface CorrectionFieldOption {
  key: string;
  label: string;
  step: CorrectionStep;
}

export interface CorrectionFieldGroup {
  step: CorrectionStep;
  label: string;
  fields: CorrectionFieldOption[];
}

function group(
  step: CorrectionStep,
  label: string,
  fields: ReadonlyArray<readonly [key: string, fieldLabel: string]>,
): CorrectionFieldGroup {
  return {
    step,
    label,
    fields: fields.map(([key, fieldLabel]) => ({ key, label: fieldLabel, step })),
  };
}

/**
 * Sections and wording mirror the onboarding form (decided 2026-12-15): GST
 * first in Registration, then PAN/TAN/CIN, MSME and lower TDS. Each field keeps
 * its form step, which is how the vendor's correction panel groups them.
 */
export const CORRECTION_FIELD_GROUPS: CorrectionFieldGroup[] = [
  group("company", "Company details", [
    ["name", "Name as per PAN / GST"],
    ["natureOfCompany", "Nature of company"],
    ["street", "Street"],
    ["houseNumber", "House number"],
    ["stateCode", "State"],
    ["city", "City"],
    ["district", "District"],
    ["pincode", "Pincode"],
    ["telephone", "Telephone"],
  ]),
  group("company", "Primary and secondary contacts", [["contacts", "Primary and secondary contacts"]]),
  group("registration", "GST registration", [
    ["gstRegistered", "GST registered (Yes / No)"],
    ["gstn", "GSTIN"],
    ["gstRegistrationType", "GST registration type"],
    ["gstr1FilingFrequency", "GSTR-1 filing frequency"],
    ["gstCertificate", "GST certificate"],
  ]),
  group("registration", "PAN, TAN and CIN", [
    ["pan", "PAN"],
    ["panCopy", "PAN card copy"],
    ["tan", "TAN"],
    ["cin", "CIN"],
  ]),
  group("registration", "MSME registration", [
    ["msmeRegistered", "MSME registered (Yes / No)"],
    ["msmeRegNo", "MSME registration number"],
    ["msmeExemptionDate", "Exemption certificate date"],
    ["msmeCertificate", "MSME certificate"],
  ]),
  group("registration", "Lower TDS deduction", [
    ["tdsLowerDeduction", "Lower TDS deduction"],
    ["tdsCertificateNo", "TDS certificate number"],
    ["tdsRatePercent", "TDS rate (%)"],
    ["tdsExemptionAmount", "TDS exemption amount"],
    ["tdsValidFrom", "TDS valid from"],
    ["tdsValidTo", "TDS valid to"],
  ]),
  group("bank", "Bank details", [
    ["bankAccountHolderName", "Account holder name"],
    ["bankName", "Bank name"],
    ["bankBranch", "Branch"],
    ["bankAccountType", "Account type"],
    ["bankAccountNo", "Account number"],
    ["bankIfsc", "IFSC"],
    ["bankMicr", "MICR"],
    ["bankIban", "IBAN"],
    ["bankSwift", "SWIFT code"],
    ["cancelledCheque", "Cancelled cheque"],
  ]),
  group("declaration", "Declaration", [
    ["codeOfConductAccepted", "Declaration accepted"],
    ["declarationName", "Declared by (name)"],
    ["declarationDesignation", "Designation"],
    ["declarationDate", "Declaration date"],
  ]),
];

const FIELDS_BY_KEY = new Map(
  CORRECTION_FIELD_GROUPS.flatMap((group) => group.fields.map((field) => [field.key, field] as const)),
);

/**
 * The vendor answers that decide which parts of the form exist at all. Only a
 * vendor who says the company is GST-registered is shown the GSTIN, the type
 * and the certificate; the MSME and lower-TDS blocks work the same way.
 */
export interface CorrectionFieldContext {
  gstRegistered: boolean | null;
  msmeRegistered: boolean | null;
  tdsLowerDeduction: boolean | null;
}

/**
 * The fields that only appear once the matching answer is "yes". Anything not
 * in here is always on the form.
 */
const SHOWN_WHEN: Readonly<Record<string, (context: CorrectionFieldContext) => boolean>> = {
  gstn: (context) => context.gstRegistered === true,
  gstRegistrationType: (context) => context.gstRegistered === true,
  gstr1FilingFrequency: (context) => context.gstRegistered === true,
  gstCertificate: (context) => context.gstRegistered === true,
  msmeRegNo: (context) => context.msmeRegistered === true,
  msmeExemptionDate: (context) => context.msmeRegistered === true,
  msmeCertificate: (context) => context.msmeRegistered === true,
  tdsCertificateNo: (context) => context.tdsLowerDeduction === true,
  tdsRatePercent: (context) => context.tdsLowerDeduction === true,
  tdsExemptionAmount: (context) => context.tdsLowerDeduction === true,
  tdsValidFrom: (context) => context.tdsLowerDeduction === true,
  tdsValidTo: (context) => context.tdsLowerDeduction === true,
};

/**
 * The picker for one vendor: the same groups, minus the fields the vendor was
 * never shown. A company that did not tick GST-registered has no GSTIN on its
 * form, so offering "GSTIN" for correction would ask SML to fix a field that
 * does not exist. The vendor's own correction panel keeps using
 * `describeCorrectionFields`, because an already-sent request must stay
 * readable even after an answer changes.
 */
export function correctionFieldGroupsFor(context: CorrectionFieldContext): CorrectionFieldGroup[] {
  return CORRECTION_FIELD_GROUPS.map((group) => ({
    ...group,
    fields: group.fields.filter((field) => SHOWN_WHEN[field.key]?.(context) ?? true),
  })).filter((group) => group.fields.length > 0);
}

/** The known fields among `keys`, in the order given and without duplicates. */
export function describeCorrectionFields(keys: readonly string[]): CorrectionFieldOption[] {
  const seen = new Set<string>();
  const described: CorrectionFieldOption[] = [];
  for (const key of keys) {
    const field = FIELDS_BY_KEY.get(key);
    if (!field || seen.has(key)) continue;
    seen.add(key);
    described.push(field);
  }
  return described;
}

/** Keeps only the fields the form knows, so an old client cannot store a stray key. */
export function normaliseCorrectionFields(keys: readonly string[]): string[] {
  return describeCorrectionFields(keys).map((field) => field.key);
}

/** The list as one plain-text block for an email body. */
export function correctionFieldsText(keys: readonly string[]): string {
  const fields = describeCorrectionFields(keys);
  if (fields.length === 0) {
    return "(no specific field was ticked — the notes below explain what is needed)";
  }
  return fields.map((field) => `• ${field.label}`).join("\n");
}
