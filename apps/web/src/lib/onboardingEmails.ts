import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, OnboardingEmailCandidate } from "@/lib/database.types";
import { sendEmail } from "@/lib/email";
import { EMAIL } from "@/lib/reminderEmail";

type Service = SupabaseClient<Database>;
const SITE = "https://mytaillog.com";
const ADDRESS = "1321 Upland Dr. Suite 9324, Houston, Texas 77043, US";
// Generic guards only. Real people's addresses and private domains never go in source: list them in
// ONBOARDING_EXCLUDE_EMAILS (docs/deploy-prerequisites.md#onboarding-email-exclusions).
const INTERNAL_DOMAINS = ["@mytaillog.com", "@example.com", "@localhost"];
const INVALID_DOMAINS = ["@gmai.com", "@gmial.com", "@gmail.ciom"];

/**
 * ONBOARDING_EXCLUDE_EMAILS: comma-separated, empty by default. An entry starting with "@" excludes a
 * whole domain (and its subdomains); any other entry excludes that exact address. Case-insensitive.
 */
function configuredExclusions(): { emails: Set<string>; domains: string[] } {
  const entries = (process.env.ONBOARDING_EXCLUDE_EMAILS ?? "")
    .split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return {
    emails: new Set(entries.filter((e) => !e.startsWith("@"))),
    domains: entries.filter((e) => e.startsWith("@") && e.length > 1),
  };
}

const inDomain = (email: string, domain: string) =>
  email.endsWith(domain) || email.endsWith(`.${domain.slice(1)}`);

/** Admins are excluded in SQL. This second guard catches demo/test identities. */
export function excludedOnboardingEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  const local = normalized.split("@")[0] ?? "";
  const extra = configuredExclusions();
  return INTERNAL_DOMAINS.some((d) => normalized.endsWith(d))
    || INVALID_DOMAINS.some((d) => normalized.endsWith(d))
    || extra.emails.has(normalized)
    || extra.domains.some((d) => inDomain(normalized, d))
    || /(^|[+._-])(test|demo|e2e|qa)([+._-]|$)/.test(local);
}

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;")
  .replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clean = (value: string) => value.replace(/[\r\n\t]+/g, " ").trim().slice(0, 80);

/**
 * Every link in a setup email carries its stage as `onb=<stage>` (GRO-07), before any #fragment. A signed-in owner
 * clicking it isn't re-attributed (the first-touch cookie needs an account under an hour old), so the stage tag is
 * what lets a later click be told apart; the admin view measures each stage by its next milestone.
 */
export function tagLink(url: string, stage: string): string {
  const [base, hash] = url.split("#");
  return `${base}${base.includes("?") ? "&" : "?"}onb=${encodeURIComponent(stage)}${hash !== undefined ? `#${hash}` : ""}`;
}

export function onboardingMessage(candidate: OnboardingEmailCandidate) {
  const name = clean(candidate.full_name ?? "").split(/\s+/)[0] || "there";
  const tail = clean(candidate.tail_number ?? "your aircraft") || "your aircraft";
  const aircraftPath = candidate.aircraft_id ? `/aircraft/${candidate.aircraft_id}` : "/dashboard";
  const unsubscribeUrl = `${SITE}/api/onboarding/unsubscribe?token=${candidate.unsubscribe_token}`;
  const catchup = candidate.is_catchup;

  let subject: string;
  let preheader: string;
  let heading: string;
  let paragraphs: string[];
  let button: string;
  let link: string;
  let illustration: [string, string];

  const action = candidate.stage === "relaunch" ? candidate.next_step : candidate.stage;
  if (!action) throw new Error("A relaunch email needs its current next step.");
  switch (action) {
    case "aircraft":
      subject = catchup ? "Ready to bring your aircraft into MyTailLog?" : "Your aircraft’s records have a home";
      preheader = "Add your aircraft to start keeping its records together.";
      heading = catchup ? `Welcome back, ${name}.` : `Welcome aboard, ${name}.`;
      paragraphs = catchup
        ? ["You created a MyTailLog account, but haven’t added an aircraft yet. If you’d still like a home for your logbooks and maintenance history, this is the place to start.", "Start with the tail number and what you know. After adding it, photograph one recent maintenance page—the last annual is a good start—then check the entry beside your scan. Add today’s tach when you want the maintenance picture."]
        : ["Thanks for signing up. Add your aircraft and MyTailLog will give its logbooks, documents, and maintenance history one place to live.", "Start with the tail number and what you know. After adding it, photograph one recent maintenance page—the last annual is a good start—then check the entry beside your scan. Add today’s tach when you want the maintenance picture."];
      button = "Add my aircraft";
      link = `${SITE}/aircraft/enroll`;
      illustration = ["Your fleet · No aircraft yet", "Add your aircraft · Tail number, make, model"];
      break;
    case "logbooks":
      subject = catchup ? `Want a hand getting ${tail}’s records into MyTailLog?` : `Ready to bring ${tail}’s logbooks aboard?`;
      preheader = catchup ? "Pick up where you left off with one easy next step." : "Scan a page or upload a PDF whenever you’re ready.";
      heading = catchup ? `${tail} is ready when you are.` : `${tail} is in your hangar.`;
      paragraphs = catchup
        ? [`You added ${tail} to MyTailLog, but haven’t brought in its logbooks yet. Start with one photo of a recent maintenance page, then check its entry beside the scan.`, "There’s no need to do it all at once. Add the rest of your logbooks whenever you have time."]
        : ["Nice work getting your aircraft set up. The quickest next step is one photo: a recent maintenance page, such as the last annual sign-off. Read it and check the entry beside your scan.", "You can bring in the rest of the logbooks whenever it suits you. Your originals stay yours."];
      button = catchup ? `Continue setting up ${tail}` : `Photograph ${tail}’s last annual`;
      link = `${SITE}${aircraftPath}/start`;
      illustration = [`${tail} · Aircraft added`, "One recent page · Read, check and confirm"];
      break;
    case "review":
      subject = catchup ? `${tail}’s logbook entries are waiting for a quick review` : `Your ${tail} logbook pages are ready to review`;
      preheader = "Check the extracted entries against the original pages.";
      heading = "Your pages are in. Now check the details.";
      paragraphs = catchup
        ? [`You uploaded pages for ${tail}, and some extracted entries are still waiting for your review. Compare them with the original scans and correct anything that needs attention.`, "Checking dates, tach or Hobbs readings, and the work description is a good place to start."]
        : [`MyTailLog has finished reading the pages you uploaded for ${tail}. Before those entries join your searchable history, compare them with the scans and correct anything that needs attention.`, "It’s especially useful to check dates, tach or Hobbs readings, and the work description."];
      button = "Review my entries";
      link = `${SITE}${aircraftPath}/review`;
      illustration = ["Original page · Your scan", "Review entries · Check and confirm"];
      break;
    case "extract": {
      const failed = candidate.reader_status === "failed";
      const waiting = candidate.reader_status === "waiting_allowance";
      subject = waiting ? `${tail}’s pages are waiting for reading allowance`
        : failed ? `Let’s finish reading ${tail}’s saved page` : `Your ${tail} pages are saved. Here’s the next step.`;
      preheader = "Your original scan is safe; you do not need to upload it again.";
      heading = waiting ? "Your pages will be read when allowance returns." : failed ? "Your scan is safe. Reading needs another look." : "Start with one saved page.";
      paragraphs = waiting
        ? ["Reading is waiting for your AI allowance to renew. Queued pages resume automatically; uploading the same page again will not speed this up.", "Open your pages to check the reading status. Your original is unchanged."]
        : failed
          ? ["Reading stopped before this page was finished. Open the saved page, check its reading message, and use Read again when the issue is resolved.", "You do not need to upload it again. If the message persists, reply and tell me what it says so I can help."]
          : ["You have already saved the scan. Start with the page containing the last annual, then read and review that page before adding more.", "Open your pages to check the reading status. Queued pages read automatically; if the page has not been queued, use Read. Your original scan stays unchanged."];
      button = "Check my saved page";
      link = `${SITE}${aircraftPath}/pages`;
      illustration = ["Original scan · Already saved", "Read one page · Check and confirm"];
      break;
    }
    case "reminders_off":
      subject = `Turn on reminders for ${tail}`;
      preheader = `${tail}'s status is ready. Reminders are off.`;
      heading = `${tail} is ready. Reminders are off.`;
      paragraphs = [`MyTailLog now shows what's coming due for ${tail}: the annual and the rest of what you track. Reminders are off, so nothing will tell you when something gets close.`, "Turn them on and you get one email a day at most, only when an item is coming due or has lapsed. You can turn them off again in Settings."];
      button = "Turn on reminders";
      link = `${SITE}/profile#reminders`;
      illustration = [`${tail} · Status ready`, "Reminders · One email a day at most"];
      break;
    case "annual_handoff":
      subject = `${tail}'s annual is coming up. Give your IA the records.`;
      preheader = "One link with the summary, the logbooks and their pages.";
      heading = `Give your IA ${tail}'s records before the annual.`;
      paragraphs = [`${tail}'s annual is due within 60 days. A record room gives your IA one read-only link with the maintenance summary, the logbooks and their scanned pages, open until the annual.`, "You choose what's in it, you can see when it's opened, and you can revoke it at any time. The paper logbooks stay the legal record."];
      button = `Make a link for ${tail}'s IA`;
      link = `${SITE}${aircraftPath}/share?audience=ia`;
      illustration = [`${tail} · Annual within 60 days`, "Record room · One link for your IA"];
      break;
    case "success":
      subject = `Your first ${tail} logbook entry is ready`;
      preheader = "Your searchable maintenance history has started.";
      heading = "One entry down. A clearer history ahead.";
      paragraphs = [`Thanks for reviewing your first entry for ${tail}. It’s now part of a searchable history you can reach on the web, iPhone, or Android.`, "As you add more records, MyTailLog can help you spot maintenance items and keep important aircraft documents close at hand."];
      button = `Explore ${tail}’s records`;
      link = `${SITE}${aircraftPath}/timeline`;
      illustration = ["Entry confirmed · Saved with its source page", "Search and track · Find work and review status"];
      break;
  }

  if (candidate.stage === "relaunch") {
    subject = action === "aircraft" ? "One small step to start your aircraft’s history"
      : action === "review" ? `${tail}’s saved entries are ready when you are` : `Pick up ${tail}’s records where you left off`;
    paragraphs.unshift("Welcome back. You can pick up exactly where you left off, without bringing in all your logbooks at once.");
  }
  const stage = candidate.stage;
  link = tagLink(link, stage);
  const unsubscribe = tagLink(unsubscribeUrl, stage);
  const preferences = tagLink(`${SITE}/profile`, stage);
  const lifecycle = stage === "reminders_off" || stage === "annual_handoff";
  const footerReason = lifecycle
    ? "You’re receiving this because you keep an aircraft in MyTailLog."
    : catchup
      ? "You’re receiving this one-time note because your MyTailLog setup is still in progress."
      : "You’re receiving this because you’re setting up MyTailLog.";
  const kicker = lifecycle ? "For the year ahead" : catchup ? "Pick up where you left off" : "Your next step";
  const c = EMAIL;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:${c.leaf2};font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${c.ink};">
    <span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</span>
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;margin:0 auto;background:${c.leaf};border:1px solid ${c.rule};border-collapse:collapse;">
      <tr><td style="background:${c.cover};padding:20px 30px;color:${c.onCover};font-size:19px;font-weight:600;">MyTailLog</td></tr>
      <tr><td style="padding:32px 34px 26px;font-size:15px;line-height:1.6;">
        <div style="color:${c.ink3};font-size:12px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">${kicker}</div>
        <h1 style="margin:0 0 22px;color:${c.ink};font-size:25px;line-height:1.2;">${escapeHtml(heading)}</h1>
        <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:${c.leaf2};border:1px solid ${c.rule};margin-bottom:24px;"><tr>
          <td style="width:46%;padding:15px;color:${c.ink2};font-size:13px;">${escapeHtml(illustration[0])}</td>
          <td style="width:8%;text-align:center;color:${c.ink3};">→</td>
          <td style="width:46%;padding:15px;color:${c.ink2};font-size:13px;">${escapeHtml(illustration[1])}</td>
        </tr></table>
        ${paragraphs.map((p) => `<p style="margin:0 0 16px;">${escapeHtml(p)}</p>`).join("")}
        <p style="margin:22px 0;"><a href="${escapeHtml(link)}" style="display:inline-block;background:${c.ink};color:${c.leaf};text-decoration:none;border-radius:6px;padding:12px 18px;font-size:14px;font-weight:600;">${escapeHtml(button)}</a></p>
        <p style="margin:0;">If you got stuck, just reply and tell me where.<br>Ian · MyTailLog</p>
      </td></tr>
      <tr><td style="padding:22px 34px;background:${c.leaf2};border-top:1px solid ${c.rule};color:${c.ink3};font-size:12px;line-height:1.5;">
        ${footerReason}<br><a href="${escapeHtml(unsubscribe)}" style="color:${c.ink2};">Unsubscribe from these emails</a> · <a href="${escapeHtml(preferences)}" style="color:${c.ink2};">Email preferences</a><br>
        MyTailLog · ${ADDRESS}
      </td></tr>
    </table></body></html>`;
  const text = `${heading}\n\n${paragraphs.join("\n\n")}\n\n${button}: ${link}\n\nIf you got stuck, just reply and tell me where.\nIan · MyTailLog\n\n${footerReason}\nUnsubscribe: ${unsubscribe}\nEmail preferences: ${preferences}\nMyTailLog · ${ADDRESS}`;
  return {
    subject, html, text, replyTo: "mytaillog@iamit.org",
    headers: {
      "List-Unsubscribe": `<${unsubscribe}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    idempotencyKey: `onboarding-${candidate.user_id}-${candidate.stage}`,
  };
}

export async function onboardingCandidates(supabase: Service, preview = false, ignoreClaim?: string): Promise<OnboardingEmailCandidate[]> {
  const { data, error } = await supabase.rpc("onboarding_email_candidates", { p_preview: preview, ...(ignoreClaim ? { p_ignore_claim: ignoreClaim } : {}) });
  if (error) throw error;
  return (data ?? []).filter((c) => !excludedOnboardingEmail(c.email));
}

/** Claimed before send, so overlapping cron runs cannot mail the same stage twice. */
export async function runOnboardingEmails(supabase: Service): Promise<number> {
  const candidates = (await onboardingCandidates(supabase)).slice(0, 50);
  let sent = 0;
  for (const candidate of candidates) {
    const { data: claim, error: claimError } = await supabase.from("onboarding_email_log")
      .insert({ user_id: candidate.user_id, stage: candidate.stage, is_catchup: candidate.is_catchup })
      .select("id").single();
    if (claimError?.code === "23505") continue;
    if (claimError || !claim) {
      console.error(`[onboarding] claim failed for ${candidate.user_id}: ${claimError?.message}`);
      continue;
    }
    let sendStarted = false;
    try {
      // Re-read real progress, identity and quiet-time guards after claiming; ignore only this claim.
      const current = (await onboardingCandidates(supabase, false, claim.id))
        .find((c) => c.user_id === candidate.user_id && c.stage === candidate.stage
          && c.email.toLowerCase() === candidate.email.toLowerCase());
      if (!current) {
        await supabase.from("onboarding_email_log").delete().eq("id", claim.id);
        continue;
      }
      const message = onboardingMessage(current);
      sendStarted = true;
      if (!(await sendEmail({ to: candidate.email, ...message, throwOnUncertain: true }))) {
        await supabase.from("onboarding_email_log").delete().eq("id", claim.id);
        continue;
      }
      const { error: stampError } = await supabase.from("onboarding_email_log")
        .update({ sent_at: new Date().toISOString() }).eq("id", claim.id);
      if (stampError) console.error(`[onboarding] sent but could not stamp ${claim.id}: ${stampError.message}`);
      sent += 1;
    } catch (error) {
      if (!sendStarted) await supabase.from("onboarding_email_log").delete().eq("id", claim.id);
      // Keep an uncertain claim: retrying after an unknown network result can
      // send a duplicate. An operator can inspect and clear it if needed.
      console.error(`[onboarding] ${sendStarted ? "uncertain send" : "preflight failed"} for ${candidate.user_id}: ${(error as Error).message}`);
    }
  }
  return sent;
}
