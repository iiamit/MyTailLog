"use client";

import { useEffect, useRef } from "react";

type Props = Omit<React.ComponentPropsWithoutRef<"details">, "onKeyDown" | "onBlur" | "children"> & { summary: React.ReactNode; children: React.ReactNode };

/**
 * A <details> menu that behaves like one: Escape closes it and puts focus back on its summary, and a click or focus
 * outside it closes it. Without script it is still a working disclosure. The summary and items come from the caller,
 * so server-rendered forms (server actions) stay inside.
 */
export function MenuDisclosure({ summary, children, ...rest }: Props) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function onPointer(e: PointerEvent) {
      const d = ref.current;
      if (d?.open && !d.contains(e.target as Node)) d.open = false;
    }
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, []);
  return (
    <details
      ref={ref}
      {...rest}
      onKeyDown={(e) => {
        const d = ref.current;
        if (e.key !== "Escape" || !d?.open) return;
        e.preventDefault();
        e.stopPropagation();
        d.open = false;
        d.querySelector("summary")?.focus();
      }}
      onBlur={(e) => {
        const d = ref.current;
        if (d?.open && !d.contains(e.relatedTarget as Node | null) && e.relatedTarget) d.open = false;
      }}
    >
      {summary}
      {children}
    </details>
  );
}
