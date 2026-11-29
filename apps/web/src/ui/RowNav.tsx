"use client";

import { useEffect } from "react";
import { nextRowIndex } from "@/lib/v2/rowNav";
import { inField, singleKeysOn } from "@/ui/Shortcuts";
import { boardKeysBlocked } from "@/ui/keys";

/**
 * Shared j/k row navigation (03 §8, W-MAINT-01, W-BOOKS-12). Rows are the links marked `data-row-nav` on the page, in
 * document order; the current row is the focused one, else the one marked `aria-current`. j and k move to the next or
 * previous row, focus it and select it (a row link replaces the selection in the URL, 03 §11.1). Enter then follows
 * the focused link as usual. Renders nothing.
 */
export function RowNav() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "j" && e.key !== "k") return;
      if (e.metaKey || e.ctrlKey || e.altKey || inField(e.target) || !singleKeysOn() || boardKeysBlocked(e)) return;
      const rows = [...document.querySelectorAll<HTMLElement>("[data-row-nav]")].filter((r) => r.getClientRects().length > 0);
      if (!rows.length) return;
      const active = document.activeElement;
      let at = rows.findIndex((r) => r === active || r.contains(active));
      if (at < 0) at = rows.findIndex((r) => r.getAttribute("aria-current") === "true");
      const next = rows[nextRowIndex(at, rows.length, e.key)];
      if (!next || next === rows[at]) return;
      e.preventDefault();
      next.focus();
      next.scrollIntoView({ block: "nearest" });
      next.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return null;
}
