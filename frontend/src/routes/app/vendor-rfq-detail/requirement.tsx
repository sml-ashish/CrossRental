import { Mail, MapPin, Phone } from "lucide-react";
import { formatCapacityT } from "@/lib/format";
import { extraTermRows, type VendorRfqDetail } from "@/lib/quotations";
import { mapsUrl } from "./rfq-utils";
import { Fact, FactGrid, WorkspaceSection } from "./workspace";

/**
 * Structured machine measures, in template order. Every row is an explicit
 * "null means not sent" value, so a field SML did not select is never shown to
 * the vendor — including through the derived jib-length fit check.
 */
function machineMeasureRows(rfq: VendorRfqDetail["rfq"]): Array<[string, string]> {
  const rows: Array<[string, string | null]> = [
    ["Weight to be lifted", rfq.liftLoadT !== null ? formatCapacityT(rfq.liftLoadT) : null],
    ["Height to be lifted", rfq.liftHeightM !== null ? `${rfq.liftHeightM} m` : null],
    ["Working radius", rfq.workingRadiusM !== null ? `${rfq.workingRadiusM} m` : null],
    ["Main boom required", rfq.mainBoomM !== null ? `${rfq.mainBoomM} m` : null],
    ["Fixed jib required", rfq.fixedJibM !== null ? `${rfq.fixedJibM} m` : null],
    ["Luffing jib required", rfq.luffingJibM !== null ? `${rfq.luffingJibM} m` : null],
    ["Wind jib required", rfq.windJibM !== null ? `${rfq.windJibM} m` : null],
    ["Jib length required", rfq.jibLengthM !== null ? `${rfq.jibLengthM} m` : null],
  ];
  return rows.filter((row): row is [string, string] => row[1] !== null);
}

export type RequirementView = "requirement" | "terms";

/** How many commercial-term rows SML sent, for the sub-tab count. */
export function commercialTermCount(rfq: VendorRfqDetail["rfq"]): number {
  const { costs, operations, compliance } = termGroupsOf(rfq);
  return costs.length + operations.length + compliance.length;
}

/**
 * The requirement below the fact strip, split like SML's overview: the
 * "Requirement" sub-tab holds SML's note, the machine and job, and the SML
 * contact; "Commercial terms" holds the terms. The crane, site, start and
 * duration are already in the fact strip above, so they are not repeated.
 */
export function RequirementFull({
  rfq,
  view,
  canQuote,
  onQuote,
}: {
  rfq: VendorRfqDetail["rfq"];
  view: RequirementView;
  canQuote: boolean;
  onQuote: () => void;
}) {
  const { costs, operations, compliance } = termGroupsOf(rfq);
  const hasTerms = costs.length + operations.length + compliance.length > 0;
  const hasMachine =
    rfq.capacityNote || rfq.configuration || machineMeasureRows(rfq).length > 0;
  const hasJob = rfq.applicationDescription || rfq.loadDescription;
  const hasContact = Boolean(rfq.smlContact.name || rfq.smlContact.email || rfq.smlContact.mobile);

  if (view === "terms") {
    return hasTerms ? (
      <WorkspaceSection
        index="01"
        title="Commercial terms"
      >
        <div className="space-y-5">
          <TermGroup title="Costs and scope" rows={costs} />
          <TermGroup title="Operations" rows={operations} />
          <TermGroup title="Compliance and payment" rows={compliance} />
        </div>
      </WorkspaceSection>
    ) : (
      <p className="px-4 py-8 text-[15px] text-slate-500 sm:px-6 2xl:text-[16px]">
        SML did not add any commercial terms to this RFQ.
      </p>
    );
  }

  let index = 0;
  const next = () => String(++index).padStart(2, "0");

  return (
    <div>
      {rfq.notes ? (
        <div className="px-4 pb-4 sm:px-6">
          <SmlNote text={rfq.notes} />
        </div>
      ) : null}

      {hasMachine || hasJob ? (
        <WorkspaceSection index={next()} title="Machine and job" description="What the lift involves.">
          <div className="space-y-5">
            {hasMachine ? (
              <Group
                title="Machine"
                facts={[
                  ...(rfq.capacityNote ? [{ label: "Capacity note", value: rfq.capacityNote, wide: true }] : []),
                  ...(rfq.configuration ? [{ label: "Configuration", value: rfq.configuration, wide: true }] : []),
                  ...machineMeasureRows(rfq).map(([label, value]) => ({ label, value })),
                ]}
              />
            ) : null}
            {hasJob ? (
              <Group
                title="Job"
                facts={[
                  ...(rfq.applicationDescription
                    ? [{ label: "Application", value: rfq.applicationDescription, wide: true }]
                    : []),
                  ...(rfq.loadDescription ? [{ label: "Load details", value: rfq.loadDescription, wide: true }] : []),
                ]}
              />
            ) : null}
          </div>
        </WorkspaceSection>
      ) : null}

      {hasContact ? (
        <WorkspaceSection index={next()} title="SML contact">
          <ContactPanel rfq={rfq} />
        </WorkspaceSection>
      ) : null}

      {canQuote ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-800 bg-ink-900/40 px-4 py-4 sm:px-6 print:hidden">
          <div>
            <p className="text-[16px] 2xl:text-[17px] font-semibold text-white">Ready to quote?</p>
            <p className="mt-0.5 text-[14px] 2xl:text-[15px] text-slate-500">
              You can keep this requirement open beside the quote form.
            </p>
          </div>
          <button type="button" className="btn-primary min-h-10 px-5 text-[15px] 2xl:text-[16px]" onClick={onQuote}>
            Continue to quote
          </button>
        </div>
      ) : null}
    </div>
  );
}

function SmlNote({ text }: { text: string }) {
  return (
    <div className="mt-3 border-l-2 border-amber-500/60 bg-amber-500/5 px-3 py-2">
      <p className="text-[14px] 2xl:text-[15px] font-medium text-amber-600">Note from SML</p>
      <p className="mt-0.5 text-[15px] 2xl:text-[16px] leading-relaxed whitespace-pre-wrap text-slate-700">{text}</p>
    </div>
  );
}

type GroupFact = { label: string; value: string; wide?: boolean };

/** A titled fact grid. */
function Group({ title, facts }: { title: string; facts: GroupFact[] }) {
  return (
    <section>
      <p className="enq-label">{title}</p>
      <FactGrid className="mt-2">
        {facts.map((fact) => (
          <Fact key={fact.label + fact.value} label={fact.label} value={fact.value} wide={fact.wide} />
        ))}
      </FactGrid>
    </section>
  );
}

type TermRow = { label: string; value: string };

/**
 * Commercial terms as "who pays / what is expected" rather than one long list.
 * Empty groups disappear; the text itself is never split or rewritten.
 */
function termGroupsOf(rfq: VendorRfqDetail["rfq"]) {
  const terms = rfq.commercialTerms;
  const extraRows = extraTermRows(terms.extra);
  const extra = (keys: string[]) => extraRows.filter((row) => keys.includes(row.key));

  const costs = compact([
    { label: "O.T. charges", value: terms.otCharges },
    { label: "Diesel", value: terms.dieselScope },
    { label: "Accommodation / conveyance", value: terms.accommodationConveyance },
    { label: "Mobilisation / demobilisation", value: terms.mobilisationTerms },
    { label: "Support crane", value: terms.supportCrane },
    { label: "Steel mats / ground prep", value: terms.steelMatsGroundPrep },
    ...extra(["demobilisationTerms", "additionalManpowerScope", "intraSiteMovementScope"]),
  ]);

  const operations = compact([
    { label: "Working hours", value: terms.workingHoursShift },
    {
      label: "Working days per month",
      value: rfq.workingDaysPerMonth !== null ? String(rfq.workingDaysPerMonth) : null,
    },
    {
      label: "Crane age criteria",
      value: rfq.craneAgeCriteriaYears !== null ? `Up to ${rfq.craneAgeCriteriaYears} years old` : null,
    },
    { label: "Breakdown", value: terms.breakdownTerms },
    { label: "Extension clause", value: terms.extensionClause },
    ...extra(["prereleaseTerms"]),
  ]);

  const compliance = compact([
    { label: "EHS / HR", value: terms.ehsHrRequirements },
    { label: "Insurance", value: terms.insuranceTerms },
    { label: "Payment terms", value: terms.paymentTerms },
    ...extra(["ppeScope", "rowScope"]),
  ]);

  const other = extraRows.filter(
    (row) =>
      ![
        "demobilisationTerms",
        "additionalManpowerScope",
        "intraSiteMovementScope",
        "prereleaseTerms",
        "ppeScope",
        "rowScope",
      ].includes(row.key),
  );
  if (other.length > 0) costs.push(...other);

  return { costs, operations, compliance };
}

function TermGroup({ title, rows }: { title: string; rows: TermRow[] }) {
  if (rows.length === 0) return null;
  return <Group title={title} facts={rows.map((row) => ({ ...row, wide: true }))} />;
}

function compact(rows: Array<{ label: string; value: string | null }>): TermRow[] {
  return rows.flatMap((row) =>
    row.value && row.value.trim() !== "" ? [{ label: row.label, value: row.value }] : [],
  );
}

/**
 * The SML person to call. Buttons are `tel:`/`mailto:` and a plain Maps search
 * built from the site — no API key, no new endpoint.
 */
function ContactPanel({ rfq }: { rfq: VendorRfqDetail["rfq"] }) {
  const { name, email, mobile } = rfq.smlContact;
  if (!name && !email && !mobile) return null;
  const tel = mobile?.replace(/[^+\d]/g, "") ?? null;

  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {name ? <p className="text-[16px] 2xl:text-[17px] font-medium text-white">{name}</p> : null}
        <p className="mt-0.5 text-[14px] 2xl:text-[15px] break-words text-slate-500">
          {[mobile, email].filter(Boolean).join(" · ")}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {tel ? (
          <a href={`tel:${tel}`} className="btn-secondary min-h-10 px-3 py-1.5 text-[14px] 2xl:text-[15px]">
            <Phone className="size-3.5" aria-hidden /> Call
          </a>
        ) : null}
        {email ? (
          <a href={`mailto:${email}`} className="btn-secondary min-h-10 px-3 py-1.5 text-[14px] 2xl:text-[15px]">
            <Mail className="size-3.5" aria-hidden /> Email
          </a>
        ) : null}
        <a
          href={mapsUrl(rfq)}
          target="_blank"
          rel="noreferrer"
          className="btn-secondary min-h-10 px-3 py-1.5 text-[14px] 2xl:text-[15px]"
        >
          <MapPin className="size-3.5" aria-hidden /> Site in Maps
        </a>
      </div>
    </div>
  );
}
