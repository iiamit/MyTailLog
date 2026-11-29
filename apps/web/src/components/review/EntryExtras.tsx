"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import type { ReferenceLink } from "@/lib/database.types";
import { shrinkPhoto } from "@/lib/capture/shrinkPhoto";
import { setDocumentEntry, setEntryLinks } from "@/lib/actions/entryExtras";
import { buttonClass } from "@/ui/Button";

export type EntryAttachment = { id: string; title: string | null; file_name: string | null; updated_at: string };

/**
 * Two skins: "v1" keeps the original review card's look; "d" is the D binder's (the v2 review desk): leaf tokens,
 * the shared control shapes and 44px targets throughout.
 */
const SKIN = {
  v1: {
    box: "mt-3 flex flex-col gap-3 rounded-md border border-line bg-panel/40 p-3",
    heading: "eyebrow mb-1.5",
    empty: "text-xs text-faint",
    item: "flex items-center gap-2 text-sm",
    link: "truncate text-ink hover:underline",
    remove: "ml-auto shrink-0 text-xs text-faint hover:text-annun-red",
    action: "cursor-pointer text-xs text-accent hover:underline",
    input: "rounded-md border border-line bg-panel2 px-2.5 py-1.5 text-sm text-ink outline-hidden focus:border-accent",
    add: "rounded-md border border-line px-2.5 py-1 text-xs text-dim hover:border-line2 hover:text-ink",
    error: "text-xs text-annun-red",
  },
  d: {
    box: "mt-3 flex flex-col gap-3 border-t border-rule pt-3",
    heading: "text-section mb-1.5",
    empty: "text-small text-ink-3",
    item: "flex min-h-11 items-center gap-2 text-small",
    link: "truncate text-board-ink underline",
    remove: `${buttonClass("quiet")} ml-auto min-h-11 shrink-0`,
    action: `${buttonClass("secondary")} min-h-11 cursor-pointer focus-within:outline-2 focus-within:outline-offset-2`,
    input: "block h-11 min-w-0 rounded-control border border-control-border bg-leaf px-3 text-body text-ink",
    add: `${buttonClass("secondary")} min-h-11`,
    error: "text-small text-alarm-text",
  },
} as const;

// Attachments & external references for a single maintenance entry. Self-
// contained: uploads go to the documents route (with this entry's id), links are
// saved via setEntryLinks. Rendered at the bottom of an entry's review card.
export function EntryExtras({
  entryId,
  base,
  aircraftId,
  pageId,
  canEdit,
  attachments,
  links,
  variant = "v1",
}: {
  entryId: string;
  base: string;
  aircraftId: string;
  pageId: string | null;
  canEdit: boolean;
  attachments: EntryAttachment[];
  links: ReferenceLink[];
  variant?: keyof typeof SKIN;
}) {
  const k = SKIN[variant];
  const inputClass = k.input;
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  // Vault documents not yet attached to any entry — loaded on demand (opening
  // the picker) rather than prop-drilled through both review pages. RLS scopes
  // the read to this aircraft.
  const [picker, setPicker] = useState<EntryAttachment[] | null>(null);

  async function openPicker() {
    setError(null);
    setBusy(true);
    const { data, error: e } = await createClient()
      .from("document")
      .select("id, title, file_name, updated_at")
      .eq("aircraft_id", aircraftId)
      .is("log_entry_id", null)
      .order("created_at", { ascending: false })
      .limit(100);
    setBusy(false);
    if (e) return setError(e.message);
    setPicker(data ?? []);
  }

  async function setAttachment(documentId: string, entry: string | null, documentBase: string) {
    setError(null);
    const res = await setDocumentEntry(aircraftId, documentId, entry, documentBase);
    if (res.error) return setError(res.error);
    setPicker(null);
    router.refresh();
  }

  async function saveLinks(next: ReferenceLink[]) {
    setError(null);
    const res = await setEntryLinks(aircraftId, pageId, entryId, next, base);
    if ("error" in res) return setError(res.error);
    router.refresh();
  }

  async function addLink() {
    let u = url.trim();
    if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    await saveLinks([...links, { label: label.trim() || u, url: u }]);
    setLabel("");
    setUrl("");
  }

  async function uploadFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    const fd = new FormData();
    fd.set("log_entry_id", entryId);
    fd.set("type", "other");
    try {
      const upload = await shrinkPhoto(file, { maxBytes: 25 * 1024 * 1024 });
      fd.set("file", upload, upload.name);
      const res = await fetch(`/api/aircraft/${aircraftId}/documents`, { method: "POST", body: fd });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) return setError(body.error || "Upload failed.");
      router.refresh();
    } catch {
      setError("Upload failed — check your connection and try again.");
    } finally {
      setBusy(false);
      e.target.value = "";
    }
  }

  return (
    <div className={k.box}>
      <div className="grid gap-3 sm:grid-cols-2">
        {/* Attachments */}
        <div>
          <h4 className={k.heading}>Attachments</h4>
          {attachments.length === 0 && <p className={k.empty}>None.</p>}
          <ul className="flex flex-col gap-1">
            {attachments.map((d) => (
              <li key={d.id} className={k.item}>
                <a href={`/api/document/${d.id}`} target="_blank" rel="noreferrer" className={k.link}>
                  {d.title || d.file_name || "Document"}
                </a>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => setAttachment(d.id, null, d.updated_at)}
                    title="Detach from this entry — the document stays in the Records Vault."
                    className={k.remove}
                  >
                    unlink
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canEdit && (
            <div className="mt-1.5 flex flex-wrap items-center gap-3">
              <label className={k.action}>
                {busy ? "Working…" : "+ Add file"}
                <input type="file" accept="application/pdf,image/*" className="sr-only" onChange={uploadFile} disabled={busy} />
              </label>
              {picker === null ? (
                <button type="button" onClick={openPicker} disabled={busy} className={k.action}>
                  + Link from Vault
                </button>
              ) : (
                <select
                  aria-label="Link a Vault document"
                  defaultValue=""
                  onChange={(e) => { const d = picker.find((d) => d.id === e.target.value); if (d) void setAttachment(d.id, entryId, d.updated_at); }}
                  className={`${inputClass} max-w-full ${variant === "v1" ? "text-xs" : ""}`}
                >
                  <option value="">
                    {picker.length ? "Choose a document…" : "No unattached documents in the Vault"}
                  </option>
                  {picker.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title || d.file_name || "Document"}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>

        {/* Links */}
        <div>
          <h4 className={k.heading}>Reference links</h4>
          {links.length === 0 && <p className={k.empty}>None.</p>}
          <ul className="flex flex-col gap-1">
            {links.map((l, i) => (
              <li key={`${l.url}-${i}`} className={k.item}>
                <a href={l.url} target="_blank" rel="noreferrer" className={k.link}>
                  {l.label || l.url}
                </a>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => saveLinks(links.filter((_, j) => j !== i))}
                    className={k.remove}
                  >
                    remove
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canEdit && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label" aria-label="Link label" className={`${inputClass} w-24`} />
              <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" aria-label="Link address" className={`${inputClass} flex-1`} />
              <button type="button" onClick={addLink} className={k.add}>
                Add
              </button>
            </div>
          )}
        </div>
      </div>
      {error && <p role="alert" className={k.error}>{error}</p>}
    </div>
  );
}
