/**
 * Offline write guard (03 §16 Offline). While the browser is offline every write control is held: marked
 * aria-disabled with the reason as its tooltip, and its clicks and form submits are stopped before they reach React or
 * the server. The guard never writes the `disabled` property, which belongs to React: a control React disabled while
 * offline (a pending action, an invalid form) stays disabled after reconnecting.
 */
export const OFFLINE_REASON = "You're offline. What is loaded stays readable; changes can't be saved until you reconnect.";

/** Form submit controls, plus any other control that saves something and says so with data-offline-write. */
export const WRITE_CONTROLS = 'form button[type="submit"], form button:not([type]), form input[type="submit"], [data-offline-write]';

/** Set on a held control; its value keeps the title and aria-disabled it had, to put back on reconnect. */
export const HELD = "data-offline-held";

/** Areas that queue on the device (Add pages, D10) opt out with data-offline-ok. */
const OPT_OUT = "[data-offline-ok]";

export type GuardedElement = {
  disabled?: boolean;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  closest(selector: string): unknown;
};

/** Hold one control for the offline spell. Returns false when it is opted out, already disabled by React, or held. */
export function holdForOffline(el: GuardedElement): boolean {
  if (el.closest(OPT_OUT) || el.disabled || el.getAttribute(HELD) !== null) return false;
  el.setAttribute(HELD, JSON.stringify({ title: el.getAttribute("title"), aria: el.getAttribute("aria-disabled") }));
  el.setAttribute("aria-disabled", "true");
  el.setAttribute("title", OFFLINE_REASON);
  return true;
}

/** Put a held control back as it was; `disabled` is never touched. */
export function releaseFromOffline(el: GuardedElement): void {
  const raw = el.getAttribute(HELD);
  if (raw === null) return;
  let prev: { title?: string | null; aria?: string | null } = {};
  try {
    prev = JSON.parse(raw) ?? {};
  } catch {
    prev = {};
  }
  if (prev.title == null) el.removeAttribute("title");
  else el.setAttribute("title", prev.title);
  if (prev.aria == null) el.removeAttribute("aria-disabled");
  else el.setAttribute("aria-disabled", prev.aria);
  el.removeAttribute(HELD);
}

/** Whether a click or submit from this element must be stopped while offline. */
export function stoppedWhileOffline(target: Pick<GuardedElement, "closest"> | null, kind: "click" | "submit"): boolean {
  if (!target) return false;
  if (kind === "click") return Boolean(target.closest(`[${HELD}]`));
  return !target.closest(OPT_OUT);
}
