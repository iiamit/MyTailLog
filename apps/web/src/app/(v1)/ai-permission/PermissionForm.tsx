"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AiDisclosure } from "@/components/AiDisclosure";
import { AI_CONSENT_VERSION, AI_PROVIDERS } from "@/lib/aiDisclosure";
import { createClient } from "@/lib/supabase/client";
import { buttonClass } from "@/ui/Button";

export function PermissionForm({ next, userId }: { next: string; userId: string }) {
  const router = useRouter();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <form className="mt-5 grid gap-4" onSubmit={async (event) => {
    event.preventDefault();
    if (!agreed || busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/settings/ai-consent", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, version: AI_CONSENT_VERSION, providers: Object.keys(AI_PROVIDERS), granted: true }),
      });
      const result = await response.json();
      if (!response.ok || !result.consented) throw new Error(result.error || "Permission could not be saved. Please try again.");
      // Drop cached pre-agreement redirects when crossing the signup boundary.
      window.location.replace(next);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't connect. Please try again.");
      setBusy(false);
    }
  }}>
    <AiDisclosure />
    <label className="flex min-h-11 items-start gap-3 text-body font-semibold">
      <input className="mt-1 size-5 shrink-0" type="checkbox" required checked={agreed} disabled={busy} aria-describedby="ai-disclosure" onChange={(event) => setAgreed(event.target.checked)} />
      I agree to share this data with Anthropic and OpenAI for MyTailLog&apos;s AI features.
    </label>
    {error && <p role="alert" className="text-small font-semibold text-alarm-text">{error}</p>}
    <button type="submit" disabled={busy || !agreed} className={buttonClass("primary", "l")}>{busy ? "Saving permission…" : "Agree and continue"}</button>
    <button type="button" disabled={busy} className={buttonClass("quiet")} onClick={async () => {
      setBusy(true); setError("");
      const { error } = await createClient().auth.signOut();
      if (error) { setError("Couldn't sign out. Please try again."); setBusy(false); return; }
      router.replace("/login"); router.refresh();
    }}>Not now — sign out</button>
    <p className="text-small text-ink-3">If you do not agree, you can sign out without using the platform. You can also <a href="/account-deletion" className="font-semibold underline">request account deletion</a>.</p>
  </form>;
}
