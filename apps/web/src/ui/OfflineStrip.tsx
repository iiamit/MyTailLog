"use client";

import { useEffect, useSyncExternalStore } from "react";
import { WifiOff } from "lucide-react";
import { HELD, OFFLINE_REASON, WRITE_CONTROLS, holdForOffline, releaseFromOffline, stoppedWhileOffline } from "@/lib/v2/offline";

export { OFFLINE_REASON };

function subscribe(fn: () => void) {
  window.addEventListener("online", fn);
  window.addEventListener("offline", fn);
  return () => {
    window.removeEventListener("online", fn);
    window.removeEventListener("offline", fn);
  };
}

/** The browser's connection state; the server render (and a browser that can't tell) counts as online. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
}

/**
 * Mounted once in the v2 root layout (03 §16 Offline): while offline, every write control is held (aria-disabled, the
 * reason as its tooltip; lib/v2/offline.ts) and its clicks and submits are stopped in the capture phase, before React
 * or the server sees them. React keeps sole charge of each control's `disabled` property.
 */
export function OfflineWatch() {
  const online = useOnline();
  useEffect(() => {
    const root = document.documentElement;
    if (online) {
      delete root.dataset.offline;
      return;
    }
    root.dataset.offline = "true";
    const hold = () => document.querySelectorAll<HTMLElement>(WRITE_CONTROLS).forEach((el) => holdForOffline(el));
    hold();
    const observer = new MutationObserver(hold);
    observer.observe(document.body, { childList: true, subtree: true });
    const stop = (kind: "click" | "submit") => (e: Event) => {
      if (!stoppedWhileOffline(e.target instanceof Element ? e.target : null, kind)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onClick = stop("click");
    const onSubmit = stop("submit");
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit, true);
      document.querySelectorAll<HTMLElement>(`[${HELD}]`).forEach(releaseFromOffline);
    };
  }, [online]);
  return null;
}

/**
 * OfflineStrip (03 §16, §18): a quiet notice under the board head while the browser is offline. The container is a
 * polite live region that is always mounted (so going offline is announced) but has no status role: the board's own
 * status messages stay the only role="status" on screen.
 */
export function OfflineStrip() {
  const online = useOnline();
  return (
    <div aria-live="polite" className="offline-strip">
      {online ? null : (
        <p className="mb-2.5 flex items-center gap-2 rounded-leaf bg-cover px-3.5 py-2 text-[14px] font-semibold text-on-cover">
          <WifiOff aria-hidden size={16} className="shrink-0" />
          {OFFLINE_REASON}
        </p>
      )}
    </div>
  );
}
