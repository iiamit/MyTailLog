"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { inField, singleKeysOn } from "@/ui/Shortcuts";
import { boardKeysBlocked } from "@/ui/keys";

/**
 * A single-key shortcut for a board's primary action (03 §8), e.g. `m` for Mark done on W-STATUS-04. Follows `href`
 * like the button beside it (push, or replace when `replace`). Ignored while typing, with a dialog or menu open,
 * after a `g` prefix, or when single keys are off. Renders nothing.
 */
export function KeyAction({ keyName, href, replace = false }: { keyName: string; href: string; replace?: boolean }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== keyName || e.metaKey || e.ctrlKey || e.altKey || inField(e.target) || !singleKeysOn() || boardKeysBlocked(e)) return;
      e.preventDefault();
      if (replace) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyName, href, replace, router]);
  return null;
}
