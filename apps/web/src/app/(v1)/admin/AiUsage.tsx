import type { AdminSharedAiDay } from "@/lib/database.types";

const usd = (value: number) => value > 0 && value < 0.01 ? "<$0.01" : `$${value.toFixed(2)}`;

export function AiUsage({ days, rollingSpend, ceiling, launch }: {
  days: AdminSharedAiDay[] | null;
  rollingSpend: number | null;
  ceiling: number;
  launch: boolean;
}) {
  const latest = days?.reduce<string | null>((last, day) =>
    day.last_call_at && (!last || Date.parse(day.last_call_at) > Date.parse(last)) ? day.last_call_at : last, null);
  return (
    <div className="mt-4">
      <h3 className="font-semibold">Daily shared AI usage</h3>
      <p className="mt-1 text-sm readout tabular-nums">
        Rolling 24-hour budget: {rollingSpend === null ? "unavailable" : usd(rollingSpend)}
        {ceiling > 0 ? ` / ${usd(ceiling)}` : " · no global limit"}
        {launch && " (launch limit in force)"}.
      </p>
      <p className="mt-1 text-xs text-faint">
        The budget includes in-flight reservations. Daily totals below count completed model calls on platform keys,
        including calls with no charge. One page can use several calls. Costs are recorded estimates, not provider invoices.
      </p>
      {days === null ? (
        <p role="status" className="mt-3 text-sm text-dim">Usage totals are unavailable. Refresh the page to try again.</p>
      ) : (
        <>
          {latest && <p className="mt-2 text-xs text-faint">Last recorded call: <time dateTime={latest}>{latest.slice(0, 16).replace("T", " ")} UTC</time>.</p>}
          <div role="region" aria-labelledby="ai-usage-caption" tabIndex={0}
            className="mt-3 max-h-96 overflow-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <table className="w-full border-separate border-spacing-0 whitespace-nowrap text-sm">
              <caption id="ai-usage-caption" className="sr-only">Shared AI model calls and recorded cost by UTC day, last 14 days</caption>
              <thead className="sticky top-0 z-10 bg-panel text-left text-xs text-faint">
                <tr>{["Day (UTC)", "Model calls", "Users", "Recorded cost"].map((label, i) =>
                  <th key={label} scope="col" className={`py-2 pr-2 sm:pr-4 font-medium ${i ? "text-right" : ""}`}>{label}</th>)}</tr>
              </thead>
              <tbody className="readout tabular-nums">
                {days.map((day) => (
                  <tr key={day.day}>
                    <th scope="row" className="sticky left-0 border-t border-line bg-panel py-2 pr-2 sm:pr-4 text-left font-normal"><time dateTime={day.day}>{day.day}</time></th>
                    <td className="border-t border-line py-2 pr-2 sm:pr-4 text-right">{Number(day.calls).toLocaleString("en-US")}</td>
                    <td className="border-t border-line py-2 pr-2 sm:pr-4 text-right">{Number(day.users).toLocaleString("en-US")}</td>
                    <td className="border-t border-line py-2 pr-2 sm:pr-4 text-right">{usd(Number(day.cost_usd))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {days.every((day) => Number(day.calls) === 0) && <p className="mt-2 text-xs text-faint">No shared-key model calls recorded in the last 14 days.</p>}
        </>
      )}
    </div>
  );
}
