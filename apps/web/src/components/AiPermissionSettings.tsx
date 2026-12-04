"use client";

import { useEffect, useState } from "react";
import { AiDisclosure } from "@/components/AiDisclosure";
import { buttonClass } from "@/ui/Button";

type Permission = { userId: string; version: string; providers: { id: string }[]; consented: boolean; exempt: boolean };

export function AiPermissionSettings() {
  const [permission, setPermission] = useState<Permission | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings/ai-consent", { cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error("Couldn't load AI permission. Reload this page to try again.");
      const data: Permission = await response.json();
      if (!cancelled) setPermission(data);
    }).catch(() => { if (!cancelled) setError("Couldn't load AI permission. Reload this page to try again."); });
    return () => { cancelled = true; };
  }, []);
  return <section aria-label="AI permission" className="space-y-2 text-body">
    <h3 className="font-semibold">AI permission</h3>
    {permission && <>
      <p className="text-small text-ink-2">{permission.exempt ? "Your existing account is exempt from the new signup agreement. No new agreement has been recorded." : permission.consented ? "You agreed to AI data sharing during signup." : "Permission is required to continue using MyTailLog."}</p>
      <details className="border-y border-rule py-2">
        <summary className="flex min-h-11 cursor-pointer items-center font-semibold">Review or withdraw AI permission</summary>
        <div className="space-y-3 py-3">
          <AiDisclosure />
          <p className="text-small text-ink-2">Withdrawing stops new AI processing. You will need to agree again before using the platform. Your original records remain stored; account deletion is separate.</p>
          <label className="flex min-h-11 items-start gap-3 text-small"><input type="checkbox" className="mt-1 size-5 shrink-0" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />I understand and want to withdraw permission.</label>
          <button type="button" disabled={!confirmed || busy} className={buttonClass("quiet", "s")} onClick={async () => {
            setBusy(true); setError("");
            try {
              const response = await fetch("/api/settings/ai-consent", {
                method: "PUT", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ userId: permission.userId, version: permission.version, providers: permission.providers.map((p) => p.id), granted: false }),
              });
              if (!response.ok) throw new Error("Couldn't withdraw permission. Please try again.");
              window.location.replace("/ai-permission");
            } catch { setError("Couldn't withdraw permission. Please try again."); setBusy(false); }
          }}>{busy ? "Withdrawing…" : "Withdraw AI permission"}</button>
        </div>
      </details>
    </>}
    {!permission && !error && <p role="status" className="text-small text-ink-3">Loading permission…</p>}
    {error && <p role="alert" className="text-small font-semibold text-alarm-text">{error}</p>}
  </section>;
}
