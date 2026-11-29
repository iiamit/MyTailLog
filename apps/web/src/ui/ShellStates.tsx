"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import type { Section } from "@/lib/uiV2";
import { sectionOfPath } from "@/lib/v2/shell";
import { Board, BoardHead } from "@/ui/Board";
import { Button } from "@/ui/Button";
import { useAircraftShell } from "@/ui/AircraftShell";

/**
 * The shell states of 03 §16: not found, a section that failed to load, and loading. Each keeps the binder around it
 * (the rail, or the phone header and tab bar) so the owner can always go somewhere else.
 */

const SECTION_TITLE: Record<Section, string> = {
  status: "Status",
  books: "Logbooks",
  maint: "Maintenance",
  aircraft: "Aircraft",
  docs: "Documents",
  share: "Share",
  setup: "Set up",
};

/** "Not found" (03 §16): the setup board, the reason, and the ways out. Inside an aircraft the owner can open, "Go to {tail}". */
export function NotFoundBoard() {
  const shell = useAircraftShell();
  return (
    <Board section="setup">
      <BoardHead title="Not found" spine={false} />
      <div className="min-h-0 flex-1 overflow-auto rounded-leaf bg-leaf px-7 pt-[22px] pb-5 text-ink shadow-leaf max-md:px-5">
        <p className="max-w-[54ch] text-lede text-ink-2">There is nothing at this address, or you don&apos;t have access to it.</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button variant="primary" href="/hangar">
            Go to the hangar
          </Button>
          {shell && <Button href={`/aircraft/${shell.id}/status`}>Go to {shell.tail}</Button>}
        </div>
      </div>
    </Board>
  );
}

/** A section's error boundary (03 §16): "This part of {tail} could not be loaded." with "Try again"; the rail stays. */
export function SectionError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const shell = useAircraftShell();
  const section = sectionOfPath(usePathname()) ?? (shell ? "status" : "setup");
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <Board section={section}>
      <BoardHead title={shell ? SECTION_TITLE[section] : "Something went wrong"} spine={false} />
      <div role="alert" className="min-h-0 flex-1 overflow-auto rounded-leaf bg-leaf px-7 pt-[22px] pb-5 text-ink shadow-leaf max-md:px-5">
        <p className="max-w-[54ch] text-lede text-ink-2">
          {shell ? `This part of ${shell.tail} could not be loaded.` : "This page could not be loaded."} Nothing you saved has changed.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button variant="primary" onClick={reset}>
            Try again
          </Button>
          {!shell && <Button href="/hangar">Go to the hangar</Button>}
        </div>
      </div>
    </Board>
  );
}

function Bar({ w, h = 16, tone = "leaf" }: { w: string; h?: number; tone?: "leaf" | "board" | "cover" }) {
  const fill = tone === "leaf" ? "bg-leaf-2" : tone === "cover" ? "bg-cover-2" : "bg-on-board/30";
  return <span aria-hidden className={`block rounded-[2px] ${fill}`} style={{ width: w, height: h }} />;
}

/** A Skeleton leaf (02 §8.3): bars at the heights of the text they stand for, no shimmer. */
function SkeletonLeaf({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-hidden className="flex min-w-0 flex-col gap-4 rounded-leaf bg-leaf px-7 pt-[22px] pb-5 shadow-leaf max-md:px-5">
      <Bar w="60%" h={22} />
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-start justify-between gap-4 border-b border-rule pb-3">
          <div className="flex flex-1 flex-col gap-1.5">
            <Bar w={`${50 - (i % 3) * 8}%`} />
            <Bar w="30%" h={13} />
          </div>
          <Bar w="64px" />
        </div>
      ))}
    </div>
  );
}

/**
 * Loading (03 §16, 02 §8.3). Not a <main> or <aside>: React can keep the fallback on screen a moment after the page
 * has streamed in, and the page must stay the only main landmark and the only rail. It draws the board head with its
 * title, sub-tab and spine placeholders, and Skeleton leaves. It appears after 300 ms (no flash on fast loads) and, after 3 s, says "Still loading {thing}." politely.
 */
export function LoadingBoard({ section: given, title: givenTitle, withRail }: { section?: Section; title?: string; withRail?: boolean }) {
  const pathname = usePathname();
  const section = given ?? sectionOfPath(pathname) ?? "setup";
  const title = givenTitle ?? SECTION_TITLE[section];
  const [stage, setStage] = useState<0 | 1 | 2>(0);
  useEffect(() => {
    const show = setTimeout(() => setStage(1), 300);
    const slow = setTimeout(() => setStage(2), 3000);
    return () => {
      clearTimeout(show);
      clearTimeout(slow);
    };
  }, []);
  const board = (
    <div data-section={section} aria-busy="true" data-loading="" className="board flex h-full min-h-0 min-w-0 flex-1 flex-col bg-board px-[22px] pb-[22px] text-on-board max-lg:px-3 max-lg:pb-3">
      <div className={stage ? "contents" : "invisible contents"}>
        <header className="board-head flex min-h-[70px] flex-wrap items-end gap-x-7 px-1 pt-4">
          <h1 className="mb-3.5 text-board-title max-lg:text-[24px]">{title}</h1>
          <div aria-hidden className="mb-4 flex gap-3 self-end">
            <Bar w="84px" tone="board" />
            <Bar w="96px" tone="board" />
          </div>
        </header>
        <div aria-hidden className="spine mb-2.5 rounded-leaf bg-leaf px-3.5 py-2 shadow-leaf">
          <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-10 w-full">
            {[8, 16, 24, 32].map((y) => (
              <line key={y} x1="0" x2="100" y1={y} y2={y} stroke="var(--color-rule)" strokeWidth="3" vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-[1.62fr_1fr] gap-2.5 overflow-hidden max-[1279px]:grid-cols-1">
          <SkeletonLeaf />
          <div aria-hidden className="rounded-leaf bg-mat shadow-leaf max-[1279px]:hidden" />
        </div>
      </div>
      <p role="status" className="sr-only">
        {stage === 2 ? `Still loading ${title}.` : ""}
      </p>
      {stage === 2 && (
        <p aria-hidden className="mt-2 text-[14px] font-semibold text-on-board-2">
          Still loading {title}.
        </p>
      )}
    </div>
  );
  if (!withRail) return board;
  return (
    <div className="flex h-dvh max-md:flex-col">
      <div aria-hidden className="flex h-dvh shrink-0 flex-col gap-3 bg-cover pt-[18px] pr-[14px] pb-4 pl-[14px] max-md:hidden md:max-lg:w-[72px] md:max-lg:px-3 lg:max-xl:w-[184px] xl:w-[216px]">
        <Bar w="70%" h={26} tone="cover" />
        <Bar w="50%" h={13} tone="cover" />
      </div>
      <div aria-hidden className="h-[60px] bg-cover md:hidden" />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{board}</div>
    </div>
  );
}
