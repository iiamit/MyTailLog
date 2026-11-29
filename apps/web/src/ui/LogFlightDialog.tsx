"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Minus, Plus } from "lucide-react";
import type { DueItem, MeterName, MeterView } from "@/lib/due/engine";
import { addOilOnly, logFlight } from "@/lib/actions/logFlight";
import {
  OIL_CHOICES, lowerReading, movedLine, oilQuarts, parseMeter, savedMessage, stepMeter, validateFlight, whatMoves, type OilChoice,
} from "@/lib/v2/logFlight";
import { fmtDate } from "@/lib/due/engine";
import { buttonClass } from "@/ui/Button";
import { fieldClass } from "@/ui/Form";

export type LogFlightMode = "flight" | "oil";
const OPEN_EVENT = "mtl:log-flight";

/** Opens the dialog from anywhere in the binder (the Add menu, its letter keys, the phone's Add sheet). */
export function openLogFlight(mode: LogFlightMode) {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: mode }));
}

type Status = { meters: Record<MeterName, MeterView>; items: DueItem[] };

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * W-ADD-01 Log a flight dialog (520px, centred over the board), or Add oil with only the oil fields. Mounted once
 * in the aircraft layout for editors. Shows what each hours item moves to before saving, warns on a reading lower
 * than the last one, and refreshes the open board after saving.
 * shortcut: "Read the tach from a photo" is left out on the web: there is no server-side tach reader, and the
 * phones read the tach on the device (09 §2.10). Readings saved here are typed by hand (source manual).
 */
export function LogFlightDialog({ aircraftId, tail }: { aircraftId: string; tail: string }) {
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<LogFlightMode>("flight");
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [date, setDate] = useState("");
  const [tach, setTach] = useState("");
  const [hobbs, setHobbs] = useState("");
  const [oil, setOil] = useState<OilChoice>("0");
  const [otherQuarts, setOtherQuarts] = useState("");
  const [error, setError] = useState("");
  const [warnLower, setWarnLower] = useState<{ meter: "tach" | "hobbs"; last: number; asOf: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  // The fields render only while the dialog is open, so a closed dialog adds no second "Tach" or status to the page.
  const [isOpen, setIsOpen] = useState(false);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const res = await fetch(`/api/aircraft/${aircraftId}/status`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as Status;
      setStatus({ meters: body.meters, items: body.items });
    } catch {
      setLoadError(true);
    }
  }, [aircraftId]);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const m = (e as CustomEvent<LogFlightMode>).detail === "oil" ? "oil" : "flight";
      setMode(m);
      setDate(localToday());
      setTach("");
      setHobbs("");
      setOil(m === "oil" ? "1" : "0");
      setOtherQuarts("");
      setError("");
      setWarnLower(null);
      setStatus(null);
      setIsOpen(true);
      if (m === "flight") void load();
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, [load]);

  // Opened after the fields render, so showModal focuses the first one.
  useEffect(() => {
    if (isOpen && !ref.current?.open) ref.current?.showModal();
  }, [isOpen]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const tachV = parseMeter(tach);
  const hobbsV = parseMeter(hobbs);
  const input = { tach: tachV === "invalid" ? null : tachV, hobbs: hobbsV === "invalid" ? null : hobbsV };
  const moved = status ? whatMoves(status.meters, status.items, input) : [];
  const lastTach = status?.meters.tach ?? null;
  const lastHobbs = status?.meters.hobbs ?? null;
  const close = () => ref.current?.close();

  const save = async (saveAnyway: boolean) => {
    setError("");
    const quarts = oilQuarts(oil, otherQuarts);
    if (quarts === "invalid" || quarts == null) return setError("Enter the quarts added as a number, up to 20.");
    let r;
    setBusy(true);
    try {
      if (mode === "oil") {
        r = await addOilOnly(aircraftId, { date, quarts });
      } else {
        if (tachV === "invalid" || hobbsV === "invalid") return setError("Enter the meter as a number, like 1234.5.");
        const invalid = validateFlight(input);
        if (invalid) return setError(invalid);
        const lower = status ? lowerReading(status.meters, input) : null;
        if (lower && !saveAnyway) return setWarnLower(lower);
        r = await logFlight(aircraftId, { date, ...input, quarts, saveAnyway });
      }
    } catch {
      return setError("That didn't save. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      if (r.lower) return setWarnLower(r.lower);
      return setError(r.error);
    }
    close();
    setToast(mode === "oil" ? "Saved. Oil added." : savedMessage(moved));
    router.refresh();
  };

  const meterField = (
    name: "tach" | "hobbs",
    label: string,
    value: string,
    set: (v: string) => void,
    last: MeterView | null,
    optional: boolean,
  ) => {
    const v = parseMeter(value);
    const num = v === "invalid" ? null : v;
    const helpId = `log-${name}-help`;
    return (
      <div>
        <label htmlFor={`log-${name}`} className="text-label">
          {label} {optional && <span className="font-normal text-ink-3">(optional)</span>}
        </label>
        <div className="mt-1 flex items-stretch gap-1">
          <button
            type="button"
            className={`${buttonClass("secondary", "m")} min-h-11 min-w-11 justify-center px-0`}
            aria-label={`${label} minus 0.1`}
            onClick={() => set(String(stepMeter(num, last?.face ?? null, -0.1)))}
          >
            <Minus aria-hidden size={16} />
          </button>
          <input
            id={`log-${name}`}
            name={name}
            inputMode="decimal"
            autoComplete="off"
            className={`${fieldClass} mt-0 text-center`}
            value={value}
            placeholder={last?.face != null ? last.face.toFixed(1) : ""}
            aria-describedby={helpId}
            aria-invalid={v === "invalid" || undefined}
            onChange={(e) => {
              set(e.target.value);
              setWarnLower(null);
            }}
          />
          <button
            type="button"
            className={`${buttonClass("secondary", "m")} min-h-11 min-w-11 justify-center px-0`}
            aria-label={`${label} plus 0.1`}
            onClick={() => set(String(stepMeter(num, last?.face ?? null, 0.1)))}
          >
            <Plus aria-hidden size={16} />
          </button>
        </div>
        <p id={helpId} className="mt-1 text-small text-ink-3">
          {last?.face != null ? `Last ${last.face.toFixed(1)}${last.asOf ? ` on ${fmtDate(last.asOf)}` : ""}` : status ? "No reading on record yet." : ""}
        </p>
      </div>
    );
  };

  return (
    <>
      <dialog
        ref={ref}
        aria-labelledby="log-flight-title"
        className="m-auto max-h-[90vh] w-[min(520px,calc(100vw-32px))] overflow-auto rounded-leaf bg-leaf p-0 text-ink shadow-leaf backdrop:bg-mat/60"
        onClose={() => {
          setWarnLower(null);
          setIsOpen(false);
        }}
      >
        {isOpen && <form
          method="dialog"
          className="grid gap-4 p-6"
          onSubmit={(e) => {
            e.preventDefault();
            void save(false);
          }}
        >
          <div>
            <h2 id="log-flight-title" className="text-heading">{mode === "oil" ? "Add oil" : "Log a flight"}</h2>
            <p className="text-small text-ink-3">{tail}</p>
          </div>
          <label className="text-label">
            Date
            <input type="date" className={fieldClass} value={date} max={localToday()} required onChange={(e) => setDate(e.target.value)} />
          </label>
          {mode === "flight" && (
            <>
              {meterField("tach", "Tach", tach, setTach, lastTach, false)}
              {meterField("hobbs", "Hobbs", hobbs, setHobbs, lastHobbs, true)}
            </>
          )}
          <fieldset>
            <legend className="text-label">Oil added</legend>
            <div className="mt-1 flex flex-wrap gap-1">
              {OIL_CHOICES.filter((c) => mode === "flight" || c !== "0").map((c) => (
                <label key={c} className={`state-layer flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-control border px-3 text-body ${oil === c ? "border-ink bg-leaf-2 font-semibold" : "border-control-border"}`}>
                  <input type="radio" name="oil" value={c} checked={oil === c} onChange={() => setOil(c)} className="sr-only" />
                  {c === "other" ? "Other" : `${c} qt`}
                </label>
              ))}
            </div>
            {oil === "other" && (
              <label className="mt-2 block text-label">
                Quarts
                <input inputMode="decimal" className={fieldClass} value={otherQuarts} onChange={(e) => setOtherQuarts(e.target.value)} />
              </label>
            )}
          </fieldset>
          {mode === "flight" && (
            <section aria-labelledby="log-moves" className="rounded-control border border-rule p-3">
              <h3 id="log-moves" className="text-section">What moves</h3>
              <div aria-live="polite" className="mt-1 text-small text-ink-2">
                {loadError ? (
                  <p>
                    Couldn&apos;t load what&apos;s due, so there&apos;s no preview. You can still save.{" "}
                    <button type="button" className="font-semibold text-board-ink underline" onClick={() => void load()}>Try again</button>
                  </p>
                ) : !status ? (
                  <p>Loading what&apos;s due…</p>
                ) : moved.length ? (
                  <ul className="space-y-0.5">{moved.slice(0, 6).map((m) => <li key={m.key}>{movedLine(m)}</li>)}</ul>
                ) : (
                  <p>Type the tach or hobbs to see which items move.</p>
                )}
              </div>
            </section>
          )}
          {warnLower && (
            <div role="alert" className="rounded-control border-2 border-alarm p-3 text-body">
              <p>
                That&apos;s lower than the last reading, {warnLower.last.toFixed(1)}
                {warnLower.asOf ? ` on ${fmtDate(warnLower.asOf)}` : ""}. Was a meter replaced?
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" disabled={busy} className={buttonClass("secondary", "s")} onClick={() => void save(true)}>Save anyway</button>
                <a href={`/aircraft/${aircraftId}/hours?panel=replacement`} className={buttonClass("quiet", "s")}>Record a replacement</a>
              </div>
            </div>
          )}
          {error && <p role="alert" className="text-body text-alarm-text">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass("quiet", "m")} onClick={close}>Cancel</button>
            <button type="submit" disabled={busy} className={buttonClass("primary", "m")}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </form>}
      </dialog>
      {/* The live region stays mounted so the toast is announced; the status itself exists only while it shows. */}
      <div aria-live="polite" aria-atomic="true">
        {toast && (
          <p role="status" className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-control bg-ink px-3 py-2 text-[15px] font-semibold text-leaf shadow-leaf">
            {toast}
          </p>
        )}
      </div>
    </>
  );
}
