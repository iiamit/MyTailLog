"use client";

/**
 * Shared rules for the binder's single-key shortcuts (03 §8, 11 §4). A board's own keys (the review desk, j/k row
 * navigation, `m`) only act when nothing else owns the keyboard: no dialog or menu is open, the key was not already
 * taken (Shortcuts takes the key after a `g` prefix in the capture phase), and the owner is not typing.
 */

let gPendingUntil = 0;

/** Shortcuts marks the 1.5 s window after `g`; the next key belongs to the go-to prefix. */
export function setGPrefix(pending: boolean, now = Date.now()) {
  gPendingUntil = pending ? now + 1500 : 0;
}

export function gPrefixPending(now = Date.now()): boolean {
  return now < gPendingUntil;
}

/** A modal dialog or an open menu (the Add menu, the switcher, the account menu) owns the keyboard. */
export function overlayOpen(doc: Pick<Document, "querySelectorAll"> | null = typeof document === "undefined" ? null : document): boolean {
  if (!doc) return false;
  if (doc.querySelectorAll("dialog[open]").length > 0) return true;
  for (const el of doc.querySelectorAll<HTMLElement>('[role="menu"], [role="dialog"][aria-modal="true"]')) {
    if (typeof el.getClientRects !== "function" || el.getClientRects().length > 0) return true;
  }
  return false;
}

/** True when a board's own key handler must ignore this event. Modifier keys are left to the caller. */
export function boardKeysBlocked(e: Pick<KeyboardEvent, "defaultPrevented" | "isComposing">): boolean {
  return e.defaultPrevented || e.isComposing || gPrefixPending() || overlayOpen();
}
