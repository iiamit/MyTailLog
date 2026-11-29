"use client";

import { useEffect, useRef, useState } from "react";
import { Contrast, ZoomIn, ZoomOut } from "lucide-react";
import { buttonClass } from "@/ui/Button";
import type { Box } from "@/lib/v2/books";

export type { Box };

/** The settled state of an image that may have finished before React hydrated (onLoad never fires then), or null. */
export function settledImage(img: { complete: boolean; naturalWidth: number } | null): "ok" | "error" | null {
  if (!img?.complete) return null;
  return img.naturalWidth > 0 ? "ok" : "error";
}

/** Zoom limits (02 §6.1, WEB-18): fit width up to 6×, in half steps from the keys and buttons. */
export const ZOOM_MAX = 6;
export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(1, Math.round(z * 100) / 100));
/** The next zoom for a key: + and − move half a step, 0 fits the width again. */
export const zoomStep = (s: number, k: "+" | "-" | "0") => (k === "0" ? 1 : clampZoom(s + (k === "+" ? 0.5 : -0.5)));
/** "Enhance faded ink" (02 §6.1): more contrast and a little less brightness, so pale pencil and old ink read. */
export const ENHANCE_FILTER = "grayscale(0.35) contrast(1.75) brightness(0.96)";
/**
 * Whether a press inside the page should start a drag. A press on a control (the error state's "Try again") must
 * not be captured, or the click lands on the capture target and never reaches the button.
 */
export const startsDrag = (target: { closest?: (sel: string) => unknown } | null) =>
  !target?.closest?.("button, a, input, select, textarea, [role='button']");

const pct = (b: Box) => ({ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });

/**
 * A scanned page with the ink lit (02 §6.1): fit width by default, Zoom toggles 2×; when focused, + / − / 0 zoom
 * and arrows pan. `lit` is the selected field or entry (highlighter fill), `quiet` the entry around it (dashed).
 * The highlight scrolls into view whenever it moves. `zoomRef` lets a host screen route its own +/−/0 keys here.
 * WEB-18: Ctrl/⌘+wheel and a trackpad or touch pinch zoom up to 6×, dragging pans a zoomed page, and "Enhance faded
 * ink" raises the contrast of pale writing. The zoom level is shown ("600%").
 */
export function ScanViewer({
  src,
  alt,
  lit,
  quiet,
  zoomRef,
}: {
  src: string;
  alt: string;
  lit?: Box | null;
  quiet?: Box | null;
  zoomRef?: React.RefObject<((k: "+" | "-" | "0") => void) | null>;
}) {
  const [scale, setScale] = useState(1);
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const hi = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);

  // A cached or server-rendered image can load before hydration; its onLoad never reaches React, so it stayed hidden.
  useEffect(() => {
    const settled = state === "loading" ? settledImage(img.current) : null;
    if (settled) setState(settled);
  }, [state, attempt]);

  const [enhance, setEnhance] = useState(false);
  // Only discrete steps (buttons and keys) are announced; wheel and pinch change the visible readout silently, so a
  // screen reader is not flooded with one announcement per wheel tick.
  const [announced, setAnnounced] = useState("");
  const zoom = (k: "+" | "-" | "0") =>
    setScale((s) => {
      const n = zoomStep(s, k);
      setAnnounced(`${Math.round(n * 100)}%`);
      return n;
    });
  useEffect(() => {
    if (zoomRef) zoomRef.current = zoom;
  });

  // Ctrl/⌘+wheel (and a trackpad pinch, which browsers send as ctrl+wheel) zooms; a plain wheel still scrolls.
  // Attached by hand: React's onWheel is passive, so it could not keep the browser from zooming the whole page.
  useEffect(() => {
    const w = wrap.current;
    if (!w) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setScale((s) => clampZoom(s * Math.exp(-e.deltaY / 300)));
    };
    w.addEventListener("wheel", onWheel, { passive: false });
    return () => w.removeEventListener("wheel", onWheel);
  }, []);

  // Drag to pan a zoomed page; two touch points pinch.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; s: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (!startsDrag(e.target as Element)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // Capture only when there is something to drag or pinch, so a plain click at fit width stays a plain click.
    if (scale > 1 || pointers.current.size === 2) (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), s: scale };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    const w = wrap.current;
    if (!prev || !w) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.current.d > 0) setScale(clampZoom(pinch.current.s * (d / pinch.current.d)));
      return;
    }
    if (scale > 1) w.scrollBy(prev.x - e.clientX, prev.y - e.clientY);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  useEffect(() => {
    const el = hi.current, w = wrap.current;
    if (!el || !w || state !== "ok") return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const top = el.offsetTop - w.clientHeight / 2 + el.offsetHeight / 2;
    const left = el.offsetLeft - w.clientWidth / 2 + el.offsetWidth / 2;
    w.scrollTo({ top, left: scale > 1 ? left : 0, behavior: reduce ? "auto" : "smooth" });
  }, [lit?.x, lit?.y, lit?.w, lit?.h, quiet?.x, quiet?.y, scale, state]);

  const onKey = (e: React.KeyboardEvent) => {
    const w = wrap.current;
    if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "−" || e.key === "0") {
      e.preventDefault();
      e.stopPropagation();
      zoom(e.key === "0" ? "0" : e.key === "-" || e.key === "−" ? "-" : "+");
      return;
    }
    const d = e.shiftKey ? 160 : 40;
    const pan: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] };
    if (pan[e.key] && w) {
      e.preventDefault();
      e.stopPropagation();
      w.scrollBy(pan[e.key][0], pan[e.key][1]);
    }
  };

  const target = lit ?? quiet;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <span data-zoom-level className="mr-auto text-caption text-on-cover-2">
          {Math.round(scale * 100)}%
        </span>
        <span data-zoom-announce aria-live="polite" className="sr-only">
          {announced}
        </span>
        <button type="button" className={buttonClass("on-mat", "s")} aria-pressed={enhance} onClick={() => setEnhance((v) => !v)}>
          <Contrast aria-hidden size={16} /> Enhance faded ink
        </button>
        <button type="button" className={buttonClass("on-mat", "s")} aria-label="Zoom out" disabled={scale <= 1} onClick={() => zoom("-")}>
          <ZoomOut aria-hidden size={16} />
        </button>
        <button type="button" className={buttonClass("on-mat", "s")} aria-label="Zoom in" disabled={scale >= ZOOM_MAX} onClick={() => zoom("+")} aria-keyshortcuts="+ - 0">
          <ZoomIn aria-hidden size={16} />
        </button>
        <button type="button" className={buttonClass("on-mat", "s")} onClick={() => setScale((s) => { const n = s > 1 ? 1 : 2; setAnnounced(`${n * 100}%`); return n; })}>
          {scale > 1 ? "Fit page" : "Zoom"}
        </button>
      </div>
      <div
        ref={wrap}
        tabIndex={0}
        role="group"
        aria-label={`${alt}. Use plus and minus to zoom, arrows to move.`}
        data-zoom={scale}
        onKeyDown={onKey}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        style={{ touchAction: scale > 1 ? "none" : "pan-y" }}
        className={`relative min-h-[320px] flex-1 overflow-auto rounded-[2px] ${scale > 1 ? "cursor-grab active:cursor-grabbing" : ""}`}
      >
        {state === "error" ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-[15px] text-on-cover-2">
            This page did not load.
            <button type="button" className={buttonClass("on-mat", "s")} onClick={() => (setState("loading"), setAttempt((n) => n + 1))}>
              Try again
            </button>
          </div>
        ) : (
          <div className="relative mx-auto" style={{ width: `${scale * 100}%` }}>
            {state === "loading" && <div aria-hidden className="aspect-[0.72] w-full rounded-[2px] bg-cover-2" />}
            {/* eslint-disable-next-line @next/next/no-img-element -- a stable authenticated route, not an optimisable asset */}
            <img
              key={attempt}
              ref={img}
              src={attempt ? `${src}${src.includes("?") ? "&" : "?"}r=${attempt}` : src}
              alt={alt}
              onLoad={() => setState("ok")}
              onError={() => setState("error")}
              draggable={false}
              style={enhance ? { filter: ENHANCE_FILTER } : undefined}
              className={`block w-full rounded-[2px] select-none ${state === "loading" ? "absolute inset-0 opacity-0" : ""}`}
            />
            {state === "ok" && quiet && lit && (
              <div aria-hidden className="pointer-events-none absolute rounded-[3px] outline-2 outline-dashed outline-highlight-edge" style={pct(quiet)} />
            )}
            {state === "ok" && target && (
              <div
                ref={hi}
                aria-hidden
                data-lit={lit ? "entry" : "quiet"}
                className={`pointer-events-none absolute rounded-[3px] ${lit ? "bg-highlight mix-blend-multiply outline-2 outline-highlight-edge" : "outline-2 outline-dashed outline-highlight-edge"}`}
                style={pct(target)}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
