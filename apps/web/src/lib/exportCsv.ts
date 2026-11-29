import { counts } from "@/lib/mapModel";
import type { SummaryModel } from "@/lib/share/model";
import type { Trust } from "@/lib/due/engine";

// Row builders for the CSV export route (/api/aircraft/[id]/export), pure so the trust gate on each
// export is testable (test/export-trust-gate.test.ts, 00 §3.2): the entries CSV carries every entry
// with its trust in words, and the due list carries only what confirmed and signed entries prove.

export type CsvCell = string | number | null;

export function csv(rows: CsvCell[][]): string {
  const cell = (v: CsvCell) => {
    let s = v == null ? "" : String(v);
    // Neutralize spreadsheet formula injection: a cell starting with = + - @
    // (or tab/CR) is executed as a formula by Excel/Sheets. A shared-aircraft
    // editor could plant =HYPERLINK(...) etc. in a description. Prefix with '.
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

export type EntryCsvRow = {
  entry_date: string | null; logbook_id: string; hobbs: number | null; tach: number | null;
  description: string | null; work_performed: string | null; parts: string | null;
  signature_name: string | null; mechanic_cert_number: string | null;
  ad_refs: string[] | null; sb_refs: string[] | null;
  trust: Trust; replaced_by_entry_id?: string | null;
};

/** Every entry, each marked by the same gate the due engine uses: "no" for read by AI and not yet confirmed. */
export function entriesCsvRows(entries: EntryCsvRow[], logbookLabel: (logbookId: string) => string): CsvCell[][] {
  return [
    ["Date", "Logbook", "Hobbs", "Tach", "Description", "Work performed", "Parts", "Signature", "Cert #", "AD refs", "SB refs", "Confirmed"],
    ...entries.map((e) => [
      e.entry_date, logbookLabel(e.logbook_id), e.hobbs, e.tach,
      e.description, e.work_performed, e.parts, e.signature_name, e.mechanic_cert_number,
      (e.ad_refs ?? []).join("; "), (e.sb_refs ?? []).join("; "),
      counts(e) ? "yes" : "no",
    ]),
  ];
}

/** The due list (09 §6, C-DATA-02): the summary's rows, so confirmed and signed entries only (09 §3.1). */
export function dueCsvRows(summary: SummaryModel): CsvCell[][] {
  return [
    ["Item", "Status", "Last done", "Next due", "Left", "Page"],
    ...summary.items.map((i) => [i.label, i.status, i.lastDone, i.nextDue, i.left, i.page]),
  ];
}
