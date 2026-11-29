"use client";

import { useState } from "react";
import Link from "next/link";
import { FIELD_LABEL, IMPORT_FIELDS, type ImportField } from "@/lib/csv/fields";
import { claimField, columnsSummary, dateOrderLine, doubtLine, type DateDetection } from "@/lib/csv/wizard";
import { buttonClass } from "@/ui/Button";
import { Field, fieldClass } from "@/ui/Form";

type Logbook = { id: string; label: string };
type Analysis = {
  header: string[];
  sampleRows: string[][];
  rowCount: number;
  delimiter: string;
  columns: { index: number; field: ImportField; confidence: number }[];
  dates: DateDetection | null;
};
type Preview = { willCreate: number; skipped: number; errors: { row: number; message: string }[] };
type Step = "file" | "columns" | "create";

const STEPS: [Step, string][] = [
  ["file", "File"],
  ["columns", "Columns"],
  ["create", "Create"],
];
const entries = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "entry" : "entries"}`;

/**
 * W-ACCOUNT-01 Import a CSV into {tail}: File, Columns, Create. Rebuilt from today's /aircraft/[id]/import with every
 * step and check kept; the route (POST /api/aircraft/[id]/import/csv) does the reading, the date rules and the write.
 * The file is re-posted at each step (capped at 5 MB), so there is no half-finished upload to clean up.
 */
export function ImportCsv({ aircraftId, tail, logbooks, existingEntries }: { aircraftId: string; tail: string; logbooks: Logbook[]; existingEntries: number }) {
  const a = `/aircraft/${aircraftId}`;
  const [step, setStep] = useState<Step>("file");
  const [file, setFile] = useState<File | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const [logbookId, setLogbookId] = useState(logbooks[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [mapping, setMapping] = useState<ImportField[]>([]);
  const [dates, setDates] = useState<DateDetection | null>(null);
  const [dateFormat, setDateFormat] = useState<"mdy" | "dmy" | "">("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<{ inserted: number; skipped: number } | null>(null);
  const book = logbooks.find((l) => l.id === logbookId)?.label ?? "chosen";

  async function post(kind: "analyze" | "preview" | "import") {
    if (!file) return null;
    const fd = new FormData();
    fd.set("file", file);
    fd.set("step", kind);
    if (kind !== "analyze") {
      fd.set("mapping", JSON.stringify(mapping));
      if (dateFormat) fd.set("dateFormat", dateFormat);
      fd.set("logbookId", logbookId);
    }
    const res = await fetch(`/api/aircraft/${aircraftId}/import/csv`, { method: "POST", body: fd }).catch(() => null);
    if (!res) {
      setError("The file didn't reach MyTailLog. Check your connection and try again.");
      return null;
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      setError(String(body.error ?? "The import didn't go through."));
      if (body.dates) setDates(body.dates as DateDetection);
      return null;
    }
    return body;
  }

  async function run(kind: "analyze" | "preview" | "import") {
    setBusy(true);
    setError(null);
    const body = await post(kind);
    setBusy(false);
    if (!body) return;
    if (kind === "analyze") {
      const next = body as unknown as Analysis;
      setAnalysis(next);
      setMapping(next.columns.map((c) => c.field));
      setDates(next.dates);
      setPreview(null);
      setStep("columns");
    } else if (kind === "preview") {
      setPreview(body as unknown as Preview);
      setStep("create");
    } else {
      setDone({ inserted: Number(body.inserted ?? 0), skipped: Number(body.skipped ?? 0) });
    }
  }

  function reset() {
    setFile(null);
    setInputKey((k) => k + 1);
    setAnalysis(null);
    setPreview(null);
    setDone(null);
    setDates(null);
    setDateFormat("");
    setError(null);
    setStep("file");
  }

  if (done) {
    return (
      <div className="grid max-w-[60ch] gap-3" role="status">
        <h4 className="text-section">Imported {entries(done.inserted)}</h4>
        <p className="text-body">
          They&apos;re waiting for review, so nothing changes what is due until you confirm them.
          {done.skipped > 0 && ` ${done.skipped === 1 ? "1 row couldn't be read and was" : `${done.skipped} rows couldn't be read and were`} skipped.`}
        </p>
        {existingEntries > 0 && (
          <p className="rounded-[var(--radius-s)] bg-leaf-2 px-4 py-3 text-small">
            {tail} already had {entries(existingEntries)} before this import, the usual way to end up with duplicates. Check for duplicates to be sure.
          </p>
        )}
        <span className="flex flex-wrap gap-2">
          <Link href={`${a}/logbooks/review`} className={buttonClass("primary", "m")}>Review them</Link>
          <Link href={`${a}/maintenance/records-check`} className={buttonClass("secondary", "m")}>Check for duplicates</Link>
          <button type="button" onClick={reset} className={buttonClass("quiet", "m")}>Import another file</button>
        </span>
      </div>
    );
  }

  const at = STEPS.findIndex(([s]) => s === step);
  return (
    <div className="grid gap-4">
      <ol aria-label="Import steps" className="flex flex-wrap gap-x-5 gap-y-1 text-small">
        {STEPS.map(([s, label], i) => (
          <li key={s} aria-current={s === step ? "step" : undefined} className={`flex items-center gap-2 ${s === step ? "font-bold text-ink" : i < at ? "text-ink-2" : "text-ink-3"}`}>
            <span aria-hidden className={`grid size-6 place-items-center rounded-full border text-caption ${s === step ? "border-ink bg-ink text-leaf" : "border-rule-2"}`}>{i + 1}</span>
            {label}
          </li>
        ))}
      </ol>

      {step === "file" && (
        <div className="grid max-w-[60ch] gap-3">
          <Field label="Which logbook do these entries belong to?" help="Every entry belongs to a logbook, and a spreadsheet doesn't say which.">
            <select aria-label="Logbook" value={logbookId} onChange={(e) => setLogbookId(e.target.value)} className={`${fieldClass} max-w-[280px]`}>
              {logbooks.map((l) => (
                <option key={l.id} value={l.id}>{l.label}</option>
              ))}
            </select>
          </Field>
          <label className="block text-label">
            CSV file
            <input
              key={inputKey}
              type="file"
              accept="text/csv,.csv,.tsv"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setError(null);
              }}
              className="mt-1 block w-full text-body file:mr-3 file:h-[34px] file:rounded-control file:border file:border-control-border file:bg-leaf file:px-3 file:font-semibold file:text-ink"
            />
          </label>
          <p className="text-small text-ink-3">CSV only, up to 5 MB and 5,000 rows. Any spreadsheet saves as CSV.</p>
          <span>
            <button type="button" onClick={() => run("analyze")} disabled={!file || !logbookId || busy} className={buttonClass("primary", "m")}>
              {busy ? "Reading the columns…" : "Read the columns"}
            </button>
          </span>
        </div>
      )}

      {step === "columns" && analysis && file && (
        <div className="grid gap-3">
          <p className="text-small text-ink-2">
            {columnsSummary({ file: file.name, rows: analysis.rowCount, cols: analysis.header.length, delimiter: analysis.delimiter, book })}
          </p>
          <p className="text-body">Check what each column means. Whatever you set here is applied to every row the same way.</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem] text-left text-body">
              <thead>
                <tr className="border-b border-rule text-small text-ink-3">
                  <th scope="col" className="py-2 pr-3 font-semibold">Column</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">First value</th>
                  <th scope="col" className="py-2 font-semibold">Import as</th>
                </tr>
              </thead>
              <tbody>
                {analysis.header.map((h, i) => {
                  const doubt = doubtLine(mapping[i] ?? "ignore", analysis.columns[i]?.confidence ?? 0);
                  return (
                    <tr key={`${h}-${i}`} className="border-b border-rule align-top">
                      <th scope="row" className="py-2 pr-3 font-semibold">{h || <em className="font-normal text-ink-3">unnamed</em>}</th>
                      <td className="max-w-[14rem] truncate py-2 pr-3 text-ink-2">{analysis.sampleRows[0]?.[i] ?? ""}</td>
                      <td className="py-2">
                        <select
                          aria-label={`Import "${h}" as`}
                          value={mapping[i] ?? "ignore"}
                          onChange={(e) => {
                            setPreview(null);
                            setMapping((m) => claimField(m, i, e.target.value as ImportField));
                          }}
                          className={`${fieldClass} mt-0! h-9! max-w-[220px]`}
                        >
                          {IMPORT_FIELDS.map((f) => (
                            <option key={f} value={f}>{FIELD_LABEL[f]}</option>
                          ))}
                        </select>
                        {doubt && <span className="mt-1 block text-small text-alarm-text">{doubt}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Asked only when every date in the file reads both ways. */}
          {dates?.kind === "ambiguous" && (
            <fieldset className="rounded-[var(--radius-s)] bg-leaf-2 px-4 py-3">
              <legend className="sr-only">Date order</legend>
              <p className="text-body-strong">Which way round are these dates?</p>
              <p className="mt-1 text-small text-ink-2">Every date in this file reads both ways. Read the wrong way, a date can move by up to eleven months.</p>
              <ul className="mt-2 grid gap-0.5 text-small tabular-nums">
                {dates.samples.slice(0, 3).map((s) => (
                  <li key={s.raw}>{s.raw}: {s.mdy} (month first) or {s.dmy} (day first)</li>
                ))}
              </ul>
              <span className="mt-3 flex flex-wrap gap-2">
                {(["mdy", "dmy"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    aria-pressed={dateFormat === f}
                    onClick={() => {
                      setDateFormat(f);
                      setPreview(null);
                    }}
                    className={buttonClass(dateFormat === f ? "primary" : "secondary", "s")}
                  >
                    {f === "mdy" ? "Month/day/year (US)" : "Day/month/year"}
                  </button>
                ))}
              </span>
            </fieldset>
          )}
          {(() => {
            const line = dateOrderLine(dates, analysis.sampleRows, mapping);
            return line && <p className="text-small text-ink-2">{line}</p>;
          })()}

          <span className="flex flex-wrap gap-2">
            <button type="button" onClick={() => run("preview")} disabled={busy || (dates?.kind === "ambiguous" && !dateFormat)} className={buttonClass("primary", "m")}>
              {busy ? "Checking…" : "Check what will be created"}
            </button>
            <button type="button" onClick={() => setStep("file")} disabled={busy} className={buttonClass("quiet", "m")}>Back</button>
          </span>
        </div>
      )}

      {step === "create" && preview && (
        <div className="grid max-w-[60ch] gap-3">
          <h4 className="text-section">{entries(preview.willCreate)} will be created</h4>
          {preview.skipped > 0 && (
            <details className="text-small">
              {/* One text node: an expression rendering "" between two literals eats the space around it. */}
              <summary className="cursor-pointer font-semibold text-alarm-text">
                {`${preview.skipped} ${preview.skipped === 1 ? "row" : "rows"} can't be read and will be skipped`}
              </summary>
              <ul className="mt-1.5 grid gap-0.5 tabular-nums text-ink-2">
                {preview.errors.map((e) => (
                  <li key={e.row}>Row {e.row}: {e.message}</li>
                ))}
              </ul>
            </details>
          )}
          {existingEntries > 0 && (
            <p className="text-small text-ink-2">
              {tail} already has {entries(existingEntries)}. If some of this file is in there already, you&apos;ll get duplicates; Check for duplicates
              finds them afterwards.
            </p>
          )}
          <span className="flex flex-wrap gap-2">
            <button type="button" onClick={() => run("import")} disabled={busy || preview.willCreate === 0} className={buttonClass("primary", "m")}>
              {busy ? "Importing…" : `Import ${entries(preview.willCreate)}`}
            </button>
            <button type="button" onClick={() => setStep("columns")} disabled={busy} className={buttonClass("quiet", "m")}>Back</button>
          </span>
        </div>
      )}

      {error && (
        <p role="alert" className="text-small font-semibold text-alarm-text">
          {error}
        </p>
      )}
      <p className="rounded-[var(--radius-s)] bg-leaf-2 px-4 py-3 text-small">
        Imported entries arrive as read, not confirmed, so nothing changes what is due until you review them.
      </p>
    </div>
  );
}
