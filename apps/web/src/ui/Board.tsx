import Link from "next/link";
import { Route } from "lucide-react";
import type { Section } from "@/lib/uiV2";
import type { MapModel } from "@/lib/mapModel";
import { SpineStrip } from "@/ui/SpineStrip";
import { OfflineStrip } from "@/ui/OfflineStrip";
import { ShowPageButton } from "@/ui/SourceView";
import { DesignWelcome } from "@/ui/DesignWelcome";
import { BoardTail } from "@/ui/AircraftShell";

export { SourceMat } from "@/ui/SourceView";

/**
 * The open section's coloured field (02 §3.8). Sets the section for every child through data-section. It fills its
 * shell (h-full, flex-1) rather than the viewport, so on a phone, under the header and above the tab bar, nothing is
 * cut off. The OfflineStrip comes first in the source and is drawn under the board head (v2.css orders the head first).
 */
export function Board({ section, children }: { section: Section; children: React.ReactNode }) {
  return (
    <main
      data-section={section}
      className="board flex h-full min-h-0 min-w-0 flex-1 flex-col bg-board px-[22px] pb-[22px] text-on-board max-lg:px-3 max-lg:pb-3"
    >
      <DesignWelcome />
      <OfflineStrip />
      {children}
    </main>
  );
}

/** `phoneOnly`: shown below 768 only (Documents at the end of the Aircraft strip, 03 §15). */
export type SubTab = { label: string; href: string; current?: boolean; count?: number; countLabel?: string; phoneOnly?: boolean };

/**
 * Title, sub-tabs and board actions (02 §3.9–3.10). `spine` lowers the head to 70px when a Spine follows. Below 768
 * the sub-tabs become a strip that scrolls sideways (03 §15); "Show page" appears below 1280 when the board has a mat.
 */
export function BoardHead({
  title,
  subTabs,
  subTabsLabel,
  actions,
  spine = true,
}: {
  title: string;
  subTabs?: SubTab[];
  subTabsLabel?: string;
  actions?: React.ReactNode;
  spine?: boolean;
}) {
  return (
    <header className={`board-head flex shrink-0 flex-wrap items-end gap-x-7 px-1 pt-4 ${spine ? "min-h-[70px]" : "min-h-[78px]"}`}>
      <BoardTail />
      <h1 id="board-title" tabIndex={-1} className="mb-3.5 text-board-title max-lg:text-[24px]">
        {title}
      </h1>
      {subTabs && subTabs.length > 0 && (
        <nav
          aria-label={subTabsLabel ?? `${title} pages`}
          className="sub-tabs flex gap-0.5 self-end max-md:-mx-3 max-md:w-[calc(100%+24px)] max-md:overflow-x-auto max-md:px-3 max-md:[scrollbar-width:none]"
        >
          {subTabs.map((t) => (
            <Link
              key={t.href}
              href={t.href}
              aria-current={t.current ? "page" : undefined}
              aria-label={t.count ? `${t.label}, ${t.countLabel ?? t.count}` : undefined}
              className={`state-layer shrink-0 rounded-t-tab px-3.5 pt-[9px] pb-[11px] text-[15px] font-semibold whitespace-nowrap max-md:min-h-11 ${
                t.current ? "bg-leaf text-ink" : "text-on-board-2 hover:text-on-board"
              } ${t.phoneOnly ? "md:hidden" : ""}`}
            >
              {t.label}
              {t.count ? ` ${t.count}` : ""}
            </Link>
          ))}
        </nav>
      )}
      <div className="board-actions mb-3 ml-auto flex flex-wrap items-center gap-2 text-[14px] text-on-board-2">
        {actions}
        <ShowPageButton />
      </div>
    </header>
  );
}

/**
 * Two or three views of one sub-tab as links (14 D21: Hours and engine › Meters, Engine history). Each is a page of
 * its own, so the current one carries aria-current rather than tab semantics. Targets are 44px tall.
 */
export function ViewSwitch({ label, views }: { label: string; views: SubTab[] }) {
  return (
    <nav aria-label={label} className="inline-flex rounded-control border border-on-board-2 p-0.5">
      {views.map((v) => (
        <Link
          key={v.href}
          href={v.href}
          aria-current={v.current ? "page" : undefined}
          className={`state-layer inline-flex min-h-11 items-center rounded-[calc(var(--radius-control)-2px)] px-3 text-[14px] font-semibold ${
            v.current ? "bg-leaf text-ink" : "text-on-board"
          }`}
        >
          {v.label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The spine (02 §4.2, 10 §8.1): the whole life under the board head with the window this screen covers. The strip is
 * one keyboard group (03 §7.2) named after the life and the window. `loading` draws its loading form (four lines, no
 * marks) and is for loading.tsx only: a loaded screen without a model says so in words instead of a permanent
 * placeholder (WEB-10).
 */
export function Spine({
  tail,
  context,
  href,
  model,
  window,
  linkLabel = "Open the map",
  windowDescription,
  squawks = false,
  loading = false,
}: {
  tail: string;
  context: string;
  href: string;
  model?: MapModel | null;
  window?: { from: string; to: string } | null;
  linkLabel?: string;
  windowDescription?: string;
  /** Draw open and resolved squawks (Maintenance › Squawks only, 03 §7.1). */
  squawks?: boolean;
  loading?: boolean;
}) {
  const lines = [8, 16, 24, 32];
  const life = model ? `${model.range.from.slice(0, 4)} to ${model.range.to.slice(0, 4)}` : null;
  const name = life ? `Life of ${tail}, ${life}.${windowDescription ? ` This screen shows ${windowDescription}.` : ""}` : "";
  return (
    <div className="spine mb-2.5 grid grid-cols-[auto_1fr_auto] items-center gap-3.5 rounded-leaf bg-leaf px-3.5 pt-1.5 pb-1 text-ink shadow-leaf md:max-lg:grid-cols-[1fr_auto]">
      {/* 768 to 1023: the label column hides and the tail moves into the board head (BoardTail, 03 §15). */}
      <div className="spine-label text-[13px] leading-[1.2] md:max-lg:hidden">
        <div className="font-bold text-ink-2">{tail}</div>
        <div className="font-medium text-ink-3">{context}</div>
      </div>
      {model ? (
        <SpineStrip model={model} window={window} href={href} name={name} squawks={squawks} />
      ) : loading ? (
        <svg aria-hidden data-spine-loading viewBox="0 0 100 40" preserveAspectRatio="none" className="h-10 w-full">
          {lines.map((y) => (
            <line key={y} x1="0" x2="100" y1={y} y2={y} stroke="var(--color-rule)" strokeWidth="3" vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
      ) : (
        <p data-spine-missing className="text-[13px] leading-[1.2] text-ink-3">The line could not be drawn just now.</p>
      )}
      <Link
        href={href}
        aria-label={life ? `${linkLabel}. The whole life of ${tail}, ${life}${windowDescription ? `, with ${windowDescription}` : ""}.` : undefined}
        className="flex min-h-11 items-center gap-1.5 text-[13px] leading-[1.2] font-semibold text-board-ink"
      >
        <Route aria-hidden size={16} /> {linkLabel}
      </Link>
    </div>
  );
}

/** The two-sheet spread (02 §3.11). Below 900px it collapses to one column; the source moves to a drawer. */
export function Leaves({ split = "1.62fr 1fr", mapFirst, children }: { split?: string; mapFirst?: boolean; children: React.ReactNode }) {
  // mapFirst: below 1180px a RouteMap leaf takes the whole width and the mat steps aside, as it does below 900px.
  // One column (below 900px): the leaves stack at full height and the spread scrolls, so no leaf is clipped.
  // The map's 13px labels need about 600px of drawing to place without overlap (10 §7, §14 checks 1024).
  return (
    <div
      style={{ "--split": split } as React.CSSProperties}
      className={`leaves grid min-h-0 flex-1 gap-2.5 [grid-template-columns:var(--split)] ${mapFirst ? "max-[1179px]:[grid-template-columns:1fr] max-[1179px]:[&>*:nth-child(2):not(.source-mat)]:hidden" : "max-[1179px]:[grid-template-columns:1fr_1fr] max-[899px]:auto-rows-max max-[899px]:overflow-auto"} max-[899px]:[grid-template-columns:1fr]`}
    >
      {children}
    </div>
  );
}

export function Leaf({
  label,
  flush,
  focusable,
  className = "",
  children,
}: {
  label?: string;
  flush?: boolean;
  /** A leaf that scrolls with nothing focusable inside takes keyboard focus itself, so it can be scrolled (WCAG 2.1.1). */
  focusable?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-label={label}
      tabIndex={focusable ? 0 : undefined}
      className={`relative min-w-0 overflow-auto rounded-leaf bg-leaf text-ink shadow-leaf ${flush ? "" : "px-7 pt-[22px] pb-5"} ${className}`}
    >
      {children}
    </section>
  );
}

/** A heading hung in the leaf's margin column (02 §3.14). */
export function HungSection({
  title,
  count,
  first,
  children,
}: {
  title: string;
  count?: string;
  first?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section
      className={`grid grid-cols-[var(--hung,118px)_1fr] gap-x-[22px] py-[18px] max-[560px]:block ${
        first ? "border-t-2 border-ink" : "border-t border-rule"
      }`}
    >
      <div>
        <h3 className="text-section">{title}</h3>
        {count && <p className="text-small text-ink-3">{count}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
