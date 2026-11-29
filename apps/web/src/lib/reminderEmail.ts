// ===========================================================================
// The daily digest email (09 §3.11, D7): at most one per user per day, one section per aircraft with what the
// records show is coming due, and, for owners who turned it on, one line per new AD that names their aircraft
// (M12.2). Pure HTML; the daily cron composes and sends. Relative imports only: tests load this file outside Next.
// ===========================================================================

const SITE = "https://mytaillog.com";

/** `verdict`: the aircraft's Verdict sentence (12 §4, lib/notifications reminderVerdict), drawn under its title. */
export type DigestSection = { aircraftId: string; title: string; verdict?: string; lines: string[] };
export type NewAdSection = { aircraftId: string; tail: string; lines: string[] };

/**
 * Direction D in email (01-design-tokens): a white leaf on leaf-2, ink text, the cover colour for the masthead, rules
 * in `rule`. Vermilion only where something is overdue, never for decoration; links are ink and underlined.
 */
export const EMAIL = {
  cover: "#17191e", onCover: "#f2f1ec", leaf: "#ffffff", leaf2: "#f4f4f1",
  ink: "#15171b", ink2: "#454a52", ink3: "#636973", rule: "#d9dad5", alarmText: "#c42e15",
} as const;
const FONT = "-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif";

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
  const c = EMAIL;
  const link = `color:${c.ink};text-decoration:underline;`;
  const sections = due
    .map((g) => {
      const url = `${SITE}/aircraft/${g.aircraftId}/status`;
      const overdue = !!g.verdict && /^\d+ items? (?:is|are) overdue/.test(g.verdict);
      const verdict = g.verdict
        ? `<p data-verdict style="margin:0 0 8px;font-size:15px;font-weight:600;color:${overdue ? c.alarmText : c.ink};">${esc(g.verdict)}</p>`
        : "";
      const rows = g.lines.map((line) => `<tr><td style="padding:6px 0;border-top:1px solid ${c.rule};color:${c.ink};">${esc(line)}</td></tr>`).join("");
      return `<div style="margin:0 0 22px;">
        <h3 style="margin:0 0 6px;font-size:16px;color:${c.ink};">
          <a href="${url}" style="color:${c.ink};text-decoration:none;">${esc(g.title)}</a>
        </h3>
        ${verdict}
        <table style="width:100%;border-collapse:collapse;font-size:14px;">${rows}</table>
        <a href="${url}" style="font-size:13px;${link}">Open Status</a>
      </div>`;
    })
    .join("");

  const ads = newAds.length
    ? `<div data-section="new-ads" style="margin:0 0 20px;padding-top:12px;border-top:1px solid ${c.rule};">
        <h3 style="margin:0 0 6px;font-size:16px;color:${c.ink};">New ADs that name your aircraft</h3>
        <table style="width:100%;border-collapse:collapse;font-size:14px;">${newAds
          .flatMap((s) => s.lines.map((line) => `<tr><td style="padding:6px 0;color:${c.ink};">${esc(line)} <a href="${SITE}/aircraft/${s.aircraftId}/maintenance/ads" style="${link}">ADs for ${esc(s.tail)}</a></td></tr>`))
          .join("")}</table>
        <p style="margin:6px 0 0;font-size:13px;color:${c.ink2};">A list by make and model, not an applicability check. AD applicability is for you and your mechanic to determine.</p>
      </div>`
    : "";

  const intro = due.length
    ? `<h2 style="margin:0 0 4px;font-size:18px;color:${c.ink};">What the records show is coming due</h2>
      <p style="margin:0 0 20px;font-size:14px;color:${c.ink2};">
        Built only from entries you confirmed. An "about" date is projected from your recent
        flying; the hours figure is what comes due. The logbooks remain the record.
      </p>`
    : `<h2 style="margin:0 0 16px;font-size:18px;color:${c.ink};">A new AD may apply to your aircraft</h2>`;

  return `<!doctype html><html><body style="margin:0;background:${c.leaf2};padding:24px;font-family:${FONT};">
    <div style="max-width:560px;margin:0 auto;background:${c.leaf};border:1px solid ${c.rule};">
      <div style="background:${c.cover};color:${c.onCover};padding:16px 24px;font-size:17px;font-weight:600;">MyTailLog</div>
      <div style="padding:24px;">
      ${intro}
      ${sections}
      ${ads}
      <p style="margin:20px 0 0;font-size:12px;color:${c.ink3};border-top:1px solid ${c.rule};padding-top:12px;">
        You’re receiving this because reminders are on in your
        <a href="${SITE}/profile" style="color:${c.ink3};text-decoration:underline;">MyTailLog settings</a>. Turn them off there anytime.
      </p>
      </div>
    </div>
  </body></html>`;
}
