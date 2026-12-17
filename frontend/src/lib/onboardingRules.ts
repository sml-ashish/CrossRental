import type { OnboardingForm } from "@/lib/onboarding";

/**
 * The onboarding form's format rules, checked in the browser while the vendor
 * types (after a short pause), so a mistake shows without leaving the field.
 *
 * These mirror the server's rules in backend/src/validation/vendorFields.ts and
 * the onboarding schema in backend/src/services/onboarding.service.ts, with the
 * same messages. The server stays the authority: it re-checks every field when
 * the vendor leaves it, on Next and on Submit, and it alone runs the checks that
 * need the database (PAN, GSTIN or email already registered). Change a rule in
 * both places.
 */

const PAN_PATTERN = /^[A-Z]{5}\d{4}[A-Z]$/;
const GSTN_PATTERN = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;
const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const CIN_PATTERN = /^[LUu]\d{5}[A-Z\d]{2}\d{4}[A-Z\d]{3}[A-Z\d]{6}$/;
const PHONE_PATTERN = /^[1-9]\d{5,14}$/;
const MOBILE_PATTERN = /^[1-9]\d{9}$/;
const TEXT_ONLY_PATTERN = /^[\p{L}\p{M}\s]+$/u;
const HOUSE_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 /\-.,#]*$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalise = (value: string) => value.trim().toUpperCase().replace(/\s+/g, "");

function normaliseMobile(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

function textOnly(label: string, max: number) {
  return (value: string): string | null => {
    const v = value.trim();
    if (v.length < 2) return `${label} is required`;
    if (v.length > max) return `${label} must be ${max} characters or fewer`;
    if (!TEXT_ONLY_PATTERN.test(v)) return `${label} must contain only letters and spaces`;
    return null;
  };
}

const PLACE_NAME_PATTERN = /^(?=.*\p{L})[\p{L}\p{M}\d\s.'&(),-]+$/u;

function placeName(label: string, max: number) {
  return (value: string): string | null => {
    const v = value.trim();
    if (v.length < 2) return `${label} is required`;
    if (v.length > max) return `${label} must be ${max} characters or fewer`;
    if (!PLACE_NAME_PATTERN.test(v)) return `${label} can use letters, numbers, spaces and - . ' & ( ) only`;
    return null;
  };
}

/** An optional field: blank is fine, anything typed must match. */
function optional(check: (value: string) => string | null) {
  return (value: string) => (value.trim() === "" ? null : check(value));
}

function notFuture(value: string): string | null {
  if (value.trim() === "") return "Enter the date";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return "Enter a valid date";
  return parsed <= Date.now() + 24 * 60 * 60 * 1000 ? null : "Date cannot be in the future";
}

const phone = (value: string) =>
  value.trim() === ""
    ? "Telephone is required"
    : PHONE_PATTERN.test(value.replace(/\s+/g, ""))
      ? null
      : "Enter the telephone number as digits only, without a leading 0 or symbols";

const mobile = (value: string) =>
  value.trim() === ""
    ? "Mobile number is required"
    : MOBILE_PATTERN.test(normaliseMobile(value))
      ? null
      : "Enter a 10-digit mobile number without a leading zero";

const email = (value: string) => (EMAIL_PATTERN.test(value.trim()) ? null : "Enter a valid email address");

const RULES: Partial<Record<keyof OnboardingForm, (value: string) => string | null>> = {
  name: textOnly("Name as per PAN / GST", 200),
  houseNumber: optional((v) => {
    if (v.trim().length > 10) return "House number must be 10 characters or fewer";
    return HOUSE_NUMBER_PATTERN.test(v.trim()) ? null : "Use letters, numbers and / - , . # only";
  }),
  city: placeName("City", 35),
  district: placeName("District", 35),
  pincode: (v) => (v.trim() === "" ? "Pincode is required" : /^[1-9]\d{5}$/.test(v.trim()) ? null : "Enter a 6-digit pincode"),
  tan: optional((v) =>
    /^[A-Z]{4}\d{5}[A-Z]$/.test(normalise(v)) ? null : "TAN must be 4 letters, 5 digits, then 1 letter (e.g. PNEA12345B)",
  ),
  telephone: phone,
  pan: (v) =>
    PAN_PATTERN.test(normalise(v)) ? null : "PAN must be 5 letters, 4 digits, then 1 letter (e.g. ABCDE1234F)",
  gstn: optional((v) => {
    const n = normalise(v);
    if (n.length !== 15) return "GSTIN must be exactly 15 characters";
    return GSTN_PATTERN.test(n) ? null : "That is not a valid GSTIN";
  }),
  cin: optional((v) =>
    CIN_PATTERN.test(normalise(v)) ? null : "A CIN has 21 characters, for example U12345MH2020PTC123456",
  ),
  msmeExemptionDate: optional(notFuture),
  tdsCertificateNo: optional((v) =>
    /^[A-Z0-9]{10}$/.test(normalise(v))
      ? null
      : "Wrong format: the TDS certificate number must be exactly 10 letters or digits, as printed on the certificate",
  ),
  tdsRatePercent: optional((v) => {
    const n = Number(v);
    if (Number.isNaN(n) || n < 0 || n > 100) return "Enter a rate from 0 to 100";
    return /^\d+(\.\d{1,2})?$/.test(v.trim()) ? null : "Use at most two decimals";
  }),
  tdsExemptionAmount: optional((v) => (Number(v) >= 0 ? null : "The amount cannot be negative")),
  tdsValidFrom: optional(notFuture),
  tdsValidTo: optional(notFuture),
  bankAccountHolderName: textOnly("Account holder name", 55),
  bankName: (v) => (v.trim().length >= 2 ? null : "Bank name is required"),
  bankBranch: textOnly("Branch", 200),
  bankAccountNo: optional((v) =>
    /^\d{9,18}$/.test(v.replace(/\s+/g, "")) ? null : "Enter the account number as 9 to 18 digits",
  ),
  bankIfsc: optional((v) =>
    IFSC_PATTERN.test(normalise(v)) ? null : "IFSC must be 4 letters, then 0, then 6 characters (e.g. HDFC0001234)",
  ),
  bankMicr: optional((v) => (/^\d{9}$/.test(v.replace(/\s+/g, "")) ? null : "MICR must be exactly 9 digits")),
  declarationName: textOnly("Your name", 200),
  declarationDesignation: textOnly("Designation", 200),
  declarationDate: notFuture,
};

/**
 * The format problem with one field, by its error path ("pan",
 * "contacts.1.mobile"), or null when its value is fine so far. Fields with no
 * browser rule (choices, checkboxes, uploads) return null.
 */
export function liveFieldError(form: OnboardingForm, path: string): string | null {
  const contact = /^contacts\.(\d+)\.(name|mobile|telephone|email)$/.exec(path);
  if (contact) {
    const index = Number(contact[1]);
    const c = form.contacts[index];
    if (!c) return null;
    switch (contact[2]) {
      case "name":
        return textOnly("Contact name", 200)(c.name);
      case "mobile":
        return mobile(c.mobile);
      case "telephone":
        return optional(phone)(c.telephone);
      case "email":
        if (c.email.trim() === "") {
          return c.isPrimary ? "The primary contact needs an email — it becomes the portal login" : null;
        }
        return email(c.email);
    }
  }
  const rule = RULES[path as keyof OnboardingForm];
  const value = form[path as keyof OnboardingForm];
  return rule && typeof value === "string" ? rule(value) : null;
}

/**
 * A mobile number as typed or pasted, reduced to its 10 digits: anything that
 * is not a digit is dropped, a pasted +91 or leading 0 is removed, and no more
 * than 10 digits are kept.
 */
export function mobileDigits(value: string): string {
  let digits = value.replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length > 10 && digits.startsWith("0")) digits = digits.slice(1);
  return digits.slice(0, 10);
}

/**
 * A landline as typed or pasted: an STD code and number, at most 10 digits.
 * Anything that is not a digit is dropped, and a pasted +91 or the STD code's
 * leading 0 is removed (020-2747 0000 becomes 2027470000), as the server wants.
 */
export function telephoneDigits(value: string): string {
  let digits = value.replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
  digits = digits.replace(/^0+/, "");
  return digits.slice(0, 10);
}
