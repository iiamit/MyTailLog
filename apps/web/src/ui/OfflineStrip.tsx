"use client";

import { useEffect, useSyncExternalStore } from "react";
import { WifiOff } from "lucide-react";

export const OFFLINE_REASON = "You're offline. What is loaded stays readable; changes can't be saved until you reconnect.";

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

/** Submit controls that save something. Areas that queue on the device (Add pages, D10) opt out with data-offline-ok. */
const WRITE_CONTROLS = 'form button[type="submit"], form button:not([type]), form input[type="submit"]';

/**
 * Mounted once in the v2 root layout (03 §16 Offline): while offline, every write control is disabled with the reason
 * as its tooltip, and a form that still gets submitted (Enter in a field) is stopped before it reaches the server.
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
    const disable = () => {
      document.querySelectorAll<HTMLButtonElement | HTMLInputElement>(WRITE_CONTROLS).forEach((el) => {
        if (el.closest("[data-offline-ok]") || el.disabled) return;
        el.disabled = true;
        el.dataset.offlineDisabled = el.title || "true";
        el.title = OFFLINE_REASON;
      });
    };
    disable();
    const observer = new MutationObserver(disable);
    observer.observe(document.body, { childList: true, subtree: true });
    const onSubmit = (e: SubmitEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("[data-offline-ok]")) return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("submit", onSubmit, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("submit", onSubmit, true);
      document.querySelectorAll<HTMLButtonElement | HTMLInputElement>("[data-offline-disabled]").forEach((el) => {
        const title = el.dataset.offlineDisabled;
        el.title = title === "true" ? "" : (title ?? "");
        delete el.dataset.offlineDisabled;
        el.disabled = false;
      });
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
