"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { MapModel } from "@/lib/mapModel";
import { dateAt, layoutMap, posAt } from "@/ui/map/map-layout";
import { LINE_TOKEN } from "@/lib/v2/status";
import { aircraftBase, moveSpineCursor, spineClickHref, spineDateLabel, spineRangeHref } from "@/lib/v2/spine";

/**
 * The spine's strip (02 §4.2, 10 §8.1, 03 §7): every line thin, gaps, interchanges, planned and suggested visits,
 * rings ahead, squawks (when the screen asks), today and the window, drawn at its measured pixel width so rings stay
 * round. Clicking a point before today opens the map at ±2 years around it; after today, Plan ahead at that date.
 *
 * Keyboard (03 §7.2, 08 C-BOOKS-03): one focusable `role="group"` named after the life and the window. Left and Right
 * move a date cursor by a year (a month after today), Shift by five years (six months); Home goes to the start of
 * life, End to today; Enter acts as a click at the cursor; Shift+Enter starts a range and a second Shift+Enter opens
 * the map on it; Esc clears the cursor. The cursor's date is announced.
 */
export function SpineStrip({
  model,
  window,
  href,
  name,
  squawks = false,
}: {
  model: MapModel;
  window?: { from: string; to: string } | null;
  /** Any link under the aircraft; the strip builds its own map and Plan ahead addresses from it. */
  href: string;
  /** The group's accessible name: "Life of N734DM, 1978 to 2027. This screen covers the next twelve months." */
  name: string;
  /** Open (filled) and resolved (hollow) squawk diamonds: on Maintenance › Squawks only (03 §7.1). */
  squawks?: boolean;
}) {
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [hover, setHover] = useState<{ x: number; date: string } | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [rangeFrom, setRangeFrom] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const next = Math.round(e.contentRect.width);
      // CSS-hidden views report zero; keep the last usable layout until they reappear.
      if (next > 0) setWidth(next);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const opts = { size: "spine" as const, renderedWidth: width ?? undefined, window };
  const L = useMemo(() => layoutMap(model, opts), [model, width, window?.from, window?.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const k = (width ?? L.width) / L.width;
  const book = new Map(model.lines.map((l) => [l.lineId, l.logbook]));
  const sw = (v: string) => ({ strokeWidth: v, vectorEffect: "non-scaling-stroke" }) as React.CSSProperties;
  const base = aircraftBase(href);
  const bounds = { start: model.range.from, today: model.today, end: model.range.to };
  const at = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return dateAt(model, opts, ((clientX - r.left) / r.width) * L.width);
  };
  const go = (to: string) => {
    // On the map itself a click recentres it in place (replace); elsewhere it opens the map (push).
    if (typeof location !== "undefined" && to.split("?")[0] === location.pathname) router.replace(to);
    else router.push(to);
  };
  const cursorX = cursor ? posAt(model, opts, cursor) : null;
  const rangeX = rangeFrom ? posAt(model, opts, rangeFrom) : null;
  // Visit caps (03 §7.1): planned as small solid caps, suggested as outlined "cap plan" caps.
  const caps = model.visits
    .map((v) => ({ v, x: posAt(model, opts, v.weekOf) }))
    .filter((c): c is { v: MapModel["visits"][number]; x: number } => c.x != null);
  const capW = 8 / k;

  return (
    <div
      ref={ref}
      role="group"
      tabIndex={0}
      aria-label={name}
      aria-describedby={undefined}
      className="relative h-10 cursor-pointer rounded-[3px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ink"
      onMouseMove={(e) => {
        const d = at(e.clientX);
        setHover(d ? { x: e.clientX - ref.current!.getBoundingClientRect().left, date: d } : null);
      }}
      onMouseLeave={() => setHover(null)}
      onClick={(e) => {
        e.preventDefault();
        const d = at(e.clientX);
        if (d) go(spineClickHref(base, d, model.today));
      }}
      onBlur={() => setRangeFrom(null)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          if (cursor || rangeFrom) e.preventDefault();
          setCursor(null);
          setRangeFrom(null);
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          const d = cursor ?? model.today;
          if (e.shiftKey) {
            if (!rangeFrom) {
              setRangeFrom(d);
              setCursor(d);
            } else {
              setRangeFrom(null);
              go(spineRangeHref(base, rangeFrom, d));
            }
            return;
          }
          go(spineClickHref(base, d, model.today));
          return;
        }
        const next = moveSpineCursor(cursor, e.key, e.shiftKey, bounds);
        if (next) {
          e.preventDefault();
          setCursor(next);
        }
      }}
    >
      {/* x scales by k, y not at all; marks compensate (rx = r / k) so they stay round at every width. */}
      <svg aria-hidden viewBox={`0 0 ${L.width} 40`} className="block h-10 w-full" preserveAspectRatio="none">
        {L.window && <rect x={L.window.x} y={L.window.y} width={L.window.w} height={L.window.h} rx={3 / k} ry={3} fill="var(--color-board-ink)" fillOpacity={0.12} stroke="var(--color-board-ink)" style={sw("1.5px")} />}
        {rangeX != null && cursorX != null && (
          <rect x={Math.min(rangeX, cursorX)} y={1} width={Math.max(Math.abs(cursorX - rangeX), 1 / k)} height={38} fill="var(--color-ink)" fillOpacity={0.1} stroke="var(--color-ink)" strokeDasharray="3 3" style={sw("1px")} />
        )}
        {L.segments.map((s, i) => (
          <line
            key={i}
            x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2}
            stroke={LINE_TOKEN[book.get(s.lineId) ?? ""]}
            strokeOpacity={s.kind === "no_pages" ? 0.6 : 1}
            strokeLinecap={s.kind === "gap" || s.kind === "no_pages" ? "butt" : "round"}
            strokeDasharray={s.kind === "gap" ? "6 6" : s.kind === "future" ? "0.1 7" : undefined}
            style={sw(s.kind === "gap" ? "2px" : "var(--map-line-stroke-thin)")}
          />
        ))}
        {L.scaleBreak && <line x1={L.scaleBreak.x1} y1={L.scaleBreak.y1} x2={L.scaleBreak.x2} y2={L.scaleBreak.y2} stroke="var(--color-rule)" strokeDasharray="2 3" style={sw("1px")} />}
        {L.interchanges.map((x) => (
          <rect key={x.id} x={x.x} y={x.y} width={x.w} height={x.h} rx={4 / k} ry={4} fill="var(--color-leaf)" stroke="var(--color-ink)" strokeDasharray={x.dotted ? "2 2.5" : undefined} style={sw("1.5px")} />
        ))}
        {caps.map(({ v, x }) => (
          <rect
            key={`cap-${v.id ?? v.suggestionKey}`}
            data-visit={v.state}
            x={x - capW / 2} y={8} width={capW} height={24} rx={3 / k} ry={3}
            fill={v.state === "suggested" ? "var(--color-leaf)" : "var(--color-ink)"}
            fillOpacity={v.state === "suggested" ? 1 : 0.85}
            stroke="var(--color-ink)"
            strokeDasharray={v.state === "suggested" ? "2 2" : undefined}
            style={sw("1.5px")}
          />
        ))}
        {L.today && <line x1={L.today.x1} y1={0} x2={L.today.x2} y2={40} stroke="var(--color-ink)" style={sw("1.5px")} />}
        {L.rings.map((r) => (
          <ellipse
            key={r.itemKey}
            cx={r.x} cy={r.y} rx={3.5 / k} ry={3.5}
            fill={r.status === "overdue" ? "var(--color-alarm)" : "var(--color-leaf)"}
            stroke={r.status === "current" ? "var(--color-ink)" : "var(--color-alarm)"}
            style={sw("2px")}
          />
        ))}
        {squawks &&
          L.squawks.map((s) => (
            <path
              key={s.id}
              data-squawk={s.open ? "open" : "resolved"}
              d={`M ${s.x} ${s.y - 4} L ${s.x + 4 / k} ${s.y} L ${s.x} ${s.y + 4} L ${s.x - 4 / k} ${s.y} Z`}
              fill={s.open ? "var(--color-ink)" : "var(--color-leaf)"}
              stroke="var(--color-ink)"
              style={sw("1.5px")}
            />
          ))}
        {cursorX != null && <line x1={cursorX} y1={0} x2={cursorX} y2={40} stroke="var(--color-board-ink)" strokeDasharray="2 2" style={sw("2px")} />}
      </svg>
      {(cursor || hover) && (
        <span
          aria-hidden
          className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-[3px] bg-ink px-2 py-0.5 text-[13px] font-semibold whitespace-nowrap text-leaf"
          style={{ left: cursor && cursorX != null ? cursorX * k : hover!.x }}
        >
          {spineDateLabel(cursor ?? hover!.date, model.today)}
        </span>
      )}
      <span className="sr-only" aria-live="polite" data-spine-cursor={cursor ?? ""}>
        {cursor
          ? `${spineDateLabel(cursor, model.today)}${rangeFrom ? `. Range from ${spineDateLabel(rangeFrom, model.today)}; Shift+Enter to open it` : ""}`
          : ""}
      </span>
    </div>
  );
}
