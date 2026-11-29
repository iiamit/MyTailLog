// What the OAuth consent screen and the new-grant email tell an owner about a third-party app. Clients are
// self-service: anyone signed in can register one and pick its name, so the screen names where the owner will be
// sent (the redirect host), who made the app (a MyTailLog user, with their verified email domain) and how long the
// app has existed, and every approval is emailed to the owner with the way to revoke it.

import { SCOPE_LABELS } from "./scopes";

/** The host the authorization response goes to, or null when the URI is missing or unparsable. */
export function redirectHost(redirectUri: unknown): string | null {
  if (typeof redirectUri !== "string" || !redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    return url.host || null;
  } catch {
    return null;
  }
}

/** The developer's email domain, shown only once the address is confirmed (an unconfirmed one proves nothing). */
export function developerDomain(email: string | null | undefined, confirmedAt: string | null | undefined): string | null {
  if (!email || !confirmedAt) return null;
  const at = email.lastIndexOf("@");
  const domain = at > 0 ? email.slice(at + 1).trim().toLowerCase() : "";
  return domain || null;
}

/** "today", "1 day ago", "12 days ago", or a month and year for anything older than 60 days. */
export function registeredAgo(createdAt: string | null | undefined, now = Date.now()): string | null {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  if (!Number.isFinite(t)) return null;
  const days = Math.max(0, Math.floor((now - t) / 86_400_000));
  if (days === 0) return "today";
  if (days === 1) return "1 day ago";
  if (days <= 60) return `${days} days ago`;
  return `in ${new Date(t).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}`;
}

/**
 * Whether a consent submission asked for the account-wide grant ("all my aircraft, now and future"). Only an
 * explicit share_scope=all does; anything else (including a form with no choice) means per-aircraft grants.
 */
export function wantsAccountWide(form: FormData): boolean {
  return form.get("share_scope") === "all";
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export type GrantNotice = {
  appName: string;
  redirectHost: string | null;
  /** Tail numbers granted, or "all" for an account-wide grant. */
  aircraft: string[] | "all";
  scopes: string[];
  /** The site origin, for the revoke link. */
  origin: string;
};

/** The email sent to the owner on every approval. The app name is the developer's text, so it is escaped. */
export function grantNoticeEmail(n: GrantNotice): { subject: string; html: string; text: string } {
  const name = n.appName.replace(/[\r\n]+/g, " ").slice(0, 80);
  const which =
    n.aircraft === "all"
      ? "all your aircraft, including any you add later"
      : n.aircraft.length
        ? n.aircraft.join(", ")
        : "no aircraft yet";
  const what = n.scopes.map((s) => SCOPE_LABELS[s] ?? s);
  const writes = n.scopes.some((s) => s.endsWith(":write"));
  const revoke = `${n.origin.replace(/\/$/, "")}/profile`;
  const sentTo = n.redirectHost ? ` It sends you back to ${n.redirectHost}.` : "";
  const subject = `You gave ${name} access to your aircraft`;
  const text = [
    `You allowed ${name} to ${writes ? "read and update" : "read"} ${which} on MyTailLog.${sentTo}`,
    what.length ? `It can: ${what.join("; ")}.` : "",
    `${name} was made by a MyTailLog user, not by MyTailLog.`,
    `If this wasn't you, or you don't recognize the app, revoke it now under Connected apps: ${revoke}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const html = [
    `<p>You allowed <strong>${esc(name)}</strong> to ${writes ? "read and update" : "read"} ${esc(which)} on MyTailLog.${esc(sentTo)}</p>`,
    what.length ? `<p>It can:</p><ul>${what.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : "",
    `<p>${esc(name)} was made by a MyTailLog user, not by MyTailLog.</p>`,
    `<p>If this wasn't you, or you don't recognize the app, <a href="${esc(revoke)}">revoke it now under Connected apps</a>.</p>`,
  ]
    .filter(Boolean)
    .join("\n");
  return { subject, html, text };
}
