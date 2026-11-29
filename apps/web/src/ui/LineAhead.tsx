"use client";

import { useEffect, useRef, useState } from "react";
import { BOOK, LINE_TOKEN, capBoxes, laGeo, layoutLineAhead, monthTicks, xFor, type LaGeo, type RingInput } from "@/lib/v2/status";

/** A shop visit drawn across the lines it touches (02 §4.7 VisitCapsule). */
export type CapInput = { key: string; date: string; lines: string[]; kind: "suggested" | "planned" | "in_shop" | "awaiting_records"; label: string; name: string };

const RING: Record<string, { stroke: string; fill: string }> = {
  overdue: { stroke: "var(--color-alarm)", fill: "var(--color-alarm)" },
  due_soon: { stroke: "var(--color-alarm)", fill: "var(--color-leaf)" },
  current: { stroke: "var(--color-ink)", fill: "var(--color-leaf)" },
};

/**
 * The next twelve months on the books' lines (02 §4.5, 10 §8.3 status variant): solid stub, dotted future,
 * rings at due dates, today, month ticks. The DueTable is the full equivalent for screen readers; each ring is
 * still a button with its own name so keyboard users can select from the drawing. Visit caps sit behind the rings.
 *
 * WEB-04: laid out at its measured pixel width (lib/v2/status laGeo), so labels render at 13px and every ring and cap
 * has a 24px hit target at any width; below 560px of drawing the labels are dropped and the due list carries them.
 * Rings and caps form one composite (10 §10): a single tab stop, then Left/Right (or Up/Down) move along time,
 * Home/End jump to the ends, Enter or Space selects.
 */
export function LineAhead({
  from,
  to,
  lanes,
  rings,
  dim,
  selected,
  onSelect,
  summary,
  caps = [],
  selectedCap,
  onSelectCap,
  marker,
  title = "The line ahead: the next twelve months on each logbook line",
}: {
  from: string;
  to: string;
  lanes: string[];
  rings: (RingInput & { name: string })[];
  dim?: (key: string) => boolean;
  selected?: string | null;
  onSelect?: (key: string) => void;
  summary: string;
  caps?: CapInput[];
  selectedCap?: string | null;
  onSelectCap?: (key: string) => void;
  /** Plan ahead's DateScrubber (10 §8.3): the window from today to the date, a 2px ink line and its pill. */
  marker?: MarkerInput;
  title?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const g: LaGeo = laGeo(width);
  const LA = g;
  const { rings: placed, more } = layoutLineAhead(rings, lanes, from, to, capBoxes(caps, lanes, from, to, g), g);
  const x = (d: string) => xFor(d, from, to, g);
  // The scrubber's pill sits on the axis; ticks under it give way.
  const pillX = marker ? x(marker.date) : null;
  const ticks = monthTicks(from, to, g).filter((t) => pillX == null || Math.abs(t.x - pillX) > marker!.label.length * 3.3 + 24);
  const laneY = (i: number) => LA.laneTop + i * LA.laneGap;
  const top = laneY(0) - 20;
  const bottom = laneY(lanes.length - 1) + 20;
  const names = new Map(rings.map((r) => [r.key, r.name]));

  // The composite's stops in time order, caps and rings together. One is tabbable: the last focused, else the
  // selected one, else the first.
  const stops = [
    ...caps.filter((c) => c.lines.some((l) => lanes.includes(l))).map((c) => ({ id: `cap:${c.key}`, x: x(c.date) })),
    ...placed.map((r) => ({ id: `ring:${r.key}`, x: r.x })),
  ].sort((a, b) => a.x - b.x);
  const has = (id: string | null | undefined): id is string => !!id && stops.some((s) => s.id === id);
  const current = has(active) ? active : has(`ring:${selected}`) ? `ring:${selected}` : has(`cap:${selectedCap}`) ? `cap:${selectedCap}` : stops[0]?.id;
  const stopProps = (id: string, act: () => void) => ({
    "data-la-stop": id,
    tabIndex: id === current ? 0 : -1,
    onFocus: () => setActive(id),
    onClick: act,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        act();
        return;
      }
      const i = stops.findIndex((s) => s.id === id);
      const to =
        e.key === "ArrowRight" || e.key === "ArrowDown" ? Math.min(i + 1, stops.length - 1)
        : e.key === "ArrowLeft" || e.key === "ArrowUp" ? Math.max(i - 1, 0)
        : e.key === "Home" ? 0
        : e.key === "End" ? stops.length - 1
        : null;
      if (to == null) return;
      e.preventDefault();
      const next = stops[to].id;
      setActive(next);
      ref.current?.querySelector<SVGElement>(`[data-la-stop="${CSS.escape(next)}"]`)?.focus();
    },
  });
  return (
    <figure ref={ref} role="group" aria-label={title} className="m-0 mb-1" data-la-width={g.width} data-la-labels={g.labels ? "on" : "off"}>
      <svg viewBox={`0 0 ${LA.width} ${LA.height}`} className="block h-auto w-full" aria-describedby="line-ahead-summary">
        {lanes.map((l, i) => (
          <g key={l} aria-hidden>
            <text x={0} y={laneY(i) + 4} fill={LINE_TOKEN[l]} className="text-map-label">
              {BOOK[l]}
            </text>
            <line x1={LA.nameCol + 4} x2={LA.todayX} y1={laneY(i)} y2={laneY(i)} stroke={LINE_TOKEN[l]} style={{ strokeWidth: "var(--map-line-stroke)" }} strokeLinecap="round" />
            <line x1={LA.todayX} x2={LA.horizonX} y1={laneY(i)} y2={laneY(i)} stroke={LINE_TOKEN[l]} style={{ strokeWidth: "var(--map-line-stroke)" }} strokeLinecap="round" strokeDasharray="0.1 11" />
          </g>
        ))}
        {marker && (
          <rect aria-hidden x={LA.todayX} y={top} width={Math.max(0, x(marker.date) - LA.todayX)} height={LA.tickY - 12 - top} fill="var(--board-ink)" fillOpacity={0.12} />
        )}
        <line aria-hidden x1={LA.todayX} x2={LA.todayX} y1={top} y2={bottom} stroke="var(--color-ink)" strokeWidth="1.5" />
        {ticks.map((t) => (
          <text key={`${t.x}-${t.label}`} aria-hidden x={t.x} y={LA.tickY} textAnchor={t.anchor} fill="var(--color-ink-3)" className="text-map-tick">
            {t.label}
          </text>
        ))}
        {caps.map((c) => {
          const ys = c.lines.filter((l) => lanes.includes(l)).map((l) => laneY(lanes.indexOf(l)));
          if (!ys.length) return null;
          const cx = x(c.date);
          const y1 = Math.min(...ys) - 10;
          const y2 = Math.max(...ys) + 10;
          const isSel = selectedCap === c.key;
          const act = () => onSelectCap?.(c.key);
          return (
            <g
              key={c.key}
              role="button"
              aria-label={c.name}
              aria-pressed={isSel}
              className="cursor-pointer outline-none [&:focus-visible>.focus]:visible"
              {...stopProps(`cap:${c.key}`, act)}
            >
              <rect data-hit x={cx - 12} y={y1 - 2} width={24} height={Math.max(24, y2 - y1 + 4)} fill="transparent" />
              <rect className="focus invisible" x={cx - 13} y={y1 - 3} width={26} height={y2 - y1 + 6} rx={13} fill="none" stroke="var(--color-focus)" strokeWidth="2" />
              <rect
                x={cx - 10}
                y={y1}
                width={20}
                height={y2 - y1}
                rx={10}
                fill={c.kind === "suggested" || c.kind === "planned" || c.kind === "in_shop" ? "var(--color-leaf-2)" : "var(--color-leaf)"}
                stroke={c.kind === "in_shop" ? "var(--board-ink)" : "var(--color-ink)"}
                strokeDasharray={c.kind === "suggested" ? "4 4" : undefined}
                style={{ strokeWidth: isSel ? "var(--map-cap-sel-stroke)" : "var(--map-cap-stroke)" }}
              />
              {g.labels && (
                <text x={cx} y={y1 - 6} textAnchor="middle" fill="var(--color-ink)" className="text-map-label font-semibold" aria-hidden>
                  {c.label}
                </text>
              )}
            </g>
          );
        })}
        {placed.map((r) => {
          const style = RING[r.status] ?? RING.current;
          const isSel = selected === r.key;
          return (
            <g
              key={r.key}
              role="button"
              aria-label={names.get(r.key)}
              aria-pressed={isSel}
              opacity={dim?.(r.key) ? 0.3 : 1}
              className="cursor-pointer outline-none [&:focus-visible>.focus]:visible"
              {...stopProps(`ring:${r.key}`, () => onSelect?.(r.key))}
            >
              <circle data-hit cx={r.x} cy={r.y} r={12} fill="transparent" />
              <circle className="focus invisible" cx={r.x} cy={r.y} r={13} fill="none" stroke="var(--color-focus)" strokeWidth="2" />
              <circle
                cx={r.x}
                cy={r.y}
                r={7}
                fill={style.fill}
                stroke={style.stroke}
                style={{ r: "var(--map-ring-radius)", strokeWidth: isSel ? "var(--map-cap-sel-stroke)" : "var(--map-ring-stroke)" } as React.CSSProperties}
              />
              {r.labelX != null && r.labelY != null && (
                <text
                  data-la-ring-label
                  x={r.labelX}
                  y={r.labelY}
                  textAnchor={r.anchor}
                  fill={r.status === "overdue" || r.status === "due_soon" ? "var(--color-alarm-text)" : "var(--color-ink-2)"}
                  className={`text-map-label ${isSel ? "font-bold" : ""}`}
                  aria-hidden
                >
                  {r.label}
                </text>
              )}
            </g>
          );
        })}
        {marker && <Marker x={x(marker.date)} top={top} m={marker} g={g} />}
      </svg>
      <figcaption id="line-ahead-summary" className="sr-only">
        {summary}
      </figcaption>
      {!g.labels && placed.length > 0 && <p className="text-caption text-ink-3">Names and dates are in the list below.</p>}
      {more > 0 && (
        <p className="text-caption text-ink-3">
          {more} more {more === 1 ? "item" : "items"}: see the list.
        </p>
      )}
    </figure>
  );
}

export type MarkerInput = {
  date: string;
  label: string;
  /** The slider's spoken value, e.g. "March 1, 2027, 5 items lapse". */
  valueText: string;
  /** Days from today: now, and the window's end. */
  value: number;
  max: number;
  onKeyDown: (e: React.KeyboardEvent) => void;
};

/** The DateScrubber's line and pill (10 §8.3), the slider's handle; the pill stays inside the drawing at either end. */
function Marker({ x, top, m, g: LA }: { x: number; top: number; m: MarkerInput; g: LaGeo }) {
  const w = m.label.length * 6.6 + 14;
  const px = Math.min(Math.max(x - w / 2, LA.nameCol), LA.width - w);
  return (
    <g
      role="slider"
      tabIndex={0}
      aria-label="Date to plan for"
      aria-valuemin={0}
      aria-valuemax={m.max}
      aria-valuenow={m.value}
      aria-valuetext={m.valueText}
      data-scrubber
      style={{ outline: "none" }}
      onKeyDown={m.onKeyDown}
      className="cursor-ew-resize outline-none [&:focus-visible>.focus]:visible"
    >
      <line x1={x} x2={x} y1={top} y2={LA.tickY - 17} stroke="var(--color-ink)" strokeWidth="2" />
      <rect x={x - 8} y={top} width={16} height={LA.tickY - 17 - top} fill="transparent" />
      <rect className="focus invisible" x={px - 3} y={LA.tickY - 20} width={w + 6} height={26} rx={6} fill="none" stroke="var(--color-focus)" strokeWidth="2" />
      <rect x={px} y={LA.tickY - 17} width={w} height={20} rx={4} fill="var(--color-ink)" />
      <text x={px + w / 2} y={LA.tickY - 3} textAnchor="middle" fill="var(--color-leaf)" className="text-caption font-semibold" aria-hidden>
        {m.label}
      </text>
    </g>
  );
}
