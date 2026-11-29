"use client";

import { useActionState } from "react";
import { buttonClass } from "@/ui/Button";
import type { ClaimState } from "./actions";

export function AcceptForm({ action, tail }: { action: (prev: ClaimState, form: FormData) => Promise<ClaimState>; tail: string }) {
  const [state, run, pending] = useActionState(action, null);
  return (
    <form action={run} className="flex flex-col items-center gap-3">
      {state?.error && <p role="alert" className="text-small font-semibold text-alarm-text">{state.error}</p>}
      <button type="submit" disabled={pending} className={buttonClass("primary", "m")}>
        {pending ? "Accepting…" : `Accept ${tail}`}
      </button>
    </form>
  );
}
