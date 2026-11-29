"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Leaf, Leaves, SourceMat } from "@/ui/Board";
import { buttonClass } from "@/ui/Button";
import { fieldClass } from "@/ui/Form";
import { openSource } from "@/ui/SourceView";
import { RouteMap, type StopInfo } from "@/ui/RouteMap";
import type { MapModel } from "@/lib/mapModel";
import { entryBox, type Box } from "@/lib/v2/books";
import { enterAction, pushRecent, readRecent, readsAsQuestion, submitQuery } from "@/lib/v2/ask";

/** What the map of matches needs, loaded on the server (the Logbooks map's model). */
export type AskMap = { model: MapModel; stopInfo: Record<string, StopInfo>; ringNames: Record<string, string> };
type Citation = { id: string; date: string | null; label: string; snippet: string; pageId: string | null };
type Match = { id: string; entry_date: string | null; description: string | null; work_performed: string | null; page_id?: string | null; field_boxes?: Record<string, Box | null> | null };
const SUGGESTIONS = [
  "When was the last annual inspection?",
  "When was the engine last overhauled?",
  "What ADs have been complied with?",
  "When was the transponder last certified?",
  "What avionics have been installed?",
];

export function AskDesk({ aircraftId, tail, initialQuestion, map }: { aircraftId: string; tail: string; initialQuestion: string; map: AskMap | null }) {
  const [question, setQuestion] = useState(initialQuestion);
  const [asked, setAsked] = useState("");
  const [answer, setAnswer] = useState("");
  const [citations, setCitations] = useState<Citation[]>([]);
  const [selected, setSelected] = useState<Citation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  const [searchError, setSearchError] = useState("");
  const [searching, setSearching] = useState(Boolean(initialQuestion.trim()));
  const [recent, setRecent] = useState<string[]>([]);
  const opened = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const a = `/aircraft/${aircraftId}`;
  const mode = enterAction(question);
  const lit = useMemo(() => [...new Set([...matches.map((m) => m.id), ...citations.map((c) => c.id)])], [matches, citations]);
  const mapQuery = (asked || question).trim();

  // The field is the page's subject: arriving here (from `/`, Ctrl+K or a link) puts the cursor in it, text selected.
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
    const timer = setTimeout(() => setRecent(readRecent(aircraftId)), 0);
    return () => clearTimeout(timer);
  }, [aircraftId]);

  const runSearch = useCallback(async (q: string) => {
    setSearching(true); setSearchError(""); setAnswer(""); setCitations([]); setSelected(null); setError(""); setAsked("");
    setRecent(pushRecent(aircraftId, q));
    const { data, error } = await createClient().rpc("search_log_entries", { target_aircraft: aircraftId, q })
      .eq("owner_confirmed", true).limit(20);
    setMatches((data ?? []) as Match[]);
    setSearchError(error?.message ?? "");
    setSearching(false);
  }, [aircraftId]);

  useEffect(() => {
    const q = question.trim();
    if (!q) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const { data, error } = await createClient().rpc("search_log_entries", { target_aircraft: aircraftId, q })
        .eq("owner_confirmed", true).limit(20);
      if (cancelled) return;
      setMatches((data ?? []) as Match[]);
      setSearchError(error?.message ?? "");
      setSearching(false);
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [aircraftId, question]);

  const ask = useCallback(async (raw: string) => {
    const q = raw.trim();
    if (!q || busy) return;
    setRecent(pushRecent(aircraftId, q));
    setQuestion(q); setAsked(q); setBusy(true); setError(""); setAnswer(""); setCitations([]); setSelected(null);
    try {
      const response = await fetch(`/api/aircraft/${aircraftId}/ask`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: q }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "The reader could not answer. Try again.");
      const sources: Citation[] = result.citations ?? [];
      setAnswer(result.answer ?? ""); setCitations(sources); setSelected(sources.find((c) => c.pageId) ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't reach the reader. Try again.");
    } finally { setBusy(false); }
  }, [aircraftId, busy]);

  useEffect(() => {
    if (opened.current || !initialQuestion.trim()) return;
    if (readsAsQuestion(initialQuestion)) {
      const timer = setTimeout(() => { opened.current = true; void ask(initialQuestion); }, 0);
      return () => clearTimeout(timer);
    }
  }, [ask, initialQuestion]);

  return <Leaves split="1.6fr 1fr">
    <Leaf label="Ask your logbook">
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void submitQuery(question, { search: runSearch, ask }); }} className="flex flex-wrap items-end gap-2">
        <label className="min-w-[220px] flex-1 text-label">Search the logbooks, or ask a question
          <input ref={field} id="ask-field" className={fieldClass} type="search" maxLength={2000} value={question} aria-describedby="ask-keyhint" onChange={(e) => { setQuestion(e.target.value); setMatches([]); setSearchError(""); setSearching(Boolean(e.target.value.trim())); }} placeholder="When was the last annual inspection?" />
        </label>
        <button className={buttonClass("primary")} type="submit" disabled={busy || !question.trim()}>{busy ? "Reading…" : mode === "ask" ? "Ask" : "Search"}</button>
        {mode === "search" && <button className={buttonClass("secondary")} type="button" disabled={busy} onClick={() => void ask(question)}>Ask the reader</button>}
      </form>
      <p id="ask-keyhint" className="mt-2 text-small text-ink-3">
        <kbd className="rounded-leaf border border-rule-2 px-1.5 py-0.5 font-[inherit] text-[13px] font-semibold">Enter</kbd>{" "}
        {mode === "ask" ? "to ask the reader. A question uses your Ask allowance." : "to search confirmed entries. Searching is free; end with ? to ask the reader."}
      </p>
      <p className="mt-1 text-small text-ink-3">Answers come only from confirmed entries. Check the source page before relying on a date or hour.</p>
      <div className="mt-4 flex flex-wrap gap-2" aria-label="Suggested questions">
        {SUGGESTIONS.map((q) => <button key={q} type="button" disabled={busy} onClick={() => void ask(q)} className="state-layer min-h-11 rounded-pill border border-control-border px-3 py-1.5 text-small text-ink-2 disabled:opacity-50">{q}</button>)}
      </div>
      {recent.length > 0 && <section aria-labelledby="ask-recent" className="mt-4">
        <h2 id="ask-recent" className="text-section">Recent</h2>
        <ul className="mt-1 flex flex-wrap gap-2">{recent.map((r) => <li key={r}>
          <button type="button" disabled={busy} onClick={() => { setQuestion(r); void submitQuery(r, { search: runSearch, ask }); }} className="state-layer min-h-11 rounded-control border border-rule px-3 py-1.5 text-small text-ink-2 disabled:opacity-50">{r}</button>
        </li>)}</ul>
      </section>}
      {error && <p role="alert" className="mt-5 text-body text-alarm-text">{error} Search still works in the <Link className="underline" href={`${a}/logbooks/list`}>entries list</Link>.</p>}
      {busy && <p role="status" className="mt-6 text-body">Reading for “{asked}”…</p>}
      {answer && <section aria-label="Answer" className="mt-6 border-t-2 border-ink pt-4">
        <h2 className="text-heading">Answer</h2>
        <p className="mt-2 whitespace-pre-wrap text-body text-ink-2">{answer}</p>
        {citations.length > 0 && <><h3 className="mt-5 text-section">Source entries</h3><ul className="mt-2 space-y-2">{citations.map((c) => <li key={c.id}>
          <button type="button" onClick={(e) => { setSelected(c); if (c.pageId) openSource(e.currentTarget); }} className="state-layer w-full rounded-control border border-control-border p-3 text-left" aria-pressed={selected?.id === c.id}>
            <span className="text-label">{c.label} · {c.date ?? "Undated"}</span><span className="mt-1 block text-small text-ink-2">{c.snippet}</span>
          </button>
          <Link href={`${a}/logbooks/entries/${c.id}`} className="mt-1 inline-block text-small text-board-ink underline">Open entry</Link>
        </li>)}</ul></>}
      </section>}
      {question.trim() && searchError && <p role="alert" className="mt-4 text-small text-alarm-text">Couldn&apos;t search entries: {searchError}</p>}
      {question.trim() && !searchError && <section aria-label="Matching entries" className="mt-6 border-t border-rule pt-4">
        <h2 className="text-heading">Matching entries</h2>
        {searching ? <p role="status" className="mt-2 text-small text-ink-3">Searching confirmed entries…</p> : matches.length ? <ul className="mt-2 space-y-2">{matches.map((m) => <li key={m.id}><Link href={`${a}/logbooks/entries/${m.id}`} className="block rounded-control border border-control-border p-3 text-small hover:bg-leaf-2"><strong>{m.entry_date ?? "Undated"}</strong><MatchCrop pageId={m.page_id ?? null} box={entryBox({ field_boxes: m.field_boxes ?? null })} /><span className="mt-1 block text-ink-2">{(m.description || m.work_performed || "Entry").slice(0, 220)}</span></Link></li>)}</ul> : <p className="mt-2 text-small text-ink-3">No confirmed entries match these words.</p>}
      </section>}
      {map && question.trim() && lit.length > 0 && <section aria-labelledby="ask-map" className="mt-6 border-t border-rule pt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="ask-map" className="text-heading">{lit.length} {lit.length === 1 ? "match" : "matches"} on the map</h2>
          {enterAction(mapQuery) === "search" && <Link href={`${a}/logbooks/map?q=${encodeURIComponent(mapQuery.slice(0, 200))}`} className="text-small font-semibold text-board-ink underline">Open on the map</Link>}
        </div>
        <div className="mt-2">
          <RouteMap model={map.model} tail={tail} base={`${a}/logbooks/map`} aircraftPath={a} params={{ q: mapQuery.slice(0, 200) }} selected={null} stopInfo={map.stopInfo} ringNames={map.ringNames} lit={lit} push />
        </div>
      </section>}
      <Link href={`${a}/logbooks/list${question.trim() ? `?q=${encodeURIComponent(question.trim())}` : ""}`} className="mt-6 inline-block text-small font-semibold text-board-ink underline">Search matching entries instead</Link>
    </Leaf>
    {selected?.pageId ? <SourceMat title={`${selected.label} · ${selected.date ?? "Undated"}`} meta="Read the original page before relying on this answer.">
      {/* eslint-disable-next-line @next/next/no-img-element -- per-user image endpoint */}
      <img src={`/api/page/${selected.pageId}/image`} alt={`Original scanned page cited by ${selected.label}`} className="w-full rounded-control" />
      <Link href={`${a}/logbooks/entries/${selected.id}`} className={buttonClass("on-mat")}>Open entry</Link>
    </SourceMat> : <SourceMat title="Source page"><p className="m-auto text-body text-on-cover-2">Ask a question, then select a cited entry to inspect its page.</p></SourceMat>}
  </Leaves>;
}

/**
 * The entry cropped from its scanned page (W-ASK-01 "page crops"), when the reader recorded where it sits. The crop
 * is drawn from the page's thumbnail, and only once its row scrolls into view, so a search with 20 matches does not
 * pull 20 full-resolution scans.
 */
function MatchCrop({ pageId, box }: { pageId: string | null; box: Box | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(false);
  const usable = !!pageId && !!box && box.w > 0 && box.h > 0;
  useEffect(() => {
    const el = ref.current;
    // Every browser the app supports has IntersectionObserver; without it the row simply shows no crop.
    if (!usable || shown || !el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((seen) => {
      if (seen.some((x) => x.isIntersecting)) {
        setShown(true);
        io.disconnect();
      }
    }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [usable, shown]);
  if (!usable) return null;
  return (
    <span
      ref={ref}
      aria-hidden
      className="mt-2 block h-14 w-full max-w-[420px] rounded-[2px] bg-leaf-2 bg-no-repeat"
      style={shown ? {
        backgroundImage: `url(/api/page/${pageId}/image?thumb=1)`,
        backgroundSize: `${100 / Math.max(box.w, 0.01)}% auto`,
        backgroundPosition: `${box.w >= 1 ? 0 : (box.x / (1 - box.w)) * 100}% ${box.h >= 1 ? 0 : (box.y / (1 - box.h)) * 100}%`,
      } : undefined}
    />
  );
}
