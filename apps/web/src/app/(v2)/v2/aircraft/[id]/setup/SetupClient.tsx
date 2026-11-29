"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isSupportedFile, rasterizeFile } from "@/lib/capture/importFiles";
import { makeThumbnail } from "@/lib/capture/thumbnail";
import type { ExtractedEntry } from "@/app/(v1)/aircraft/[id]/start/actions";
import { buttonClass } from "@/ui/Button";
import { Field, fieldClass } from "@/ui/Form";
import { TrustMark } from "@/ui/Marks";
import { annualPageEntries, confirmAnnualEntry, saveItemDate, saveMeters } from "./actions";

type Res = { ok: true } | { error: string };

/** A small form that saves on submit, says what happened, and refreshes the first status beside it. */
function useSave(onSaved?: () => void) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (p: Promise<Res>) => {
    setBusy(true);
    setMsg(null);
    const r = await p.catch(() => ({ error: "That didn't save. Check your connection and try again." }));
    setBusy(false);
    setMsg("error" in r ? { ok: false, text: r.error } : { ok: true, text: "Saved." });
    if (!("error" in r)) {
      onSaved?.();
      router.refresh();
    }
    return !("error" in r);
  };
  const said = msg && (
    <span role={msg.ok ? "status" : "alert"} className={`text-small ${msg.ok ? "text-ink-2" : "font-semibold text-alarm-text"}`}>
      {msg.text}
    </span>
  );
  return { run, busy, said };
}

export function MetersForm({ aircraftId, tach, hobbs }: { aircraftId: string; tach: number | null; hobbs: number | null }) {
  const { run, busy, said } = useSave();
  const [editing, setEditing] = useState(tach == null && hobbs == null);
  if (!editing)
    return (
      <p className="flex flex-wrap items-center gap-3 text-body">
        {[tach != null && `Tach ${tach.toFixed(1)}`, hobbs != null && `hobbs ${hobbs.toFixed(1)}`].filter(Boolean).join(", ")}
        <button type="button" className={buttonClass("quiet", "s")} onClick={() => setEditing(true)}>Change</button>
        {said}
      </p>
    );
  return (
    <form
      action={async (fd) => {
        await run(saveMeters(aircraftId, fd));
      }}
      className="grid gap-3"
    >
      <div className="grid max-w-[420px] grid-cols-2 gap-3">
        <Field label="Tach">
          <input name="tach" type="number" step="0.1" min="0" inputMode="decimal" defaultValue={tach ?? ""} className={fieldClass} />
        </Field>
        <Field label="Hobbs">
          <input name="hobbs" type="number" step="0.1" min="0" inputMode="decimal" defaultValue={hobbs ?? ""} className={fieldClass} />
        </Field>
      </div>
      <p className="text-small text-ink-3">No hobbs? The tach is enough.</p>
      <span className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy} className={buttonClass("secondary", "s")}>{busy ? "Saving…" : "Save meters"}</button>
        {said}
      </span>
    </form>
  );
}

/**
 * "Add date" for a Part 91 item: a DateInput, max today. `correct` changes the owner's own saved answer, which may
 * move it earlier (a mistyped, too-recent annual must be fixable before the first verdict relies on it).
 */
export function ItemDateForm({
  aircraftId,
  kind,
  label,
  today,
  cta = "Save",
  correct = false,
  defaultValue,
  onSaved,
}: {
  aircraftId: string;
  kind: string;
  label: string;
  today: string;
  cta?: string;
  correct?: boolean;
  defaultValue?: string;
  onSaved?: () => void;
}) {
  const { run, busy, said } = useSave(onSaved);
  return (
    <form
      action={async (fd) => {
        await run(saveItemDate(aircraftId, kind, fd));
      }}
      className="flex flex-wrap items-end gap-2"
    >
      {correct && <input type="hidden" name="correct" value="1" />}
      <Field label={label}>
        <input name="date" type="date" max={today} required defaultValue={defaultValue} className={`${fieldClass} w-[180px]!`} />
      </Field>
      <button type="submit" disabled={busy} className={`${buttonClass("secondary", "s")} mb-1`}>{busy ? "Saving…" : cta}</button>
      {said && <span className="mb-2">{said}</span>}
    </form>
  );
}

type Read =
  | { at: "choose" }
  | { at: "working"; message: string }
  | { at: "pick"; entries: ExtractedEntry[]; photo: string | null };

const looksAnnual = (t: string) => /\bannual\b/i.test(t);

/**
 * W-SETUP-01 Last annual: "Type the date" or "Find it on a scanned page" (the inline read ported from v1 /start).
 * The read uploads one page to the airframe logbook, reads it and lists its entries; the annual counts only after
 * "That's right". Typing stays one tap away and needs no AI, so it is the resilient path.
 */
export function LastAnnual({
  aircraftId,
  airframeLogbookId,
  today,
  correct = false,
  current,
  onSaved,
  readingBusy = false,
}: {
  aircraftId: string;
  airframeLogbookId: string | null;
  today: string;
  /** Changing a saved annual rather than giving the first one. */
  correct?: boolean;
  current?: string;
  onSaved?: () => void;
  /** Over 70% of the shared AI budget is spent (M8): typing leads, and reading a page becomes the secondary way. */
  readingBusy?: boolean;
}) {
  const [mode, setMode] = useState<"type" | "page">("type");
  const [read, setRead] = useState<Read>({ at: "choose" });
  // The photographed page is shown from a local object URL; release it when the pick list goes away.
  const photo = read.at === "pick" ? read.photo : null;
  useEffect(
    () => () => {
      if (photo) URL.revokeObjectURL(photo);
    },
    [photo],
  );
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  async function onFile(file: File | undefined) {
    if (!file || !airframeLogbookId) return;
    if (!isSupportedFile(file)) return setError("Use a photo (JPEG or PNG) or a PDF.");
    setError(null);
    try {
      setRead({ at: "working", message: "Preparing the photo…" });
      let blob: Blob | null = null;
      // The first page only; a multi-page PDF belongs in Add pages.
      await rasterizeFile(file, async (p, i) => {
        if (i === 1) blob = p.blob;
      });
      if (!blob) throw new Error("Couldn't read that file.");
      const pageId = crypto.randomUUID();
      const fd = new FormData();
      fd.set("image", blob, `${pageId}.jpg`);
      fd.set("thumbnail", await makeThumbnail(blob), `${pageId}_thumb.jpg`);
      fd.set("pageId", pageId);
      fd.set("logbookId", airframeLogbookId);
      fd.set("capturedAt", new Date().toISOString());
      fd.set("isHandwritten", "true"); // unknown, so the stronger reading path
      setRead({ at: "working", message: "Uploading…" });
      const up = await fetch(`/api/aircraft/${aircraftId}/capture`, { method: "POST", body: fd });
      if (!up.ok) throw new Error("The upload didn't go through. Check your connection and try again.");
      setRead({ at: "working", message: "Reading the page. This can take up to a minute…" });
      const ex = await fetch(`/api/pages/${pageId}/extract`, { method: "POST" });
      if (ex.status === 429) {
        // B-ALLOWANCE (F01): the page is kept; the annual stays unknown until an entry is confirmed.
        setPaused(true);
        throw new Error("Reading is paused for now. The page is saved and is read when the allowance frees up. Type the date to finish setup now.");
      }
      if (!ex.ok) {
        const body = (await ex.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Couldn't read the page.");
      }
      const entries = await annualPageEntries(aircraftId, pageId);
      if (entries.length === 0) throw new Error("We couldn't find an annual on this page. Try the page before, or type the date.");
      setRead({ at: "pick", entries, photo: URL.createObjectURL(blob) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      setRead({ at: "choose" });
    }
  }

  const segment = (m: "type" | "page", label: string) => (
    <button
      type="button"
      aria-pressed={mode === m}
      onClick={() => {
        setMode(m);
        setError(null);
      }}
      className={`state-layer flex h-[34px] items-center rounded-[calc(var(--radius-control)-2px)] px-3 text-button-s ${mode === m ? "bg-ink text-leaf" : "text-ink"}`}
    >
      {label}
    </button>
  );

  return (
    <div className="grid gap-3">
      {readingBusy && mode === "type" ? (
        // Typing leads: reading a page may pause before it finishes, so it is offered second, not hidden.
        <p className="text-small text-ink-2">
          Reading pages is busy today, so typing the date is the quickest way.{" "}
          <button
            type="button"
            onClick={() => {
              setMode("page");
              setError(null);
            }}
            className="inline-flex min-h-11 items-center font-semibold text-ink underline decoration-dotted"
          >
            Find it on a scanned page instead
          </button>
        </p>
      ) : (
        <div role="group" aria-label="How to give the last annual" className="inline-flex w-fit flex-wrap rounded-control border border-control-border p-0.5">
          {segment("type", "Type the date")}
          {segment("page", "Find it on a scanned page")}
        </div>
      )}
      {mode === "page" && readingBusy && read.at === "choose" && (
        <p className="text-small text-ink-2">Reading is busy today and may pause before this page is read. Typing the date always works.</p>
      )}
      {mode === "type" && (
        <ItemDateForm
          aircraftId={aircraftId}
          kind="annual"
          label="Date of the last annual"
          today={today}
          correct={correct}
          defaultValue={current}
          onSaved={onSaved}
        />
      )}
      {mode === "page" && !online && <p className="text-small text-ink-2">Reading a page needs a connection. Type the date instead.</p>}
      {mode === "page" && online && !airframeLogbookId && (
        <p className="text-small text-ink-2">This aircraft has no airframe logbook to add the page to. Type the date instead.</p>
      )}
      {mode === "page" && online && airframeLogbookId && read.at === "choose" && (
        <div className="grid gap-2">
          <p className="text-small text-ink-2">
            Photograph the page with your most recent annual sign-off. It joins the airframe logbook, and its other entries wait in Review.
          </p>
          {/* The input is visually hidden, so the label carries the keyboard focus ring (WCAG 2.4.7). */}
          <label
            className={`${buttonClass("secondary", "s")} w-fit cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-focus has-[:focus-visible]:shadow-[0_0_0_2px_var(--color-focus-inner)]`}
          >
            Photograph or upload the page
            <input
              type="file"
              accept="image/jpeg,image/png,application/pdf"
              capture="environment"
              className="sr-only"
              onChange={(e) => onFile(e.target.files?.[0])}
            />
          </label>
        </div>
      )}
      {mode === "page" && read.at === "working" && (
        <p role="status" className="text-body text-ink-2">
          {read.message}
        </p>
      )}
      {mode === "page" && read.at === "pick" && (
        <PickAnnual
          aircraftId={aircraftId}
          entries={read.entries}
          photo={read.photo}
          today={today}
          correct={correct}
          onSaved={onSaved}
          onNone={() => {
            setMode("type");
            setRead({ at: "choose" });
          }}
        />
      )}
      {error && (
        <p role="alert" className="text-small font-semibold text-alarm-text">
          {error}
          {paused && (
            <>
              {" "}
              <Link href="/account/settings#ai" className="font-semibold text-ink underline decoration-dotted">Use your own AI key</Link>
            </>
          )}
        </p>
      )}
    </div>
  );
}

function PickAnnual({
  aircraftId,
  entries,
  photo,
  today,
  correct,
  onSaved,
  onNone,
}: {
  aircraftId: string;
  entries: ExtractedEntry[];
  photo: string | null;
  today: string;
  correct: boolean;
  onSaved?: () => void;
  onNone: () => void;
}) {
  const { run, busy, said } = useSave(onSaved);
  const initial = entries.find((e) => looksAnnual(e.text)) ?? entries[0];
  const [id, setId] = useState(initial.id);
  const chosen = entries.find((e) => e.id === id) ?? initial;
  const [date, setDate] = useState(chosen.entry_date ?? "");
  return (
    <div className="grid gap-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <fieldset className="min-w-0">
          <legend className="text-body">Which entry is the annual? Check the date against the page.</legend>
          <div className="mt-2 grid gap-1.5">
            {entries.map((e) => (
              <label
                key={e.id}
                className={`flex cursor-pointer gap-3 rounded-[var(--radius-s)] border px-3 py-2 text-small ${e.id === id ? "border-ink bg-leaf-2" : "border-rule"}`}
              >
                <input
                  type="radio"
                  name="annual-entry"
                  checked={e.id === id}
                  onChange={() => {
                    setId(e.id);
                    setDate(e.entry_date ?? "");
                  }}
                  className="mt-0.5"
                />
                <span className="w-[86px] shrink-0 tabular-nums text-ink-2">{e.entry_date ?? "no date"}</span>
                <span className="min-w-0 flex-1">{e.text.slice(0, 120) || "No text read"}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {photo && (
          // eslint-disable-next-line @next/next/no-img-element -- a local object URL of the page just photographed
          <img src={photo} alt="The page you photographed" className="max-h-64 w-auto rounded-[var(--radius-s)] border border-rule" />
        )}
      </div>
      <p className="flex flex-wrap items-center gap-2 text-small text-ink-2">
        {chosen.entry_date ?? "No date read"}
        {chosen.tach != null ? ` at tach ${chosen.tach.toFixed(1)}` : ""}
        <TrustMark level="ai_read" label="read by AI" />
        <span>Check it against the page.</span>
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Annual date">
          <input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} className={`${fieldClass} w-[180px]!`} />
        </Field>
        <button
          type="button"
          disabled={busy || !date}
          className={`${buttonClass("secondary", "s")} mb-1`}
          onClick={() => run(confirmAnnualEntry(aircraftId, id, date, correct))}
        >
          {busy ? "Saving…" : "That's right"}
        </button>
        <button type="button" className={`${buttonClass("quiet", "s")} mb-1`} onClick={onNone}>
          None of these
        </button>
        {said && <span className="mb-2">{said}</span>}
      </div>
      <p className="text-small text-ink-3">Confirming marks this entry confirmed. The page&apos;s other entries wait in Review.</p>
    </div>
  );
}

export function RemindersToggle({ on, email }: { on: boolean; email: string }) {
  const { run, busy, said } = useSave();
  const [checked, setChecked] = useState(on);
  return (
    <div className="grid gap-1">
      <label className="flex items-start gap-3 text-body">
        <input
          type="checkbox"
          checked={checked}
          disabled={busy}
          onChange={async (e) => {
            const next = e.target.checked;
            setChecked(next);
            // The preferences endpoint merges, so this only flips the master switch.
            const saved = await run(
              fetch("/api/me/preferences", {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ notify_due: next }),
              }).then((r) => (r.ok ? { ok: true as const } : { error: "That didn't save. Try again." })),
            );
            // The box must show what is saved: it decides whether due-date emails go out.
            if (!saved) setChecked(!next);
          }}
          className="mt-1 size-[18px] shrink-0"
        />
        <span>
          <span className="block font-semibold">Email me before anything comes due</span>
          <span className="block text-small text-ink-3">To {email}. You can change the lead time for each item later.</span>
        </span>
      </label>
      {said}
    </div>
  );
}

/**
 * A saved last annual: its date and where it came from, with "Change" (W-SETUP-01: every answer can be changed
 * after it is saved). The owner's own typed date can be corrected to any date, earlier included. A date from a
 * confirmed logbook entry is corrected at that entry, from the item page; setup can still record a newer annual.
 */
export function KnownAnnual({
  aircraftId,
  airframeLogbookId,
  today,
  date,
  dateLabel,
  source,
  entryBacked,
  itemHref,
}: {
  aircraftId: string;
  airframeLogbookId: string | null;
  today: string;
  date: string;
  dateLabel: string;
  source: string;
  entryBacked: boolean;
  itemHref: string | null;
}) {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  if (!editing)
    return (
      <p className="flex flex-wrap items-center gap-3 text-body">
        <span>
          {dateLabel}
          {source}
        </span>
        <button
          type="button"
          className={buttonClass("quiet", "s")}
          onClick={() => {
            setSaved(false);
            setEditing(true);
          }}
        >
          Change
        </button>
        {saved && (
          <span role="status" className="text-small text-ink-2">
            Saved.
          </span>
        )}
      </p>
    );
  return (
    <div className="grid gap-3">
      <p className="text-small text-ink-2">
        Saved: {dateLabel}
        {source}.{" "}
        {entryBacked ? (
          <>
            That date comes from a confirmed logbook entry, so an earlier date can&apos;t replace it here.{" "}
            {itemHref && (
              <Link href={itemHref} className="font-semibold text-ink underline">
                Open the annual to correct that entry
              </Link>
            )}
          </>
        ) : (
          "Give the right date, or find it on a scanned page."
        )}
      </p>
      <LastAnnual
        aircraftId={aircraftId}
        airframeLogbookId={airframeLogbookId}
        today={today}
        correct
        current={entryBacked ? undefined : date}
        onSaved={() => {
          setSaved(true);
          setEditing(false);
        }}
      />
      <button type="button" className={`${buttonClass("quiet", "s")} w-fit`} onClick={() => setEditing(false)}>
        Cancel
      </button>
    </div>
  );
}
