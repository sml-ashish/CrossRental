import {
  RFQ_LINE_FIELD_KEYS,
  type RfqLineFieldKey,
} from "../validation/enquiryFields";

/**
 * The optional fields copied into an RFQ.
 *
 * Since 2026-12-22 the terms and scopes live on the enquiry header (shared by
 * every line); only the requirement fields stay on the line. The picker's keys
 * and the RFQ columns do not always share a name, so this is the one place that
 * maps them. Creation and draft editing both call it: a selection must mean the
 * same thing before and after an RFQ is sent, and a second copy of this table
 * would drift the first time a field was added.
 *
 * Every read function receives one merged row: the line's own fields spread
 * together with the enquiry header's terms, so a pair can read either source
 * by name.
 */

type LineRow = Record<string, unknown>;
type RfqValues = Record<string, unknown>;
type ExtraTerms = Record<string, string | number | boolean | null>;

/** Only the line columns the picker can copy, shared by create and draft edit. */
export const RFQ_LINE_FIELD_SELECT = {
  applicationDescription: true,
  liftLoadT: true,
  liftHeightM: true,
  craneConfiguration: true,
} as const;

/** The enquiry-header columns the picker can copy (the shared terms and scopes). */
export const RFQ_HEADER_TERMS_SELECT = {
  workingDaysPerMonth: true,
  otCharges: true,
  breakdownTerms: true,
  dieselScope: true,
  workingHoursShift: true,
  craneAgeCriteriaYears: true,
  supportCraneScope: true,
  steelMatsGroundPrepScope: true,
  ehsHrCompliance: true,
  insuranceTerms: true,
  additionalManpowerScope: true,
  rowScope: true,
  specialRemarks: true,
} as const;

interface FieldPair {
  key: RfqLineFieldKey;
  column: string;
  read: (line: LineRow) => unknown;
}

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s === "" ? null : s;
}

function hasValue(value: unknown): boolean {
  return text(value) !== null || num(value) !== null;
}

const FIELD_PAIRS: FieldPair[] = [
  { key: "applicationDescription", column: "applicationDescription", read: (l) => l.applicationDescription },
  { key: "liftLoadT", column: "liftLoadT", read: (l) => num(l.liftLoadT) },
  { key: "liftHeightM", column: "liftHeightM", read: (l) => num(l.liftHeightM) },
  { key: "craneConfiguration", column: "configuration", read: (l) => l.craneConfiguration },
  { key: "workingDaysPerMonth", column: "workingDaysPerMonth", read: (l) => num(l.workingDaysPerMonth) },
  { key: "otCharges", column: "otCharges", read: (l) => l.otCharges },
  { key: "breakdownTerms", column: "breakdownTerms", read: (l) => l.breakdownTerms },
  { key: "dieselScope", column: "dieselScope", read: (l) => l.dieselScope },
  { key: "workingHoursShift", column: "workingHoursShift", read: (l) => l.workingHoursShift },
  { key: "craneAgeCriteriaYears", column: "craneAgeCriteriaYears", read: (l) => num(l.craneAgeCriteriaYears) },
  { key: "supportCraneScope", column: "supportCrane", read: (l) => l.supportCraneScope },
  { key: "steelMatsGroundPrepScope", column: "steelMatsGroundPrep", read: (l) => l.steelMatsGroundPrepScope },
  { key: "ehsHrCompliance", column: "ehsHrRequirements", read: (l) => l.ehsHrCompliance },
  { key: "insuranceTerms", column: "insuranceTerms", read: (l) => l.insuranceTerms },
];

const EXTRA_PAIRS: FieldPair[] = [
  { key: "additionalManpowerScope", column: "additionalManpowerScope", read: (l) => l.additionalManpowerScope },
  { key: "rowScope", column: "rowScope", read: (l) => l.rowScope },
  { key: "specialRemarks", column: "specialRemarks", read: (l) => l.specialRemarks },
];

/** The keys with a real value on the line — the options the picker can show. */
export function populatedRfqLineFields(line: LineRow): RfqLineFieldKey[] {
  return RFQ_LINE_FIELD_KEYS.filter(
    (key) =>
      hasValue([...FIELD_PAIRS, ...EXTRA_PAIRS].find((pair) => pair.key === key)?.read(line)),
  );
}

/**
 * Resolve the stored selection. Older callers omit it and keep the original
 * "copy everything populated" behaviour; an explicit empty list means the sales
 * user chose to send none of the optional fields.
 */
export function selectedRfqLineFields(
  line: LineRow,
  requested?: readonly RfqLineFieldKey[] | null,
): RfqLineFieldKey[] {
  return requested === undefined || requested === null
    ? populatedRfqLineFields(line)
    : [...requested];
}

/** Values copied from the line when an RFQ is first raised. */
export function createLineFieldPatch(
  line: LineRow,
  selected: readonly RfqLineFieldKey[],
): RfqValues {
  const keys = new Set<string>(selected);
  const patch: RfqValues = {};
  for (const pair of FIELD_PAIRS) {
    if (keys.has(pair.key)) patch[pair.column] = pair.read(line);
  }
  const extra: ExtraTerms = {};
  for (const pair of EXTRA_PAIRS) {
    if (keys.has(pair.key)) extra[pair.column] = text(pair.read(line));
  }
  patch.commercialTermsExtra = extra;
  return patch;
}

/**
 * Draft edit: apply a changed selection to the form's values.
 *
 * A newly included field takes its value from the line. A field that stays
 * selected keeps the sales user's edit, falling back to the line when the form
 * has nothing. A deselected field is nulled, so the vendor cannot keep seeing a
 * requirement SML removed.
 */
export function mergeLineFieldSelection(
  line: LineRow,
  values: RfqValues,
  selected: readonly RfqLineFieldKey[],
): RfqValues {
  const keys = new Set<string>(selected);
  const patch: RfqValues = {};
  for (const pair of FIELD_PAIRS) {
    if (!keys.has(pair.key)) {
      patch[pair.column] = null;
      continue;
    }
    const fromLine = pair.read(line);
    if (hasValue(values[pair.column])) continue;
    patch[pair.column] = fromLine;
  }

  const currentExtra =
    values.commercialTermsExtra && typeof values.commercialTermsExtra === "object"
      ? (values.commercialTermsExtra as ExtraTerms)
      : {};
  const extra: ExtraTerms = { ...currentExtra };
  for (const pair of EXTRA_PAIRS) {
    if (!keys.has(pair.key)) {
      delete extra[pair.column];
      continue;
    }
    if (!hasValue(extra[pair.column])) extra[pair.column] = text(pair.read(line));
  }
  patch.commercialTermsExtra = extra;
  return patch;
}
