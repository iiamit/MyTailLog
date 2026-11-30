import { v2Share, type SyncProtocolDay } from "@/lib/syncProtocolCount";

// REL-06: distinct users per day on sync v1 (the Capacitor app) and sync v2 (the native apps), from 0215. The dated
// Capacitor sunset (05 §29.4) is set against these counts. Pure, so it renders in a test without a database.

export function SyncProtocols({ days }: { days: SyncProtocolDay[] }) {
  return (
    <section className="panel mb-8 p-4" aria-labelledby="sync-protocols">
      <h2 id="sync-protocols" className="font-semibold">Phone sync: old app and new app</h2>
      <p className="mb-3 text-xs text-faint">
        Distinct accounts that synced each day (UTC): v1 is the previous app, v2 the native iOS and Android apps. Counted on our
        server from account ids only, with no device identifiers.
      </p>
      {days.length === 0 ? (
        <p className="text-sm text-dim">No phone has synced since counting started.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-faint">
              <tr>{["Day (UTC)", "v1 users", "v2 users", "v2 share"].map((h) => <th key={h} className="py-1 pr-4 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody className="readout">
              {days.map((r) => (
                <tr key={r.day} className="border-t border-line">
                  <td className="py-1.5 pr-4">{r.day}</td>
                  <td className="pr-4">{r.v1_users}</td>
                  <td className="pr-4">{r.v2_users}</td>
                  <td className="pr-4">{v2Share(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
