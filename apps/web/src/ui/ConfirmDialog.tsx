"use client";

import { useEffect, useRef } from "react";
import { buttonClass } from "@/ui/Button";

/**
 * A confirmation on the native <dialog> (02 A3): modal, Esc and Cancel close it, and focus starts on Cancel, the safe
 * action, so an Enter pressed out of habit never confirms a destructive step. Render it to open it.
 */
export function ConfirmDialog({
  title,
  text,
  action,
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  text: string;
  action: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    cancel.current?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-text"
      className="m-auto w-[min(440px,calc(100vw-32px))] rounded-leaf bg-leaf p-6 text-ink shadow-leaf backdrop:bg-cover/60"
    >
      <h2 id="confirm-dialog-title" className="text-heading">{title}</h2>
      <p id="confirm-dialog-text" className="mt-2 text-body text-ink-2">{text}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button ref={cancel} type="button" className={buttonClass("secondary")} onClick={() => ref.current?.close()}>
          Cancel
        </button>
        <button
          type="button"
          className={buttonClass(danger ? "alarm" : "primary")}
          onClick={() => {
            onConfirm();
            ref.current?.close();
          }}
        >
          {action}
        </button>
      </div>
    </dialog>
  );
}
