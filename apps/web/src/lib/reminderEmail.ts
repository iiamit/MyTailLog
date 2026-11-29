// ===========================================================================
// The daily digest email (09 §3.11, D7): at most one per user per day, one section per aircraft with what the
// records show is coming due, and, for owners who turned it on, one line per new AD that names their aircraft
// (M12.2). Pure HTML; the daily cron composes and sends. Relative imports only: tests load this file outside Next.
// ===========================================================================

const SITE = "https://mytaillog.com";

export type DigestSection = { aircraftId: string; title: string; lines: string[] };
export type NewAdSection = { aircraftId: string; tail: string; lines: string[] };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The subject for a digest: one aircraft's title, several tails, or the new-AD line alone. */
export function digestSubject(due: DigestSection[], newAds: NewAdSection[], tails: string[]): string {
  if (due.length === 1 && newAds.length === 0) return `MyTailLog: ${due[0].title}`;
  if (due.length === 0) {
    const n = newAds.reduce((k, s) => k + s.lines.length, 0);
    return `MyTailLog: ${n === 1 ? "a new AD may apply" : `${n} new ADs may apply`} to ${newAds.map((s) => s.tail).join(", ")}`;
  }
  return `MyTailLog: reminders for ${tails.join(", ")}`;
}

export function digestHtml(due: DigestSection[], newAds: NewAdSection[] = []): string {
  const sections = due
    .map((g) => {
      const url = `${SITE}/aircraft/${g.aircraftId}/status`;
      const rows = g.lines.map((line) => `<tr><td style="padding:6px 0;color:#0f172a;">${esc(line)}</td></tr>`).join("");
      return `<div style="margin:0 0 20px;">
        <h3 style="margin:0 0 6px;font-size:16px;color:#0f172a;">
          <a href="${url}" style="color:#0f172a;text-decoration:none;">${esc(g.title)}</a>
        </h3>
        <table style="width:100%;border-collapse:collapse;font-size:14px;">${rows}</table>
        <a href="${url}" style="font-size:13px;color:#2563eb;">View status →</a>
      </div>`;
    })
    .join("");

  const ads = newAds.length
    ? `<div data-section="new-ads" style="margin:0 0 20px;padding-top:12px;border-top:1px solid #e2e8f0;">
        <h3 style="margin:0 0 6px;font-size:16px;color:#0f172a;">New ADs that name your aircraft</h3>
        <table style="width:100%;border-collapse:collapse;font-size:14px;">${newAds
          .flatMap((s) => s.lines.map((line) => `<tr><td style="padding:6px 0;color:#0f172a;">${esc(line)} <a href="${SITE}/aircraft/${s.aircraftId}/maintenance/ads" style="color:#2563eb;">ADs for ${esc(s.tail)}</a></td></tr>`))
          .join("")}</table>
        <p style="margin:6px 0 0;font-size:13px;color:#475569;">A list by make and model, not an applicability check. AD applicability is for you and your mechanic to determine.</p>
      </div>`
    : "";

  const intro = due.length
    ? `<h2 style="margin:0 0 4px;font-size:18px;color:#0f172a;">What the records show is coming due</h2>
      <p style="margin:0 0 20px;font-size:14px;color:#475569;">
        Built only from entries you confirmed. An "about" date is projected from your recent
        flying; the hours figure is what comes due. The logbooks remain the record.
      </p>`
    : `<h2 style="margin:0 0 16px;font-size:18px;color:#0f172a;">A new AD may apply to your aircraft</h2>`;

  return `<!doctype html><html><body style="margin:0;background:#f8fafc;padding:24px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;padding:24px;">
      ${intro}
      ${sections}
      ${ads}
      <p style="margin:20px 0 0;font-size:12px;color:#94a3b8;border-top:1px solid #e2e8f0;padding-top:12px;">
        You’re receiving this because reminders are on in your
        <a href="${SITE}/profile" style="color:#94a3b8;">MyTailLog profile</a>. Turn them off there anytime.
      </p>
    </div>
  </body></html>`;
}
