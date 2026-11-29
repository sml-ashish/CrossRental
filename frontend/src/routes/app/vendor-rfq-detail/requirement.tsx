import { Mail, MapPin, Phone } from "lucide-react";
import { extraTermRows, type VendorRfqDetail } from "@/lib/quotations";
import { formatCalendarDate } from "@/lib/format";
import {
  durationLabel,
  expectedEndDate,
  mapsUrl,
  mobilisationWindow,
  shortDate,
} from "./rfq-utils";
import { Fact, FactGrid, WorkspaceSection } from "./workspace";

/**
 * Structured machine measures, in template order. Every row is an explicit
 * "null means not sent" value, so a field SML did not select is never shown to
 * the vendor — including through the derived jib-length fit check.
 */
function machineMeasureRows(rfq: VendorRfqDetail["rfq"]): Array<[string, string]> {
  const rows: Array<[string, string | null]> = [
    ["Weight to be lifted", rfq.liftLoadT !== null ? `${rfq.liftLoadT} t` : null],
    ["Working radius", rfq.workingRadiusM !== null ? `${rfq.workingRadiusM} m` : null],
    ["Main boom required", rfq.mainBoomM !== null ? `${rfq.mainBoomM} m` : null],
    ["Fixed jib required", rfq.fixedJibM !== null ? `${rfq.fixedJibM} m` : null],
    ["Luffing jib required", rfq.luffingJibM !== null ? `${rfq.luffingJibM} m` : null],
    ["Wind jib required", rfq.windJibM !== null ? `${rfq.windJibM} m` : null],
    ["Jib length required", rfq.jibLengthM !== null ? `${rfq.jibLengthM} m` : null],
  ];
  return rows.filter((row): row is [string, string] => row[1] !== null);
}

function requirementTitle(rfq: VendorRfqDetail["rfq"]): string {
  return `${rfq.capacityT} t${rfq.capacityRule === "EXACT" ? "" : "+"} ${rfq.craneTypeName}${
    rfq.quantity > 1 ? ` × ${rfq.quantity}` : ""
  }`;
}

function siteOf(rfq: VendorRfqDetail["rfq"]): string {
  return [rfq.siteStateName, rfq.siteLocation, rfq.sitePincode].filter(Boolean).join(", ");
}

/**
 * The whole requirement, laid out to be read. A vendor prices from these
 * details, so this is the first thing on the page, and it ends in the way
 * forward rather than leaving the vendor to find the quote form.
 */
export function RequirementFull({
  rfq,
  canQuote,
  onQuote,
}: {
  rfq: VendorRfqDetail["rfq"];
  canQuote: boolean;
  onQuote: () => void;
}) {
  const start = rfq.startDateTbc ? "To be confirmed" : formatCalendarDate(rfq.requiredStartDate);
  const end = expectedEndDate(rfq);
  const mobilise = mobilisationWindow(rfq);
  const { costs, operations, compliance } = termGroupsOf(rfq);
  const hasTerms = costs.length + operations.length + compliance.length > 0;
  const hasMachine =
    rfq.capacityNote || rfq.configuration || machineMeasureRows(rfq).length > 0;
  const hasJob = rfq.applicationDescription || rfq.loadDescription;

  return (
    <div>
      <WorkspaceSection
        index="01"
        title="What SML needs"
        description="The crane and the job as SML sent them."
      >
        <div className="rounded-lg border border-ink-800 bg-ink-900 px-4 py-3">
          <p className="text-[22px] leading-tight font-semibold tracking-tight text-white">
            {requirementTitle(rfq)}
          </p>
          <p className="mt-1 text-[13px] text-slate-500">
            Capacity {rfq.capacityRule === "EXACT" ? "exactly" : "at least"} {rfq.capacityT} t ·{" "}
            {rfq.quantity === 1 ? "one crane" : `${rfq.quantity} cranes`}
          </p>
        </div>
        <FactGrid className="mt-3">
          <Fact label="Site" value={siteOf(rfq) || "—"} title={siteOf(rfq)} />
          <Fact label="Starts" value={start} />
          <Fact
            label="Duration"
            value={durationLabel(rfq)}
            note={end ? `Ends ${shortDate(end)}` : undefined}
          />
          {mobilise ? <Fact label="Mobilisation" value={mobilise} wide /> : null}
        </FactGrid>
        {rfq.notes ? <SmlNote text={rfq.notes} /> : null}
      </WorkspaceSection>

      {hasMachine || hasJob ? (
        <WorkspaceSection index="02" title="Machine and job" description="What the lift involves.">
          <div className="space-y-5">
            {hasMachine ? (
              <Group title="Machine">
                {rfq.capacityNote ? <Fact label="Capacity note" value={rfq.capacityNote} wide /> : null}
                {rfq.configuration ? <Fact label="Configuration" value={rfq.configuration} wide /> : null}
                {machineMeasureRows(rfq).map(([label, value]) => (
                  <Fact key={label} label={label} value={value} />
                ))}
              </Group>
            ) : null}
            {hasJob ? (
              <Group title="Job">
                {rfq.applicationDescription ? (
                  <Fact label="Application" value={rfq.applicationDescription} wide />
                ) : null}
                {rfq.loadDescription ? (
                  <Fact label="Load details" value={rfq.loadDescription} wide />
                ) : null}
              </Group>
            ) : null}
          </div>
        </WorkspaceSection>
      ) : null}

      {hasTerms ? (
        <WorkspaceSection
          index="03"
          title="Commercial terms"
          description="As SML wrote them. By quoting you accept these unless you note a deviation."
        >
          <div className="space-y-5">
            <TermGroup title="Costs and scope" rows={costs} />
            <TermGroup title="Operations" rows={operations} />
            <TermGroup title="Compliance and payment" rows={compliance} />
          </div>
        </WorkspaceSection>
      ) : null}

      <WorkspaceSection index="04" title="SML contact">
        <ContactPanel rfq={rfq} />
      </WorkspaceSection>

      {canQuote ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-800 bg-ink-900/40 px-4 py-4 sm:px-6 print:hidden">
          <div>
            <p className="text-[15px] font-semibold text-white">Ready to quote?</p>
            <p className="mt-0.5 text-[13px] text-slate-500">
              You can keep this requirement open beside the quote form.
            </p>
          </div>
          <button type="button" className="btn-primary min-h-10 px-5 text-[14px]" onClick={onQuote}>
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
      <p className="text-[13px] font-medium text-amber-600">Note from SML</p>
      <p className="mt-0.5 text-[14px] leading-relaxed whitespace-pre-wrap text-slate-700">{text}</p>
    </div>
  );
}

function Group({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <p className="enq-label">{title}</p>
      <FactGrid className="mt-2">{children}</FactGrid>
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
  return (
    <Group title={title}>
      {rows.map((row) => (
        <Fact key={row.label + row.value} label={row.label} value={row.value} wide />
      ))}
    </Group>
  );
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
        {name ? <p className="text-[15px] font-medium text-white">{name}</p> : null}
        <p className="mt-0.5 text-[13px] break-words text-slate-500">
          {[mobile, email].filter(Boolean).join(" · ")}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {tel ? (
          <a href={`tel:${tel}`} className="btn-secondary min-h-10 px-3 py-1.5 text-[13px]">
            <Phone className="size-3.5" aria-hidden /> Call
          </a>
        ) : null}
        {email ? (
          <a href={`mailto:${email}`} className="btn-secondary min-h-10 px-3 py-1.5 text-[13px]">
            <Mail className="size-3.5" aria-hidden /> Email
          </a>
        ) : null}
        <a
          href={mapsUrl(rfq)}
          target="_blank"
          rel="noreferrer"
          className="btn-secondary min-h-10 px-3 py-1.5 text-[13px]"
        >
          <MapPin className="size-3.5" aria-hidden /> Site in Maps
        </a>
      </div>
    </div>
  );
}
