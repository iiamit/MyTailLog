"use client";

import { createContext, useContext } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { classicDesignAvailable } from "@/lib/uiV2";

const DesignWelcomeContext = createContext(false);
export function DesignWelcomeProvider({ visible, children }: { visible: boolean; children: React.ReactNode }) {
  return <DesignWelcomeContext value={visible}>{children}</DesignWelcomeContext>;
}

/** Inline and expandable: guidance never blocks a record or steals focus. */
export function DesignWelcome() {
  const visible = useContext(DesignWelcomeContext);
  const pathname = usePathname();
  const search = useSearchParams();
  if (!visible) return null;
  return (
    <aside aria-label="Welcome to the new design" className="order-[-2] my-2 flex shrink-0 items-start gap-3 rounded-control border border-rule bg-leaf px-3 py-2 text-small text-ink">
      <details className="min-w-0 flex-1">
        <summary className="cursor-pointer font-semibold">Welcome to your new MyTailLog — getting started</summary>
        <p className="mt-2">Your records and permissions are unchanged. Status shows what is due; Logbooks holds Map, Pages and Review. Maintenance holds tracked items, ADs and squawks. Use Add for a flight, oil, scan or entry, and Search or ask to find a record.</p>
        <p className="mt-2"><a href="/help#designs" className="font-semibold underline">See where everything moved</a>. {classicDesignAvailable() ? "Prefer the earlier layout? Open your account menu or Settings → Accessibility → Design to switch back until January 9, 2027, at 10 a.m. Eastern. After that, everyone uses the new design." : "Everyone now uses the new design."}</p>
      </details>
      <form method="post" action="/api/ui">
        <input type="hidden" name="dismiss_welcome" value="1" />
        <input type="hidden" name="next" value={`${pathname}${search.size ? `?${search}` : ""}`} />
        <button type="submit" className="state-layer min-h-11 px-2 font-semibold underline" aria-label="Dismiss new design guidance">Got it</button>
      </form>
    </aside>
  );
}
