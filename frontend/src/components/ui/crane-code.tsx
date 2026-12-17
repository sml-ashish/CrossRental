/**
 * A crane's system code (e.g. SGC-000001), shown in front of its serial /
 * registration number wherever a crane is named. Inherits the surrounding
 * colour and size so it sits inside headings, links and list rows alike.
 */
export function CraneCode({ code }: { code: string | null | undefined }) {
  if (!code) return null;
  return (
    <>
      <span className="font-mono tabular-nums">{code}</span>
      <span aria-hidden="true"> · </span>
    </>
  );
}

/** The same identifier as plain text, for titles, labels and messages. */
export function craneCodeText(code: string | null | undefined, serial: string): string {
  return code ? `${code} · ${serial}` : serial;
}
