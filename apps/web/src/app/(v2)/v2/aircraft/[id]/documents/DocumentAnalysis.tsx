"use client";

import { startVisiblePolling } from "@/lib/visiblePolling";

import { useEffect, useState, useId } from "react";
import { buttonClass } from "@/ui/Button";
import { fieldClass } from "@/ui/Form";
import type { Form337Analysis, Form337Form } from "@/lib/extraction/form337";

type Citation = { document_id: string; page: number; quote: string };
type EntryOption = { id: string; entry_date: string | null; title: string };
type ComponentOption = { id: string; name: string; updated_at: string; part_number?: string | null; serial_number?: string | null; install_date?: string | null };
type Finding = { finding?: { make: string | null; model: string | null; part_number: string | null; serial_number: string | null }; id: string; kind: string; event_date: string | null; title: string; description: string; citations: Citation[] };
type Analysis = { id: string; revision: number; state: string; error: string | null; source_document_ids: string[];
  reviewed_findings: Record<string, { decision: string }>;
  result: (Form337Analysis & { findings: Finding[]; source_pages: { document_id: string; page: number }[] }) | null };
type HistoryEvent = { id: string; title: string; description: string | null; event_date: string | null; citations: Citation[] };

// Deleted continuation files remain in historical evidence, never in a new reading request.
function currentSources(ids: string[], primary: string, documents: { id: string }[]) {
  const available = new Set(documents.map((document) => document.id));
  return [...new Set([primary, ...ids.filter((id) => available.has(id))])];
}

/** Original files stay in the source mat; findings are explicitly reviewed as historical evidence. */
export function DocumentAnalysis({ documentId, canEdit, documents }: {
  documentId: string; canEdit: boolean; documents: { id: string; title: string }[];
}) {
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [entries, setEntries] = useState<EntryOption[]>([]);
  const [components, setComponents] = useState<ComponentOption[]>([]);
  const [events, setEvents] = useState<HistoryEvent[]>([]);
  const [included, setIncluded] = useState<string[]>([documentId]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const base = `/api/document/${documentId}/analysis`;
  const load = async () => {
    const response = await fetch(base, { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not load the document read. Try again.");
    setAnalysis(body.analysis); setEvents(body.events ?? []); setEntries(body.entries ?? []); setComponents(body.components ?? []); setIncluded(currentSources(body.analysis?.source_document_ids ?? [], documentId, documents)); setLoaded(true);
  };
  useEffect(() => {
    let cancelled = false;
    fetch(base, { cache: "no-store" }).then(async (r) => {
      const b = await r.json();
      if (!r.ok) throw new Error(b.error);
      if (!cancelled) { setAnalysis(b.analysis); setEvents(b.events ?? []); setEntries(b.entries ?? []); setComponents(b.components ?? []); setIncluded(currentSources(b.analysis?.source_document_ids ?? [], documentId, documents)); setLoaded(true); }
    }).catch((e) => { if (!cancelled) setError(e.message || "Could not load the document read."); });
    return () => { cancelled = true; };
  }, [base, documentId, documents]);
  useEffect(() => {
    if (!analysis || !["queued", "processing"].includes(analysis.state)) return;
    let count = 0;
    const stop = startVisiblePolling(async () => {
      if (++count > 40) { stop(); return; }
      await load();
    }, 3000);
    return stop;
    // The endpoint identifies the document; a state transition restarts the bounded poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, analysis?.state]);
  async function request(action: string) {
    setBusy(true); setError("");
    try {
      const response = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, revision: analysis?.revision, ...(["start", "reread"].includes(action) ? { documents: currentSources(included, documentId, documents) } : {}) }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setAnalysis(body.analysis);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not start this read. Try again."); }
    finally { setBusy(false); }
  }
  const result = analysis?.result;
  return <section className="flex min-w-0 flex-col gap-4 border-t border-rule-2 pt-4" aria-labelledby="document-read-heading">
    <h2 id="document-read-heading" className="font-semibold text-on-cover">Read Form 337s</h2>
    <p className="text-[15px] leading-relaxed text-on-cover-2">Identify forms, continuation sheets and documented changes. Review findings before adding them to aircraft history. Older installations do not establish what is installed today.</p>
    {error && <p role="alert" className="text-on-cover">{error}</p>}
    <p role="status" className="text-[15px] text-on-cover-2">{analysis ? ({ queued: "Queued for reading", processing: "Reading source documents…", ready: "Read complete — review the findings below", failed: "Reading stopped", cancelled: "Reading cancelled" }[analysis.state] ?? analysis.state) : loaded ? "This document has not been read." : "Loading document history…"}{analysis?.error ? `: ${analysis.error}` : ""}</p>
    {canEdit && <>
      {(!analysis || ["failed", "cancelled", "ready"].includes(analysis.state)) && documents.length > 1 && <details>
        <summary className="min-h-11 cursor-pointer text-on-cover underline">Include continuation files</summary>
        <fieldset className="flex flex-col gap-1"><legend className="text-small text-on-cover-2">Select only files belonging to the same form package; files are read in this order.</legend>
          {documents.filter((d) => d.id !== documentId).map((d) => <label key={d.id} className="flex min-h-11 items-center gap-2 text-on-cover">
            <input type="checkbox" checked={included.includes(d.id)} onChange={(e) => setIncluded((ids) => e.target.checked ? [...ids, d.id] : ids.filter((id) => id !== d.id))} />{d.title}
          </label>)}
        </fieldset>
      </details>}
      <div className="flex flex-wrap gap-2">
        {(!analysis || analysis.state === "cancelled") && <button type="button" disabled={busy || !loaded} className={buttonClass("on-mat", "s")} onClick={() => void request("start")}>Read document</button>}
        {analysis?.state === "failed" && <button type="button" disabled={busy} className={buttonClass("on-mat", "s")} onClick={() => void request("retry")}>Retry reading</button>}
        {analysis?.state === "ready" && <button type="button" disabled={busy} className={buttonClass("on-mat", "s")} onClick={() => void request("reread")}>Read again</button>}
        {analysis && ["queued", "processing"].includes(analysis.state) && <button type="button" disabled={busy} className={buttonClass("on-mat", "s")} onClick={() => void request("cancel")}>Cancel reading</button>}
        <button type="button" className={buttonClass("on-mat", "s")} onClick={() => void load().catch((e) => setError(e.message))}>Refresh status</button>
      </div>
      <p className="text-small text-on-cover-2">Reading uses your AI allowance. Original files remain unchanged.</p>
    </>}
    {result?.warnings.map((w, i) => <p key={i} className="text-small text-on-cover">{w}</p>)}
    {analysis?.state === "ready" && result?.forms.length === 0 && <p className="text-on-cover">No Form 337 was identified. You can still open and manage the original document.</p>}
    {result?.forms.map((form) => <FormSummary key={form.id} form={form} />)}
    {analysis?.state === "ready" && result?.findings.map((finding) => <FindingReview key={`${analysis.id}:${analysis.revision}:${finding.id}`} finding={finding}
      entries={entries} components={components} decision={analysis.reviewed_findings?.[finding.id]?.decision} canEdit={canEdit} base={base} revision={analysis.revision} saved={load} />)}
    {events.length > 0 && <section className="flex flex-col gap-3"><h3 className="font-semibold text-on-cover">Reviewed document history</h3>{events.map((event) => <article key={event.id} className="border-t border-rule-2 pt-3 text-on-cover">
      <p className="font-semibold">{event.event_date || "Date not established"} · {event.title}</p><p>{event.description}</p><Citations citations={event.citations} available={documents.map((d) => d.id)} />
    </article>)}</section>}
  </section>;
}
function FormSummary({ form }: { form: Form337Form }) {
  return <article className="border-t border-rule-2 pt-3 text-on-cover"><h3 className="font-semibold">{form.amended ? "Amended Form 337" : "Form 337"} · pages {form.pages.join(", ")}</h3>
    <p>{form.summary}</p><p className="text-small text-on-cover-2">{[form.tail_number, form.aircraft_serial && `Aircraft S/N ${form.aircraft_serial}`, form.unit].filter(Boolean).join(" · ")}</p>
    <p className="text-small text-on-cover-2">Completed: {form.completion_date || "not established"} · Return to service: {form.approval_status}{form.approval_date ? `, ${form.approval_date}` : ""}</p>
    {form.warnings.map((w, i) => <p key={i} className="text-small">{w}</p>)}
  </article>;
}
function Citations({ citations, available }: { citations: Citation[]; available?: string[] }) {
  return <ul className="flex flex-col gap-2">{citations.map((c, i) => <li key={i}>{available && !available.includes(c.document_id) ? <span>Source document deleted · PDF page {c.page}</span> : <a href={`/api/document/${c.document_id}#page=${c.page}`} target="_blank" rel="noreferrer" className="underline">Source PDF page {c.page}</a>}<blockquote className="text-small text-on-cover-2">“{c.quote}”</blockquote></li>)}</ul>;
}
function FindingReview({ finding, decision, canEdit, base, revision, saved, entries, components }: { entries: EntryOption[]; components: ComponentOption[]; finding: Finding; decision?: string; canEdit: boolean; base: string; revision: number; saved: () => Promise<void> }) {
  const id = useId();
  const [selectedKind, setSelectedKind] = useState(finding.kind);
  const [applyEquipment, setApplyEquipment] = useState(false);
  const [targetComponent, setTargetComponent] = useState("");
  const [equipmentAction, setEquipmentAction] = useState(finding.kind === "equipment_remove" ? "remove" : "install");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(form: HTMLFormElement, decision: "accept" | "dismiss") {
    const data = new FormData(form); setBusy(true); setError("");
    try {
      const component = components.find((c) => c.id === data.get("component_id"));
      const componentEffect = data.get("apply_equipment") === "on" ? {
        action: data.get("equipment_action"), ...(component ? { component_id: component.id, expected_updated_at: component.updated_at } : {
          name: data.get("component_name"), component_kind: data.get("component_kind"), category: data.get("category"),
          make: data.get("make") || null, model: data.get("model") || null, part_number: data.get("part_number") || null, serial_number: data.get("serial_number") || null,
        }),
      } : undefined;
      const response = await fetch(`${base}/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision,
        reviews: [{ finding_id: finding.id, decision, event: { kind: data.get("kind"), event_date: data.get("date") || null,
          title: data.get("title"), description: data.get("description"), citations: finding.citations, log_entry_id: data.get("log_entry_id") || null }, ...(decision === "accept" && componentEffect ? { component_effect: componentEffect } : {}) }] }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error); await saved();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save. Your changes are still here."); }
    finally { setBusy(false); }
  }
  return <form className="flex min-w-0 flex-col gap-3 border-t border-rule-2 pt-4 text-on-cover" aria-labelledby={`${id}-heading`}
    onSubmit={(e) => { e.preventDefault(); void submit(e.currentTarget, "accept"); }}>
    <h3 id={`${id}-heading`} className="font-semibold">{finding.title}</h3><Citations citations={finding.citations} />
    {decision ? <p>Reviewed: {decision === "accept" ? "added to history" : "dismissed"}.</p> : canEdit ? <>
      <label htmlFor={`${id}-title`}>Historical change</label><input id={`${id}-title`} name="title" className={fieldClass} defaultValue={finding.title} required maxLength={300} />
      <label htmlFor={`${id}-kind`}>Type of change</label><select id={`${id}-kind`} name="kind" className={fieldClass} value={selectedKind} onChange={(e) => { setSelectedKind(e.target.value); setApplyEquipment(false); setTargetComponent(""); setEquipmentAction(e.target.value === "equipment_remove" ? "remove" : "install"); }}>
        <option value="alteration">Major alteration</option><option value="repair">Major repair</option><option value="equipment_install">Equipment installed / replaced</option><option value="equipment_remove">Equipment removed</option><option value="reference">Reference only</option>
      </select>
      <label htmlFor={`${id}-date`}>Work date (leave blank if not established)</label><input id={`${id}-date`} name="date" type="date" required={applyEquipment} className={fieldClass} defaultValue={finding.event_date ?? ""} />
      <label htmlFor={`${id}-description`}>Description</label><textarea id={`${id}-description`} name="description" className={`${fieldClass} h-auto py-2`} defaultValue={finding.description} rows={3} maxLength={10000} />
      <label htmlFor={`${id}-entry`}>Same work already recorded in a logbook?</label><select id={`${id}-entry`} name="log_entry_id" className={fieldClass} defaultValue=""><option value="">Keep as a document-backed historical event</option>{entries.map((entry) => <option key={entry.id} value={entry.id}>{entry.entry_date || "Undated"} · {entry.title}</option>)}</select>
      <p className="text-small text-on-cover-2">Linking keeps the document evidence without creating another logbook entry.</p>
      {selectedKind !== "reference" && <label className="flex min-h-11 items-center gap-2"><input name="apply_equipment" type="checkbox" checked={applyEquipment} onChange={(e) => setApplyEquipment(e.target.checked)} />Also update the installed equipment list</label>}
      {applyEquipment && <fieldset className="flex flex-col gap-2"><legend>Explicit equipment change</legend>
        <p className="text-small text-on-cover-2">Only choose this if this reviewed action should change your equipment list. A date and equipment identity are required. Newer equipment history is protected.</p>
        <label htmlFor={`${id}-target`}>Equipment record</label><select id={`${id}-target`} name="component_id" required={selectedKind === "equipment_remove"} className={fieldClass} value={targetComponent} onChange={(e) => setTargetComponent(e.target.value)}><option value="">{selectedKind === "equipment_remove" ? "Choose existing equipment" : "Create a new equipment record"}</option>{components.map((component) => <option key={component.id} value={component.id}>{[component.name, component.part_number && `P/N ${component.part_number}`, component.serial_number ? `S/N ${component.serial_number}` : component.install_date && `installed ${component.install_date}`].filter(Boolean).join(" · ")}</option>)}</select>
        <label htmlFor={`${id}-action`}>Action</label><select id={`${id}-action`} name="equipment_action" className={fieldClass} value={equipmentAction} onChange={(e) => setEquipmentAction(e.target.value)}><option value="install">Mark installed on the reviewed date</option><option value="remove" disabled={!targetComponent}>Mark removed on the reviewed date</option></select>
        {!targetComponent && selectedKind !== "equipment_remove" && <>
          <label htmlFor={`${id}-name`}>Equipment name</label><input id={`${id}-name`} name="component_name" className={fieldClass} defaultValue={finding.title} required maxLength={300} />
          <label htmlFor={`${id}-component-kind`}>This record represents</label><select id={`${id}-component-kind`} name="component_kind" className={fieldClass} required defaultValue=""><option value="">Choose a component type</option><option value="engine">Complete engine</option><option value="propeller">Complete propeller</option><option value="accessory">Accessory or engine part</option><option value="equipment">Other equipment</option></select>
          <label htmlFor={`${id}-category`}>Category</label><select id={`${id}-category`} name="category" className={fieldClass} required defaultValue=""><option value="">Choose a category</option>{[["airframe", "Airframe"], ["engine", "Engine"], ["prop", "Propeller"], ["avionics", "Avionics"], ["other", "Other"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          {(["make", "model", "part_number", "serial_number"] as const).map((key) => <label key={key} htmlFor={`${id}-${key}`}>{({ make: "Manufacturer", model: "Model", part_number: "Part number", serial_number: "Serial number" })[key]}<input id={`${id}-${key}`} name={key} className={fieldClass} defaultValue={finding.finding?.[key] ?? ""} maxLength={300} /></label>)}
        </>}
      </fieldset>}
      {error && <p role="alert">{error} Your edits have been retained.</p>}
      <p className="text-small text-on-cover-2">Historical-only review leaves equipment and compliance unchanged. Explicit equipment changes update your list; removal also retires AD tracking linked to that equipment. Review the source with your mechanic before relying on it.</p>
      <div className="flex flex-wrap gap-2"><button type="submit" disabled={busy} className={buttonClass("on-mat", "s")}>Add to history</button><button type="button" disabled={busy} className={buttonClass("on-mat", "s")} onClick={(e) => void submit(e.currentTarget.form!, "dismiss")}>Dismiss finding</button></div>
    </> : <p>{finding.event_date || "Date not established"} · {finding.description} · Awaiting an aircraft editor’s review.</p>}
  </form>;
}

export function ReadExistingForms({ aircraftId }: { aircraftId: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" className={buttonClass("on-board", "s")} disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        const response = await fetch(`/api/aircraft/${aircraftId}/documents/analyze`, { method: "POST" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        setMessage(body.queued ? `Queued ${body.queued} documents to look for Form 337s. Open a document to review findings.${body.remaining ? ` ${body.remaining} remain; choose Read existing Form 337s again to continue.` : ""}` : "All Form 337 and Other documents already have a read. Open one to check its status or retry.");
      } catch (e) { setMessage(e instanceof Error ? e.message : "Could not queue documents. Try again."); }
      finally { setBusy(false); }
    }}>Read existing Form 337s</button>
    <p role="status" className="max-w-prose text-small">{message || "Checks Form 337 and Other documents using your AI allowance; findings require review."}</p>
  </div>;
}
