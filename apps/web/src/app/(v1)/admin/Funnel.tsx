import type { AdminActivationCohort, AdminOnboardingStageOutcome, AdminRoomFunnel, AdminSignupsByLanding } from "@/lib/database.types";

// GRO-04: the activation funnel on the admin page, from first-party rows only (0196, 0197): no page-view tracking and
// no scripts. Pure, so it renders in a test without a database.

/** "12 (40%)": the count, then its share of `of` (blank share when the base is 0). */
export function share(n: number, of: number): string {
  return of > 0 ? `${n} (${Math.round((n / of) * 100)}%)` : `${n}`;
}

const STAGE_LABEL: Record<string, string> = {
  aircraft: "Add an aircraft",
  logbooks: "First logbook page",
  extract: "Read uploaded pages",
  review: "Review entries",
  success: "First entry confirmed",
  reminders_off: "Status ready, reminders off",
  annual_handoff: "Annual within 60 days",
};

const th = "py-1 pr-4 font-medium";
const Table = ({ head, children }: { head: string[]; children: React.ReactNode }) => (
  <div className="overflow-x-auto">
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-faint">
        <tr>{head.map((h) => <th key={h} className={th}>{h}</th>)}</tr>
      </thead>
      <tbody className="readout">{children}</tbody>
    </table>
  </div>
);

export function ActivationFunnel({
  cohorts,
  landings,
  rooms,
  stages,
}: {
  cohorts: AdminActivationCohort[];
  landings: AdminSignupsByLanding[];
  rooms: AdminRoomFunnel | null;
  stages: AdminOnboardingStageOutcome[];
}) {
  const estimated = cohorts.some((c) => c.estimated > 0);
  return (
    <>
      <section className="panel mb-8 p-4" aria-labelledby="cohorts">
        <h2 id="cohorts" className="font-semibold">Weekly cohorts: time to Status ready</h2>
        <p className="mb-3 text-xs text-faint">
          Accounts by sign-up week, and how many had an aircraft reach Status ready within 1 hour, 24 hours and 7 days of signing up.
          {estimated && " Aircraft that were ready before status_ready_at was recorded use an estimate from their records."}
        </p>
        {cohorts.length ? (
          <Table head={["Week of", "Signed up", "Within 1 h", "Within 24 h", "Within 7 d", "Ever"]}>
            {cohorts.map((c) => (
              <tr key={c.week} className="border-t border-line">
                <td className="py-1.5 pr-4">{c.week}</td>
                <td className="pr-4">{c.signed_up}</td>
                <td className="pr-4">{share(c.ready_1h, c.signed_up)}</td>
                <td className="pr-4">{share(c.ready_24h, c.signed_up)}</td>
                <td className="pr-4">{share(c.ready_7d, c.signed_up)}</td>
                <td className="pr-4">{share(c.ready_ever, c.signed_up)}</td>
              </tr>
            ))}
          </Table>
        ) : <p className="text-sm text-dim">No sign-ups yet.</p>}
      </section>

      {landings.length > 0 && (
        <section className="panel mb-8 p-4" aria-labelledby="landings">
          <h2 id="landings" className="font-semibold">Sign-ups by landing page</h2>
          <p className="mb-3 text-xs text-faint">The first page a new visitor landed on (first-party cookie, grouped by its first path segment).</p>
          <Table head={["Landing", "Signed up", "Ready within 24 h", "Ready ever", "Last 7 d"]}>
            {landings.map((l) => (
              <tr key={l.landing} className="border-t border-line">
                <td className="py-1.5 pr-4">{l.landing}</td>
                <td className="pr-4">{l.signed_up}</td>
                <td className="pr-4">{share(l.ready_24h, l.signed_up)}</td>
                <td className="pr-4">{share(l.ready_ever, l.signed_up)}</td>
                <td className="pr-4">{l.last_7d}</td>
              </tr>
            ))}
          </Table>
        </section>
      )}

      {rooms && (
        <section className="panel mb-8 p-4" aria-labelledby="rooms">
          <h2 id="rooms" className="font-semibold">Record rooms</h2>
          <p className="mb-3 text-xs text-faint">Rooms owners made, rooms someone opened, and accounts that signed up from a room link (<code>ref=record-room*</code>).</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {([
              ["Rooms created", rooms.rooms_created, rooms.rooms_created_30d],
              ["Rooms viewed", rooms.rooms_viewed, rooms.rooms_viewed_30d],
              ["Room sign-ups", rooms.room_signups, rooms.room_signups_30d],
              ["Mechanic-link sign-ups", rooms.mechanic_link_signups, null],
            ] as const).map(([label, n, last30]) => (
              <div key={label}>
                <div className="readout text-xl font-bold">{n.toLocaleString()}</div>
                <div className="text-xs text-faint">{label}{last30 !== null ? ` · ${last30} in 30 d` : ""}</div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-faint">{rooms.room_visitors_30d} room visitors in the last 30 days (one per browser session).</p>
        </section>
      )}

      {stages.length > 0 && (
        <section className="panel mb-8 p-4" aria-labelledby="stages">
          <h2 id="stages" className="font-semibold">Onboarding emails: stage to next milestone</h2>
          <p className="mb-3 text-xs text-faint">Each sent stage, and how many of those accounts reached the stage&apos;s next milestone afterwards.</p>
          <Table head={["Stage", "Sent", "Reached next", "Next milestone", "Last sent"]}>
            {stages.map((s) => (
              <tr key={s.stage} className="border-t border-line">
                <td className="py-1.5 pr-4">{STAGE_LABEL[s.stage] ?? s.stage}</td>
                <td className="pr-4">{s.sent}</td>
                <td className="pr-4">{share(s.reached_next, s.sent)}</td>
                <td className="pr-4 text-dim">{s.next_milestone}</td>
                <td className="pr-4 text-faint">{s.last_sent_at?.slice(0, 10) ?? "—"}</td>
              </tr>
            ))}
          </Table>
        </section>
      )}
    </>
  );
}
