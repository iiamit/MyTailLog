import { editableAircraft, type Aircraft } from "@/lib/editableAircraft";
import { withJobLease } from "@/lib/jobLease";
import { advanceVisits } from "@/lib/writes/visits";
import { runRetention } from "@/lib/retention";
import { createServiceClient } from "@/lib/supabase/service";
import { createHash } from "node:crypto";
import { syncUserHours } from "@/lib/mfbSync";
import { sendEmail } from "@/lib/email";
import { runOnboardingEmails } from "@/lib/onboardingEmails";
import { ensureSampleRoom } from "@/lib/sampleRoom";
import { loadDueInput } from "@/lib/due/load";
import { computeStatus } from "@/lib/due/engine";
import { todayIn, type MapInput } from "@/lib/mapModel";
import {
  resolveAlerts, dueReminders, pendingFor, openChannels,
  type Channel, type LeadOverride, type Reminder, type SentRow,
} from "@/lib/reminders";
import { composeAircraft, composePush, phrase, reminderVerdict, type Composed } from "@/lib/notifications";
import { digestHtml, digestSubject } from "@/lib/reminderEmail";
import {
  aircraftTargets, composeNewAds, newAdGroupsFor, newAdLeads, newAdLine, newAdReceipts, NEW_AD_WINDOW_DAYS, planNewAds,
  type CatalogAd, type NewAdGroup,
} from "@/lib/newAds";
import { json, cronDenied } from "@/lib/cronAuth";
import { sendToDevices } from "../../push/devices";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Preferences } from "@/lib/database.types";

export const runtime = "nodejs";
export const maxDuration = 300;

type Service = SupabaseClient<Database>;

// Re-sync a connection when it's never synced or older than ~23h (leaves slack
// so a job that runs at a slightly-drifting daily time still fires each day).
const SYNC_STALE_MS = 23 * 60 * 60 * 1000;

/**
 * Daily scheduled job (Cloud Scheduler → Bearer CRON_SECRET). Three best-effort
 * passes over all users via the service-role client:
 *   1. Sync MyFlightBook hours for each connected user, at most once/day.
 *   2. Email due-maintenance/AD reminders, deduped per due-cycle via reminder_log,
 *      and send the same reminder to any registered device (see pushReminder).
 *   3. Send contextual setup emails once per milestone, with a separate opt-out.
 * One user's failure never aborts the run.
 *
 * The ADS-B sweep used to run here. It moved to GitHub Actions
 * because OpenSky blackholes Google Cloud egress — see the header of
 * app/api/cron/adsb/route.ts for the measurements.
 */
export async function POST(req: Request) {
  const denied = cronDenied(req);
  if (denied) return denied;

  let supabase: Service;
  try {
    supabase = createServiceClient();
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }

  const emailById = await loadUserEmails(supabase);

  const usersSynced = await runSync(supabase, emailById);
  const emailsSent = await runReminders(supabase, emailById);

  let onboardingSent = 0;
  try {
    onboardingSent = await runOnboardingEmails(supabase);
  } catch (error) {
    // A missing migration or delivery issue must not interrupt other daily work.
    console.error(`[cron] onboarding failed: ${(error as Error).message}`);
  }

  // Planned visits whose week has passed wait for their records (09 §2.5). UTC day, as the rest of this job.
  let visitsAwaitingRecords = 0;
  try {
    visitsAwaitingRecords = await advanceVisits(supabase, new Date().toISOString().slice(0, 10));
  } catch (error) {
    console.error(`[cron] visits failed: ${(error as Error).message}`);
  }

  // The public sample record room (GRO-06): renewed before its 180-day limit. Unconfigured is a quiet no-op.
  const sampleRoom = await ensureSampleRoom(supabase);
  if (sampleRoom.status === "failed" || sampleRoom.status === "missing_aircraft") console.error(`[cron] sample room: ${JSON.stringify(sampleRoom)}`);

  // Retention (09 §5.4, §6): view logs older than 2 years; change_log and push receipts once their flags are on.
  const retention = await runRetention(supabase);
  const viewsTrimmed = retention?.views ?? 0;
  if (new Date().getUTCDay() === 0) {
    // The inbox keeps 90 days (08 §3.17).
    const { error } = await supabase.from("notification").delete().lt("created_at", new Date(Date.now() - 90 * 86_400_000).toISOString());
    if (error) console.error(`[cron] notification trim failed: ${error.message}`);
  }

  return json({ usersSynced, emailsSent, onboardingSent, visitsAwaitingRecords, viewsTrimmed, retention, sampleRoom: sampleRoom.status });
}

// --- Sync pass -------------------------------------------------------------

async function runSync(supabase: Service, emailById: Map<string, string>): Promise<number> {
  // Credentials live in a private schema (0047); this RPC returns the users who
  // hold a live token (already filtered to access_token not null).
  const { data: conns } = await supabase.rpc("mfb_conns_to_sync");

  const cutoff = Date.now() - SYNC_STALE_MS;
  let usersSynced = 0;
  for (const c of conns ?? []) {
    if (c.last_synced_at && new Date(c.last_synced_at).getTime() > cutoff) continue;
    try {
      const aircraft = await editableAircraft(supabase, c.user_id, emailById.get(c.user_id));
      const result = await syncUserHours(supabase, c.user_id, aircraft);
      // A failed refresh or partial write must remain eligible for the next run.
      if (!result || result.errors.length) continue;
      const { error } = await supabase.rpc("stamp_mfb_synced", { p_user_id: c.user_id });
      if (error) throw error;
      usersSynced += 1;
    } catch (e) {
      console.error(`[cron] sync failed for user ${c.user_id}: ${(e as Error).message}`);
    }
  }
  return usersSynced;
}

// --- Reminder pass ---------------------------------------------------------
//
// 09 §3.11 / 14-decisions.md D7. Due items come from the due engine (computeStatus),
// so the unconfirmed gate holds: an entry read by AI and not yet confirmed moves no
// reminder. Per user: an in-app notification per aircraft, at most one email digest
// and at most one push per local day, pushes held back in quiet hours (the next run
// outside them sends what is still pending). Every send is logged per channel in
// reminder_log; its unique key (0091) is the once-per-cycle rule.

type Loaded = { tail: string; input: MapInput; overrides: Map<string, LeadOverride> };
type Group = { aircraftId: string; tail: string; today: string; reminders: Reminder[]; visits: Map<string, string>; sent: SentRow[]; hoursPerDay: number | null };
/** M12.2: one aircraft's new-AD leads, for users who turned the line on. */
type AdGroup = NewAdGroup;

async function runReminders(supabase: Service, emailById: Map<string, string>): Promise<number> {
  const { data: profiles } = await supabase.from("profile").select("id, preferences, time_zone");
  const byAircraft = new Map<string, Promise<Loaded | null>>();
  // ADs the catalog first stored in the last days, read once per run and only if someone has the line on.
  let recent: Promise<CatalogAd[]> | null = null;
  const recentAds = () => (recent ??= loadRecentAds(supabase));
  let emailsSent = 0;
  for (const p of profiles ?? []) {
    try {
      const prefs = (p.preferences ?? {}) as Preferences;
      if (await withJobLease(supabase, `reminders:${p.id}`, () => remindUser(supabase, byAircraft, recentAds, p.id, emailById.get(p.id), prefs, p.time_zone ?? null))) emailsSent += 1;
    } catch (e) {
      console.error(`[cron] reminder failed for user ${p.id}: ${(e as Error).message}`);
    }
  }
  return emailsSent;
}

/** The engine's rows for one aircraft, read once per run and shared by every user who sees it. */
function loadAircraft(supabase: Service, cache: Map<string, Promise<Loaded | null>>, ac: Aircraft, userId: string): Promise<Loaded | null> {
  let p = cache.get(ac.id);
  if (!p) {
    p = (async () => {
      const [loaded, { data: mx }] = await Promise.all([
        loadDueInput(supabase, ac.id, userId),
        supabase.from("maintenance_item").select("id, remind_lead_days, remind_lead_hours").eq("aircraft_id", ac.id),
      ]);
      if (!loaded) return null;
      const overrides = new Map<string, LeadOverride>();
      for (const m of mx ?? []) overrides.set(`mx:${m.id}`, { days: m.remind_lead_days, hours: m.remind_lead_hours });
      for (const d of loaded.input.document ?? []) overrides.set(`doc:${d.id}`, { days: d.remind_lead_days ?? null });
      return { tail: ac.tail_number, input: loaded.input, overrides };
    })();
    cache.set(ac.id, p);
  }
  return p;
}

async function remindUser(
  supabase: Service,
  cache: Map<string, Promise<Loaded | null>>,
  recentAds: () => Promise<CatalogAd[]>,
  userId: string,
  email: string | undefined,
  prefs: Preferences,
  tz: string | null,
): Promise<boolean> {
  const alerts = resolveAlerts(prefs);
  const aircraft = await editableAircraft(supabase, userId, email, true);
  if (aircraft.length === 0) return false;

  const [{ data: logs, error: logsError }, { data: snoozes, error: snoozeError }] = await Promise.all([
    supabase.from("reminder_log").select("aircraft_id, item_key, due_signature, kind, channel, nth, sent_at").eq("user_id", userId),
    supabase.from("reminder_snooze").select("aircraft_id, item_key, due_signature, until_at").eq("user_id", userId),
  ]);
  if (logsError) throw logsError;
  if (snoozeError) throw snoozeError;
  // v1 keyed maintenance items 'maint:<id>' and sent its email and push together.
  const sent: (SentRow & { aircraft_id: string })[] = (logs ?? []).flatMap((l) =>
    l.item_key.startsWith("maint:")
      ? (["email", "push", "in_app"] as const).map((channel) => ({ ...l, item_key: `mx:${l.item_key.slice(6)}`, channel }))
      : [l],
  );

  const now = new Date();
  const today = todayIn(tz, now);
  const groups: Group[] = [];
  for (const ac of aircraft) {
    const loaded = await loadAircraft(supabase, cache, ac, userId);
    if (!loaded) continue;
    const snap = computeStatus(loaded.input, today);
    const mine = sent.filter((s) => s.aircraft_id === ac.id);
    const reminders = dueReminders(snap, alerts, {
      sent: mine,
      snoozes: (snoozes ?? []).filter((s) => s.aircraft_id === ac.id),
      now,
      leadOverride: loaded.overrides,
    });
    const visits = new Map(snap.visits.planned.filter((v) => v.id).map((v) => [v.id!, v.weekOf]));
    const hoursPerDay = snap.rate.basis !== "none" && snap.rate.hoursPerDay > 0 ? snap.rate.hoursPerDay : null;
    if (reminders.length) groups.push({ aircraftId: ac.id, tail: loaded.tail, today, reminders, visits, sent: mine, hoursPerDay });
  }
  // Optional and best effort: a failed read here never stops the due-item reminders below.
  const adGroups = await newAdGroupsFor(alerts.new_ads === true, async () => newAdGroups(supabase, aircraft, await recentAds(), now),
    (e) => console.error(`[cron] new ADs failed for user ${userId}: ${(e as Error)?.message ?? e}`));
  if (groups.length === 0 && adGroups.length === 0) return false;

  const pending = (channel: Channel) =>
    groups.map((g) => ({ ...g, reminders: pendingFor(g.reminders, channel, g.sent) })).filter((g) => g.reminders.length);
  const receipts = (channel: Channel, gs: Group[]) => gs.flatMap((g) => g.reminders.map((r) => ({
      user_id: userId, aircraft_id: g.aircraftId, item_key: r.itemKey, due_signature: r.dueSignature,
      kind: r.kind, channel, nth: r.nth, visit_id: r.visit?.id ?? null,
    })));
  const log = async (channel: Channel, gs: Group[]) => {
    const { error } = await supabase.from("reminder_log").insert(receipts(channel, gs));
    if (error) throw error;
  };
  const compose = (gs: Group[]) => gs.map((g) => composeAircraft({ id: g.aircraftId, tail: g.tail }, g.reminders, g.today, g.visits));

  // Inbox: every reminder lands there (08 §3.17), one notification per aircraft.
  const inbox = pending("in_app");
  if (inbox.length) {
    const rows = compose(inbox).map((c, i) => ({
      user_id: userId, aircraft_id: inbox[i].aircraftId, kind: c.kind, title: c.title.slice(0, 140), body: c.body.slice(0, 600),
      deep_link: c.deepLink, actions: c.actions, payload: c.payload,
    }));
    const { error } = await supabase.rpc("commit_reminder_inbox", { p_notifications: rows, p_receipts: receipts("in_app", inbox) });
    if (error) throw error;
  }
  // notify_due stays the master switch for email and push, as in v1.
  const open = openChannels(alerts, sent, { tz, now, notifyDue: prefs.notify_due === true, hasEmail: !!email });
  // New-AD leads not yet sent on each channel, and their once-per-AD receipts (0151: kind 'new_ad').
  const adPlan = planNewAds({ enabled: alerts.new_ads === true, groups: adGroups, sent, emailOpen: open.includes("email") });
  const adInbox = adPlan.inbox;
  if (adInbox.length) {
    const rows = adInbox.map((g) => {
      const c = composeNewAds({ id: g.aircraftId, tail: g.tail }, g.leads);
      return { user_id: userId, aircraft_id: g.aircraftId, kind: c.kind, title: c.title.slice(0, 140), body: c.body.slice(0, 600), deep_link: c.deepLink, actions: c.actions, payload: c.payload };
    });
    const { error } = await supabase.rpc("commit_reminder_inbox", { p_notifications: rows, p_receipts: newAdReceipts(userId, "in_app", adInbox) });
    // A database without 0151 refuses the kind; the reminders above still went out.
    if (error) console.error(`[cron] new-AD inbox failed for user ${userId}: ${error.message}`);
  }

  let emailed = false;
  const mail = open.includes("email") ? pending("email") : [];
  const adMail = adPlan.email;
  if (email && (mail.length || adMail.length)) {
    const composed = compose(mail);
    const due = mail.map((g, i) => ({
      aircraftId: g.aircraftId,
      title: composed[i].title,
      verdict: reminderVerdict(g.reminders, g.today, g.hoursPerDay),
      lines: g.reminders.length === 1 ? [composed[i].body] : g.reminders.map((r) => phrase(r, g.today)),
    }));
    const ads = adMail.map((g) => ({ aircraftId: g.aircraftId, tail: g.tail, lines: g.leads.map((l) => newAdLine(l, g.tail)) }));
    emailed = await sendEmail({
      to: email,
      subject: digestSubject(due, ads, mail.map((g) => g.tail)),
      html: digestHtml(due, ads),
      idempotencyKey: createHash("sha256")
        .update(`${userId}:${[
          ...mail.flatMap((g) => g.reminders.map((r) => `${r.itemKey}|${r.dueSignature}|${r.kind}|${r.nth}`)),
          ...adMail.flatMap((g) => g.leads.map((l) => `${g.aircraftId}|${l.itemKey}`)),
        ].sort().join(",")}`)
        .digest("hex"),
    });
    // Not logged when delivery failed, so the next run tries again.
    if (emailed && mail.length) await log("email", mail);
    if (emailed && adMail.length) {
      const { error } = await supabase.from("reminder_log").insert(newAdReceipts(userId, "email", adMail));
      if (error) console.error(`[cron] new-AD receipts failed for user ${userId}: ${error.message}`);
    }
  }

  if (open.includes("push")) {
    const toPush = pending("push");
    if (toPush.length) await pushReminder(supabase, userId, toPush, compose(toPush), log);
  }
  return emailed;
}

// --- Push pass -------------------------------------------------------------
//
// The same reminders on the lock screen, at most once a day (D7). Logged only when a
// device took it, so a user with no device yet, or a push service that failed, gets
// the pending reminders on a later run instead of losing them.

/** Best-effort: a failed push never fails the reminder run. */
async function pushReminder(
  supabase: Service,
  userId: string,
  groups: Group[],
  composed: Composed[],
  log: (channel: Channel, gs: Group[]) => Promise<void>,
): Promise<void> {
  const alert = composePush(composed);
  if (!alert) return;
  try {
    const { data } = await supabase.from("device_token").select("token, platform").eq("user_id", userId);
    const devices = data ?? [];
    if (devices.length === 0) return;

    const result = await sendToDevices(devices, alert);
    if (result.error) console.error(`[cron] push for user ${userId}: ${result.error}`);
    // A device that was deleted, restored, or reinstalled hands back a token
    // its push service will never accept again. Drop it or retry every night.
    if (result.dead.length) await supabase.from("device_token").delete().in("token", result.dead);
    if (result.sent > 0) await log("push", groups);
  } catch (e) {
    console.error(`[cron] push failed for user ${userId}: ${(e as Error).message}`);
  }
}

// --- Shared helpers --------------------------------------------------------

/** userId → email, from Supabase Auth (admin). ponytail: pages of 1000; the
 *  loop covers larger user bases without change. */
async function loadUserEmails(supabase: Service): Promise<Map<string, string>> {
  // Read from profile (kept in sync with auth.users by triggers) rather than the
  // GoTrue admin API — the secret key grants DB access but not admin.listUsers.
  const map = new Map<string, string>();
  const { data } = await supabase.from("profile").select("id, email");
  for (const p of data ?? []) if (p.email) map.set(p.id, p.email);
  return map;
}

// --- New ADs (M12.2) -------------------------------------------------------

const RECENT_AD_LIMIT = 500;

/** ADs the catalog first stored within the window (0151 first_seen_at). Empty, not fatal, before 0151. */
async function loadRecentAds(supabase: Service): Promise<CatalogAd[]> {
  const since = new Date(Date.now() - NEW_AD_WINDOW_DAYS * 86_400_000).toISOString();
  const { data, error } = await supabase.from("ad_catalog")
    .select("ad_number, title, effective_date, makes, models, first_seen_at").gte("first_seen_at", since)
    .order("first_seen_at", { ascending: false }).limit(RECENT_AD_LIMIT);
  if (error) {
    console.error(`[cron] recent ADs: ${error.message}`);
    return [];
  }
  // Newest first, so a backfill larger than the limit drops the oldest, never the newest. Say so when it happens.
  if ((data ?? []).length >= RECENT_AD_LIMIT) console.warn(`[cron] recent ADs: ${RECENT_AD_LIMIT} rows, the limit; older new ADs in the window were not read`);
  return data ?? [];
}

/** Per aircraft, the new ADs naming its airframe, installed engine or propeller model and not already on its AD list. */
async function newAdGroups(supabase: Service, aircraft: Aircraft[], ads: CatalogAd[], now: Date): Promise<AdGroup[]> {
  if (ads.length === 0 || aircraft.length === 0) return [];
  const ids = aircraft.map((a) => a.id);
  const [{ data: rows, error: e1 }, { data: comps, error: e2 }, { data: tracked, error: e3 }] = await Promise.all([
    supabase.from("aircraft").select("id, make, model").in("id", ids),
    supabase.from("component").select("aircraft_id, component_kind, category, make, model, is_installed").in("aircraft_id", ids),
    supabase.from("ad_compliance").select("aircraft_id, reference").in("aircraft_id", ids),
  ]);
  if (e1 || e2 || e3) throw e1 ?? e2 ?? e3;
  const out: AdGroup[] = [];
  for (const ac of aircraft) {
    const row = (rows ?? []).find((r) => r.id === ac.id);
    if (!row) continue;
    const targets = aircraftTargets(row, (comps ?? []).filter((c) => c.aircraft_id === ac.id));
    const leads = newAdLeads(ads, targets, { now, tracked: (tracked ?? []).filter((t) => t.aircraft_id === ac.id).map((t) => t.reference) });
    if (leads.length) out.push({ aircraftId: ac.id, tail: ac.tail_number, leads });
  }
  return out;
}

// --- Utilities -------------------------------------------------------------
