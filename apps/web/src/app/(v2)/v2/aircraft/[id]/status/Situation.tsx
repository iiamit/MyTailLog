import Link from "next/link";
import { fmtDate, type DueItem, type StatusBody } from "@/lib/due/engine";
import type { MapInput } from "@/lib/mapModel";
import { createClient } from "@/lib/supabase/server";
import { computeTimeChecks, type TimeCheckInput } from "@/lib/timeCheck";
import { staleWBChanges, type EquipChange } from "@/lib/weightBalance";
import { BOOK } from "@/lib/v2/status";
import { annualVisitParam, entriesThatMoved, openGaps, panelClears, situationMenu, type Override } from "@/lib/v2/situation";
import { CiteLink } from "@/ui/SourceView";
import { Button, buttonClass } from "@/ui/Button";
import { MenuDisclosure } from "@/ui/MenuDisclosure";
import { ConfirmSubmit } from "@/ui/Form";
import { setSituationOverride, setVisitStatus } from "./actions";

/**
 * The board head's More menu for the owner's overrides (14 D4, W-STATUS-01 Interactions): a disclosure of plain
 * buttons, each a form, so it works without script and every choice is one Tab and Enter away. Escape or a click
 * outside closes it. Owner only.
 */
export function SituationMenu({ aircraftId, override, items }: { aircraftId: string; override: Override; items: ReturnType<typeof situationMenu> }) {
  if (!items.length) return null;
  return (
    <MenuDisclosure
      data-situation-menu=""
      className="relative"
      summary={
        <summary className="state-layer inline-flex min-h-11 cursor-pointer list-none items-center rounded-control border border-on-board-2 px-3 text-[14px] font-semibold text-on-board [&::-webkit-details-marker]:hidden">
          More<span className="sr-only">: {override === "in_shop" ? "in the shop" : override === "preparing_sale" ? "preparing a sale" : "situation"}</span>
        </summary>
      }
    >
      <div className="absolute right-0 z-20 mt-1 grid min-w-[240px] gap-0.5 rounded-leaf bg-leaf p-1 text-ink shadow-leaf">
        {items.map((m) => (
          <form key={m.label} action={setSituationOverride.bind(null, aircraftId)}>
            <input type="hidden" name="situation" value={m.value ?? "none"} />
            <button type="submit" className="state-layer flex min-h-11 w-full items-center rounded-control px-3 text-left text-body">
              {m.label}
            </button>
          </form>
        ))}
      </div>
    </MenuDisclosure>
  );
}

/** One leaf on the right for a W-STATUS-02 situation. */
function Panel({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section
      data-situation-panel={id}
      aria-labelledby={`situation-${id}`}
      className="flex min-w-0 flex-col gap-4 overflow-auto rounded-leaf bg-leaf px-7 pt-[22px] pb-5 text-ink shadow-leaf"
    >
      <h2 id={`situation-${id}`} className="text-heading">
        {title}
      </h2>
      {children}
    </section>
  );
}

export type LoadedStatus = { snap: StatusBody; input: MapInput };

const linkCls = "font-semibold text-board-ink underline decoration-dotted";

/**
 * The right leaf of each situation (04 W-STATUS-02): in the shop, preparing a sale, annual month, all clear. Viewers
 * see the situation and its facts but no override, booking or closing controls (08 C-HOME-01).
 */
export function SituationLeaf({ s, a, aircraftId, canEdit, isOwner }: { s: LoadedStatus; a: string; aircraftId: string; canEdit: boolean; isOwner: boolean }) {
  const { snap, input } = s;
  const open = (input.squawk ?? []).filter((q) => q.status === "open");
  const override = input.aircraft.situation_override ?? null;
  const squawks = (send: boolean) => (
    <div>
      <h3 className="text-section">Open squawks</h3>
      {open.length ? (
        <ul className="mt-2 divide-y divide-rule border-y border-rule">
          {open.slice(0, 5).map((q) => (
            <li key={q.id} className="flex items-center justify-between gap-3 py-2 text-body">
              <span className="min-w-0">
                {q.description}
                {q.severity === "high" ? <span className="ml-2 text-small font-bold">Ground</span> : null}
              </span>
              {send && canEdit && (
                <Link href={`${a}/maintenance/squawks?squawk=${encodeURIComponent(q.id)}&panel=send`} className={`shrink-0 ${buttonClass("quiet", "s")}`}>
                  Send to mechanic
                </Link>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-body text-ink-2">None open.</p>
      )}
      <Link href={`${a}/maintenance/squawks`} className={`mt-2 inline-block text-small ${linkCls}`}>
        See them
      </Link>
    </div>
  );
  const clear = (label: string) =>
    isOwner && panelClears(override, snap.situation) ? (
      <form action={setSituationOverride.bind(null, aircraftId)}>
        <input type="hidden" name="situation" value="none" />
        <button type="submit" className={`min-h-11 text-small ${linkCls}`}>
          {label}
        </button>
      </form>
    ) : null;

  if (snap.situation === "in_shop") {
    const v = snap.visits.planned.find((x) => x.status === "in_shop");
    return (
      <Panel id="in_shop" title="While it's in the shop">
        {squawks(true)}
        <div>
          <h3 className="text-section">When the work is signed</h3>
          <p className="mt-1 text-body text-ink-2">Add the pages the shop signed. Nothing counts until you confirm them.</p>
          {canEdit && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="primary" href={`${a}/logbooks/add`}>Add pages</Button>
              <Button href={`${a}/logbooks/entries/new`}>Write an entry</Button>
            </div>
          )}
        </div>
        {v && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="text-small text-ink-2">
              In the shop for the week of {fmtDate(v.weekOf)}.{" "}
              <Link href={`${a}/status?visit=${encodeURIComponent(v.id ?? "")}`} className={linkCls}>
                Open the visit
              </Link>
            </p>
            {canEdit && v.id && (
              <form action={setVisitStatus.bind(null, aircraftId, v.id, "done", v.updatedAt ?? "", "status")}>
                <ConfirmSubmit
                  label="Close this visit"
                  size="m"
                  variant="secondary"
                  danger={false}
                  question="Close this visit? Items not marked done go back to the suggestions."
                />
              </form>
            )}
          </div>
        )}
        {clear("Not in the shop any more")}
      </Panel>
    );
  }

  if (snap.situation === "preparing_sale") {
    const waiting = snap.counts.pagesToReview;
    const gaps = openGaps(input.logbook_gap);
    return (
      <Panel id="preparing_sale" title="Before a buyer looks">
        <ul className="divide-y divide-rule border-y border-rule">
          <li className="flex justify-between gap-3 py-2 text-body">
            <span>{waiting === 0 ? "No pages waiting for review" : waiting === 1 ? "1 page waiting for review" : `${waiting} pages waiting for review`}</span>
            {waiting > 0 && canEdit && <Link href={`${a}/logbooks/review`} className={linkCls}>Review</Link>}
          </li>
          <li className="flex justify-between gap-3 py-2 text-body">
            <span>{gaps.count === 0 ? "No logbook gaps without a status" : gaps.count === 1 ? "1 logbook gap without a status" : `${gaps.count} logbook gaps without a status`}</span>
            <Link href={`${a}/logbooks/map`} className={linkCls}>On the map</Link>
          </li>
          <SaleChecks aircraftId={aircraftId} a={a} input={input} />
          <li className="flex justify-between gap-3 py-2 text-body">
            <span>Documents</span>
            <Link href={`${a}/documents`} className={linkCls}>Open</Link>
          </li>
        </ul>
        {isOwner && (
          <div>
            <Button variant="primary" href={`${a}/share/dossier`}>Open the dossier</Button>
          </div>
        )}
        {clear("Not selling any more")}
      </Panel>
    );
  }

  if (snap.situation === "annual_month") {
    const annual = snap.items.find((i) => i.kind === "annual") as DueItem | undefined;
    // The suggested visit the annual rides in, if the engine bundled one (W-STATUS-02 "Book this visit").
    const annualVisit = annualVisitParam(snap, annual?.key);
    const { longest } = openGaps(input.logbook_gap);
    return (
      <Panel id="annual_month" title="Getting ready for the annual">
        {annual?.lastDone?.date && (
          <p className="text-body">
            {annual.lastDone.signer ? `${annual.lastDone.signer} signed last year's on ${fmtDate(annual.lastDone.date)}.` : `Last year's was signed on ${fmtDate(annual.lastDone.date)}.`}
          </p>
        )}
        <p className="text-body text-ink-2">Booking the visit adds it to the map as a planned stop, and reminders follow it.</p>
        {squawks(false)}
        {longest && (
          <div>
            <h3 className="text-section">Your IA may ask about the gap</h3>
            <p className="mt-1 text-body text-ink-2">
              No {(BOOK[input.logbook?.find((b) => b.id === longest.logbook_id)?.type ?? "other"] ?? "logbook").toLowerCase()} pages from {fmtDate(longest.from_date)} to {fmtDate(longest.to_date)}.
            </p>
            <Link href={`${a}/logbooks/map?gap=${encodeURIComponent(longest.id)}`} className={`mt-2 inline-block text-small ${linkCls}`}>
              Show on the map
            </Link>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {canEdit && annualVisit && (
            <Button variant="primary" href={`${a}/status?visit=${encodeURIComponent(annualVisit)}&panel=book`}>
              Book this visit
            </Button>
          )}
          {canEdit && <Button variant={annualVisit ? "secondary" : "primary"} href={`${a}/maintenance/annual`}>Prepare the annual</Button>}
          {isOwner && <Button href={`${a}/share?audience=ia`}>Share with your IA</Button>}
        </div>
      </Panel>
    );
  }

  if (snap.situation === "all_clear") {
    const moved = entriesThatMoved(snap.items, snap.today);
    const month = new Date(`${snap.today}T00:00:00Z`).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
    return (
      <Panel id="all_clear" title={`What ${month}'s entries moved`}>
        {moved.length ? (
          <ul className="divide-y divide-rule border-y border-rule">
            {moved.map((m) => (
              <li key={m.itemKey} className="py-2 text-body">
                {m.label}, {fmtDate(m.doneDate)}
                {m.nextDue ? <span className="text-ink-2"> · next due {fmtDate(m.nextDue)}</span> : null}{" "}
                <CiteLink
                  href={`${a}/logbooks/entries/${m.entryId}`}
                  aria-label={`The entry for ${m.label}, ${fmtDate(m.doneDate)}`}
                  className="text-caption text-board-ink underline decoration-dotted underline-offset-[3px]"
                >
                  {m.pageLabel ?? "Entry"}
                </CiteLink>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-body text-ink-2">No entries in the last 30 days moved a date.</p>
        )}
        <p className="text-small text-ink-3">Counted from entries you confirmed.</p>
      </Panel>
    );
  }
  return null;
}

const row = "flex justify-between gap-3 py-2 text-body";

/**
 * Preparing a sale's written-versus-calculated and W&B rows (W-STATUS-02), with counts. They need reads the Status
 * snapshot does not make, so only this panel makes them; if a read fails the row keeps its link without a count.
 */
async function SaleChecks({ aircraftId, a, input }: { aircraftId: string; a: string; input: MapInput }) {
  const db = await createClient();
  const [wb, components, stated, dismissals] = await Promise.all([
    db.from("weight_balance").select("revision_date").eq("aircraft_id", aircraftId).order("revision_date", { ascending: false }).limit(1),
    db.from("component").select("name, install_date, removal_date").eq("aircraft_id", aircraftId),
    db.from("log_entry").select("id, stated_times").eq("aircraft_id", aircraftId).not("stated_times", "is", null),
    db.from("time_check_dismissal").select("component, log_entry_id, written_value, calculated_value").eq("aircraft_id", aircraftId),
  ]);
  let apart: number | null = null;
  if (!stated.error && !dismissals.error) {
    const statedById = new Map((stated.data ?? []).map((e) => [e.id, e.stated_times]));
    apart = computeTimeChecks({
      maintenance_item: input.maintenance_item ?? [],
      item_completion: input.item_completion ?? [],
      log_entry: (input.log_entry ?? []).map((e) => ({ ...e, stated_times: statedById.get(e.id) ?? null })),
      logbook: input.logbook ?? [],
      page: input.page ?? [],
      meter_reset: input.meter_reset ?? [],
      time_check_dismissal: dismissals.data ?? [],
    } as TimeCheckInput).filter((c) => c.result === "apart" && !c.dismissed).length;
  }
  let wbLine = "Weight and balance";
  if (!wb.error && !components.error) {
    const latest = wb.data?.[0]?.revision_date ?? null;
    const changes: EquipChange[] = [];
    for (const c of components.data ?? []) {
      if (c.install_date) changes.push({ name: c.name, date: c.install_date, kind: "install" });
      if (c.removal_date) changes.push({ name: c.name, date: c.removal_date, kind: "removal" });
    }
    wbLine = !latest ? "No weight and balance on file" : staleWBChanges(latest, changes).length ? "Weight and balance may be stale" : "Weight and balance is current";
  }
  return (
    <>
      <li className={row}>
        <span>
          {apart === null ? "Written and calculated times" : apart === 0 ? "Written and calculated times agree" : apart === 1 ? "1 place where written and calculated times disagree" : `${apart} places where written and calculated times disagree`}
        </span>
        <Link href={`${a}/hours`} className={linkCls}>Check them</Link>
      </li>
      <li className={row}>
        <span>{wbLine}</span>
        <Link href={`${a}/weight-balance`} className={linkCls}>Check it</Link>
      </li>
    </>
  );
}
