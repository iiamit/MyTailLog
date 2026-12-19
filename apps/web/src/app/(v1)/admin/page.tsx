import Link from "next/link";
import { redirect, notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import type {
  AdminActivationCohort, AdminGrowthFunnel, AdminHomeCta, AdminOnboardingStageOutcome, AdminRoomFunnel, AdminSignupsByLanding, AdminSignupsBySource, AdminUserStat,
} from "@/lib/database.types";
import { clicksPerView } from "@/lib/publicCount";
import { endAnnouncement, publishAnnouncement, saveSharedAiProvider } from "./actions";
import { ActivationFunnel, CapNotice } from "./Funnel";
import { AiUsage } from "./AiUsage";
import { sharedDailyUsd } from "@/lib/extraction/aiBudget";

export const metadata = { title: "Admin — MyTailLog" };

// System-owner dashboard. Gated to profile.is_admin; the cross-user aggregates
// come from the RLS-bypassing service client (same key as the cron), reading the
// locked-down admin_user_stats view. Identity is verified with the normal
// authed client FIRST, then elevated access is used only for the read.
export default async function AdminPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/admin");

  const { data: me } = await supabase
    .from("profile")
    .select("is_admin")
    .eq("id", user.id)
    .single();
  if (!me?.is_admin) notFound(); // don't reveal the page to non-admins

  const svc = createServiceClient();
  const { data } = await svc
    .from("admin_user_stats")
    .select("*")
    .order("entries", { ascending: false });
  const rows = (data ?? []) as AdminUserStat[];
  const { data: aiSetting } = await svc.from("app_setting").select("value").eq("key", "shared_ai_provider").maybeSingle();
  const { data: funnelData } = await svc.from("admin_growth_funnel").select("*").single();
  const { data: sourceData } = await svc.from("admin_signups_by_source").select("*").order("signed_up", { ascending: false }).limit(50);
  const sources = (sourceData ?? []) as AdminSignupsBySource[];
  // GRO-04 (0196, 0197). A view that isn't there yet (migration not applied) reads as empty.
  const [{ data: cohortData }, { data: landingData }, { data: roomData }, { data: stageData }] = await Promise.all([
    svc.from("admin_activation_cohorts").select("*").order("week", { ascending: false }).limit(12),
    svc.from("admin_signups_by_landing").select("*").order("signed_up", { ascending: false }).limit(30),
    svc.from("admin_room_funnel").select("*").maybeSingle(),
    svc.from("admin_onboarding_stage_outcomes").select("*").order("sent", { ascending: false }),
  ]);
  // GRO-10: the last 14 days of home page views and create-account clicks (first-party daily totals, 0200).
  const { data: ctaData } = await svc.from("admin_home_cta").select("*").order("day", { ascending: false }).limit(14);
  const homeCta = (ctaData ?? []) as AdminHomeCta[];
  const { data: announcements } = await svc.from("announcement").select("id,title,body,published_at,expires_at").order("published_at", { ascending: false }).limit(10);
  const funnel = funnelData as AdminGrowthFunnel | null;
  const sharedAiProvider = aiSetting?.value ?? "anthropic";
  // eslint-disable-next-line react-hooks/purity -- server component: one timestamp for this request
  const now = Date.now();
  // Limit-refusal history is separate from daily usage and the current rolling budget.
  const today = new Date(now).toISOString().slice(0, 10);
  const { data: capData, error: capError } = await svc.from("ai_cap_event").select("*").gte("day", new Date(now - 13 * 86_400_000).toISOString().slice(0, 10)).order("day", { ascending: false });
  const ceilingToday = sharedDailyUsd();
  const launchCeiling = ceilingToday !== sharedDailyUsd({ ...process.env, AI_LAUNCH_DAILY_USD: undefined });
  const [{ data: usageDays, error: usageError }, { data: rollingTotal, error: rollingError }] = await Promise.all([
    svc.rpc("admin_shared_ai_daily"),
    supabase.rpc("shared_key_cost_today"),
  ]);
  if (usageError || rollingError) console.error("admin AI usage unavailable", { daily: usageError?.code, rolling: rollingError?.code });
  const rollingSpend = !rollingError && rollingTotal !== null && Number.isFinite(Number(rollingTotal)) ? Number(rollingTotal) : null;

  const totals = rows.reduce(
    (t, r) => ({
      users: t.users + 1,
      aircraft: t.aircraft + r.aircraft,
      logbooks: t.logbooks + r.logbooks,
      pages: t.pages + r.pages,
      entries: t.entries + r.entries,
    }),
    { users: 0, aircraft: 0, logbooks: 0, pages: 0, entries: 0 },
  );
  const active = rows.filter((r) => r.aircraft > 0).length;
  // Signup velocity — the number to watch during launch pushes.
  const joinedWithin = (days: number) => {
    // eslint-disable-next-line react-hooks/purity -- server component: renders once per request, so Date.now() is deterministic here
    const cutoff = Date.now() - days * 86_400_000;
    return rows.filter((r) => r.joined && Date.parse(r.joined) >= cutoff).length;
  };

  return (
    <main className="mx-auto max-w-5xl px-6 py-10">
      <Link
        href="/dashboard"
        className="text-sm text-faint hover:text-dim"
      >
        ← Dashboard
      </Link>
      <header className="mt-2 mb-6">
        <h1 className="text-2xl font-bold">Admin</h1>
        <p className="text-sm text-dim">
          System-wide usage. Aircraft counts are aircraft each user <em>owns</em>{" "}
          (shared-in planes count for the owner).
        </p>
      </header>

      <section className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Users", totals.users],
          ["New (7d)", joinedWithin(7)],
          ["New (30d)", joinedWithin(30)],
          ["Active", active],
          ["Aircraft", totals.aircraft],
          ["Logbooks", totals.logbooks],
          ["Pages", totals.pages],
          ["Entries", totals.entries],
        ].map(([label, n]) => (
          <div key={label} className="panel p-4">
            <div className="readout text-2xl font-bold">{Number(n).toLocaleString()}</div>
            <div className="text-xs text-faint">{label}</div>
          </div>
        ))}
      </section>

      {funnel && (
        <section className="panel mb-8 p-4">
          <h2 className="font-semibold">Activation funnel</h2>
          <p className="mb-3 text-xs text-faint">Unique accounts reaching each durable milestone. No page-view tracking.</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
            {[
              ["Signed up", funnel.signed_up],
              ["Aircraft", funnel.added_aircraft],
              ["Uploaded", funnel.uploaded_pages],
              ["Reviewed", funnel.reviewed_pages],
              ["Status ready", funnel.status_ready],
              ["Summary", funnel.shared_summary],
            ].map(([label, n]) => (
              <div key={label}>
                <div className="readout text-xl font-bold">{Number(n).toLocaleString()}</div>
                <div className="text-xs text-faint">{label}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      <ActivationFunnel
        cohorts={(cohortData ?? []) as AdminActivationCohort[]}
        landings={(landingData ?? []) as AdminSignupsByLanding[]}
        rooms={(roomData ?? null) as AdminRoomFunnel | null}
        stages={(stageData ?? []) as AdminOnboardingStageOutcome[]}
      />

      {homeCta.length > 0 && (
        <section className="panel mb-8 p-4">
          <h2 className="font-semibold">Home page to create account</h2>
          <p className="mb-3 text-xs text-faint">
            Daily totals counted on our server: signed-out home page views and clicks on its create-account buttons.
            No identifiers are stored; prefetches and known robots are left out.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-faint">
                <tr>{["Day (UTC)", "Views", "Clicks", "Clicks per view"].map((h) => <th key={h} className="py-1 pr-4 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody className="readout">
                {homeCta.map((r) => (
                  <tr key={r.day} className="border-t border-line">
                    <td className="py-1.5 pr-4">{r.day}</td>
                    <td className="pr-4">{r.home_views}</td>
                    <td className="pr-4">{r.create_clicks}</td>
                    <td className="pr-4">{clicksPerView(r.home_views, r.create_clicks)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {sources.length > 0 && (
        <section className="panel mb-8 p-4">
          <h2 className="font-semibold">Sign-ups by source</h2>
          <p className="mb-3 text-xs text-faint">
            First-touch <code>?ref=</code> / <code>utm_source</code> / referring site, else the owner&apos;s &ldquo;How did you hear&rdquo; answer.
            Status ready = an annual with a last-done date and a current meter.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-faint">
                <tr>{["Source", "Signed up", "Aircraft", "Uploaded", "Status ready", "Last 7 d"].map((h) => <th key={h} className="py-1 pr-4 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody className="readout">
                {sources.map((r) => (
                  <tr key={r.source} className="border-t border-line">
                    <td className="py-1.5 pr-4">{r.source}</td>
                    <td className="pr-4">{r.signed_up}</td>
                    <td className="pr-4">{r.added_aircraft}</td>
                    <td className="pr-4">{r.uploaded_pages}</td>
                    <td className="pr-4">{r.status_ready}</td>
                    <td className="pr-4">{r.last_7d}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel mb-8 p-4">
        <h2 className="font-semibold">In-app updates</h2>
        <p className="mb-3 text-xs text-faint">Publish a short message to signed-in web, iOS, and Android users. Each account can dismiss it once across devices.</p>
        <form action={publishAnnouncement} className="flex flex-col gap-3">
          <input name="title" required maxLength={120} placeholder="Title" aria-label="Title" className="rounded-md border border-line bg-bg px-3 py-2 text-sm" />
          <textarea name="body" required maxLength={500} rows={3} placeholder="What's new?" aria-label="Message" className="rounded-md border border-line bg-bg px-3 py-2 text-sm" />
          <input name="link_path" placeholder="Optional link, e.g. /whats-new" aria-label="Link path" className="rounded-md border border-line bg-bg px-3 py-2 text-sm" />
          <button className="self-start rounded-md bg-accent px-4 py-2 text-sm font-medium text-bg">Publish to all users</button>
        </form>
        {(announcements ?? []).length > 0 && <div className="mt-5 space-y-3 border-t border-line pt-4">
          {(announcements ?? []).map((notice) => (
            <div key={notice.id} className="flex items-start justify-between gap-3 text-sm">
              <div><strong>{notice.title}</strong><p className="whitespace-pre-line text-dim">{notice.body}</p><span className="text-xs text-faint">{notice.published_at.slice(0, 10)} · {notice.expires_at && Date.parse(notice.expires_at) <= now ? "Ended" : "Active"}</span></div>
              {(!notice.expires_at || Date.parse(notice.expires_at) > now) && <form action={endAnnouncement}><input type="hidden" name="id" value={notice.id} /><button className="text-xs text-accent underline">End</button></form>}
            </div>
          ))}
        </div>}
      </section>

      <section className="panel mb-8 p-4">
        <h2 className="font-semibold">Shared AI</h2>
        <p className="mb-3 text-xs text-faint">
          Usage of platform keys for users without their own API key.
        </p>
        <AiUsage days={usageError ? null : usageDays} rollingSpend={rollingSpend} ceiling={ceilingToday} launch={launchCeiling} />
        <CapNotice events={capError ? null : capData ?? []} today={today} paused={rollingSpend === null ? null : ceilingToday > 0 && rollingSpend >= ceilingToday} />
        <p className="mt-5 mb-2 text-xs text-faint">Provider for new requests. Keys remain deployment secrets.</p>
        <form action={saveSharedAiProvider} className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span>Provider</span>
            <select name="provider" defaultValue={sharedAiProvider} className="rounded-md border border-line bg-panel px-3 py-2">
              <option value="anthropic">Anthropic</option>
              <option value="openai">OpenAI</option>
              <option value="disabled">Disabled</option>
            </select>
          </label>
          <button className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-bg">Save</button>
          <span className="text-xs text-faint">
            Anthropic key: {process.env.ANTHROPIC_API_KEY ? "configured" : "missing"} · OpenAI key: {process.env.OPENAI_API_KEY ? "configured" : "missing"}
          </span>
        </form>
      </section>

      <section className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-sm">
          <thead className="border-b border-line bg-panel2 text-left text-xs uppercase tracking-wide text-faint">
            <tr>
              <th className="px-4 py-2 font-medium">User</th>
              <th className="px-3 py-2 text-right font-medium">Aircraft</th>
              <th className="px-3 py-2 text-right font-medium">Logbooks</th>
              <th className="px-3 py-2 text-right font-medium">Pages</th>
              <th className="px-3 py-2 text-right font-medium">Entries</th>
              <th className="px-4 py-2 font-medium">Joined</th>
              <th className="px-4 py-2 font-medium">Last entry</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-panel2">
                <td className="px-4 py-2">
                  {r.email ?? r.id.slice(0, 8)}
                  {r.is_admin && (
                    <span className="ml-2 rounded-full bg-panel2 px-1.5 py-0.5 text-[10px] text-faint">
                      admin
                    </span>
                  )}
                </td>
                <td className="readout px-3 py-2 text-right tabular-nums">{r.aircraft}</td>
                <td className="readout px-3 py-2 text-right tabular-nums">{r.logbooks}</td>
                <td className="readout px-3 py-2 text-right tabular-nums">{r.pages}</td>
                <td className="readout px-3 py-2 text-right tabular-nums">{r.entries}</td>
                <td className="readout px-4 py-2 text-faint">{r.joined?.slice(0, 10)}</td>
                <td className="readout px-4 py-2 text-faint">
                  {r.last_entry_at?.slice(0, 10) ?? "—"}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-faint">
                  No users yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </main>
  );
}
