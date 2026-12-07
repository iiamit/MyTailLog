import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient, getUser } from "@/lib/supabase/server";
import { getAircraftShellContext } from "@/lib/aircraftContext";
import { fmtDate } from "@/lib/due/engine";
import { dueSnapshot } from "@/lib/due/load";
import { aircraftTail } from "@/lib/v2/landing";
import { fmtMeter, lanesFor, parseFilter, ratePhrase } from "@/lib/v2/status";
import { Board, BoardHead, Leaf, Leaves, SourceMat, Spine } from "@/ui/Board";
import { Button } from "@/ui/Button";
import { StatusSpread } from "@/ui/StatusSpread";
import { Verdict } from "@/ui/Verdict";
import { capLabel, findVisit, monD, visitLines, visitNotices, visitParam, visitRowNotes, visitTitle } from "@/lib/v2/visits";
import { Notice } from "@/ui/Form";
import { entryBox, type Box } from "@/lib/v2/books";
import { pagesIn, usesSetupLayout, whatWeKnow } from "@/lib/v2/setupStatus";
import { moveVisitTo, seedStandardFromStatus, setVisitStatus } from "./actions";
import { VisitPanel, type VisitContext } from "./VisitPanel";
import { SituationLeaf, SituationMenu } from "./Situation";
import { situationMenu, situationPanel } from "@/lib/v2/situation";

import { FirstPageGuide } from "@/ui/FirstPageGuide";
import type { FirstPageGuide as Guide } from "@/lib/firstPageGuide";
import { loadFirstPageGuide } from "@/lib/loadFirstPageGuide";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: `What's due · ${await aircraftTail(id)}` };
}

/**
 * W-STATUS-01 What's due, and the W-STATUS-02 situations: the same anatomy with the situation's right leaf
 * (Situation.tsx) and the owner's More menu for "in the shop" and "selling" (14 D4). A new
 * aircraft with nothing confirmed yet gets W-SETUP-02's layout: the same verdict, line and table, with "What we know"
 * and the routes into the logbooks on the right (lib/v2/setupStatus).
 */
export default async function StatusPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ filter?: string; visit?: string; panel?: string; booked?: string; err?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const filter = parseFilter(sp.filter);
  const supabase = await createClient();
  const [context, { data: auth }] = await Promise.all([getAircraftShellContext(supabase, id), getUser()]);
  if (!context || !auth.user) notFound();
  const a = `/aircraft/${id}`;

  const due = await dueSnapshot(id, auth.user.id).catch(() => undefined);
  const loaded = due === undefined ? undefined : (due?.loaded ?? null);
  const head = (actions?: React.ReactNode) => (
    <>
      <BoardHead
        title="Status"
        subTabs={[
          { label: "What's due", href: `${a}/status`, current: true },
          { label: "Plan ahead", href: `${a}/status/plan` },
        ]}
        actions={actions}
      />
      <Spine
        tail={context.reg}
        context="The next twelve months"
        href={`${a}/logbooks/map`}
        model={due ? due.model() : null}
        window={due ? { from: due.snap.today, to: due.snap.lineAhead.to } : null}
        windowDescription="the next twelve months bracketed"
      />
    </>
  );

  // S-ERR: never a stale or partial verdict.
  if (loaded === undefined) {
    return (
      <Board section="status">
        {head()}
        <Leaves>
          <Leaf label="What's due">
            <p className="mb-3 text-lede text-ink-2">Tracked status could not be loaded. Nothing is assessed until it loads.</p>
            <Button variant="quiet" href={`${a}/status`}>
              Try again
            </Button>
          </Leaf>
          <SourceMat />
        </Leaves>
      </Board>
    );
  }
  if (!loaded) notFound();

  const snap = due!.snap;
  const tach = snap.meters.tach;
  const readout = tach.face != null && tach.asOf ? `Tach ${fmtMeter(tach.face)}, read ${fmtDate(tach.asOf)}` : null;
  const actions = (
    <>
      {readout && <span>{readout}</span>}
      {context.canEdit && (
        <Button variant="on-board" href={`${a}/hours?panel=reading`}>
          Log a flight
        </Button>
      )}
      <SituationMenu
        aircraftId={id}
        override={loaded.input.aircraft.situation_override ?? null}
        items={situationMenu(loaded.input.aircraft.situation_override ?? null, snap.situation, context.reg, { isOwner: context.isOwner })}
      />
    </>
  );

  const lanes = lanesFor(
    (loaded.input.logbook ?? []).map((b) => b.type),
    snap.lineAhead.rings.map((r) => r.line),
  );
  const rate = ratePhrase(snap.rate);
  const waiting = snap.counts.pagesToReview;
  const notifyOn = loaded.preferences?.notify_due === true; // same rule as the reminder cron: off unless switched on

  const foot = (
    <div className="mt-5 space-y-2 text-small text-ink-3">
      <p>
        Counted from entries you confirmed. Pages waiting for review do not move any date.{" "}
        {rate ? `Hours become dates at ${rate}.` : "No recent flying, so hours are not turned into dates."}
        {waiting > 0 && (
          <>
            {" "}
            {waiting === 1 ? "1 page is" : `${waiting} pages are`} waiting for review.{" "}
            {context.canEdit && (
              <Link href={`${a}/logbooks/review`} className="font-semibold text-board-ink underline decoration-dotted">
                Review {waiting === 1 ? "1 page" : `${waiting} pages`}
              </Link>
            )}
          </>
        )}
      </p>
      <p>
        {notifyOn ? "Reminders: email and phone before each item, at your lead times." : "Reminders are off."}{" "}
        {context.isOwner && (
          <Link href="/account/settings#reminders" className="font-semibold text-board-ink underline decoration-dotted">
            {notifyOn ? "Change lead times" : "Turn them on"}
          </Link>
        )}
      </p>
    </div>
  );

  // Visits (C-PLAN-02, C-PLAN-03): caps on the line ahead, notices below the verdict, the VisitPanel on the right.
  const byKey = new Map(snap.items.map((i) => [i.key, i]));
  const allVisits = [...snap.visits.planned, ...snap.visits.suggested];
  const caps = allVisits.map((v) => {
    const n = snap.visits.suggested.indexOf(v) + 1;
    const label = capLabel(v, n);
    const names = v.items.map((i) => byKey.get(i.key)?.label ?? "a squawk").join(", ");
    return {
      key: visitParam(v),
      date: v.visitDate ?? v.weekOf,
      lines: visitLines(v, (k) => byKey.get(k)?.line, lanes),
      kind: v.status as "suggested" | "planned" | "in_shop" | "awaiting_records",
      label,
      name: `${visitTitle(v)}. ${v.status === "suggested" ? "Clears" : "Holds"} ${names}.`,
    };
  });
  const open = findVisit(allVisits, sp.visit);
  const squawks = new Map((due!.loaded.input.squawk ?? []).map((q) => [q.id, q.description]));
  const vc: VisitContext = {
    aircraftId: id, today: snap.today, canEdit: context.canEdit, items: byKey, squawks,
    providers: (due!.loaded.input.service_provider ?? []).map((p) => ({ id: p.id, name: p.name })), base: `${a}/status`,
  };
  const notices = visitNotices(snap.visits.planned, snap.today).map((n) => {
    const v = n.visit;
    const vp = `${a}/status?visit=${encodeURIComponent(visitParam(v))}`;
    const day = monD(v.visitDate ?? v.weekOf);
    if (n.kind === "at_risk")
      return (
        <Well key={`r-${v.id}`}>
          The {byKey.get(n.itemKey)?.label ?? "item"} now falls {n.daysBefore} {n.daysBefore === 1 ? "day" : "days"} before the {day} visit.{" "}
          {context.canEdit && v.id && (
            <form action={moveVisitTo.bind(null, id, v.id, n.moveTo, v.updatedAt ?? "")} className="mt-2">
              <button type="submit" className="font-semibold text-board-ink underline decoration-dotted">
                Move the visit to the week of {monD(n.moveTo)}
              </button>
            </form>
          )}
        </Well>
      );
    if (n.kind === "in_shop")
      return (
        <Well key={`s-${v.id}`}>
          Is {context.reg} at the shop this week?{" "}
          {context.canEdit && v.id && (
            <form action={setVisitStatus.bind(null, id, v.id, "in_shop", v.updatedAt ?? "", "status")} className="mt-2 inline-flex gap-3">
              <button type="submit" className="font-semibold text-board-ink underline decoration-dotted">Yes, it&apos;s in the shop</button>
              <Link href={vp} className="font-semibold text-board-ink underline decoration-dotted">Open the visit</Link>
            </form>
          )}
        </Well>
      );
    return (
      <Well key={`h-${v.id}`}>
        Did the {day} visit happen? Mark what was done and add its pages.{" "}
        <Link href={vp} className="font-semibold text-board-ink underline decoration-dotted">Open the visit</Link>
      </Well>
    );
  });
  const errNote = sp.err && !open ? <Notice tone="alarm">{sp.err}</Notice> : null;

  // WEB-18: the entry behind each item's last completion is lit on its page in the mat.
  const entryIds = [...new Set(snap.items.map((i) => i.lastDone?.entryId).filter((x): x is string => !!x))];
  const { data: boxRows } = entryIds.length
    ? await supabase.from("log_entry").select("id, field_boxes").eq("aircraft_id", id).in("id", entryIds)
    : { data: [] as { id: string; field_boxes: unknown }[] };
  const boxes = Object.fromEntries(
    (boxRows ?? []).map((e) => [e.id, entryBox({ field_boxes: (e.field_boxes ?? null) as Record<string, Box | null> | null }) ?? null]),
  );

  const setupLayout = usesSetupLayout(snap.situation, snap.items, loaded.input.log_entry ?? []);
  const firstPage = setupLayout && context.canEdit ? await loadFirstPageGuide(supabase, id) : null;
  const verdict = (
    <>
      <Verdict
        verdict={snap.verdict}
        overdue={snap.counts.overdue > 0}
        notices={notices.length > 0 || errNote ? <>{errNote}{notices}</> : null}
      />
      {snap.situation === "setup" && context.canEdit && (
        <div className="mt-3">
          <Button href={`${a}/setup`}>Optional setup details</Button>
        </div>
      )}
    </>
  );
  const annualItem = snap.items.find((i) => i.kind === "annual" && i.source === "maintenance") ?? null;
  const known = setupLayout && (
    <section aria-labelledby="what-we-know" className="mt-5 border-t border-rule pt-4">
      <h2 id="what-we-know" className="text-section">What we know</h2>
      <dl className="mt-2 divide-y divide-rule">
        {whatWeKnow(snap.meters, annualItem, fmtDate).map((r) => (
          <div key={r.label} className="grid gap-1 py-2 sm:grid-cols-[120px_1fr_auto] sm:items-baseline sm:gap-4">
            <dt className="text-small font-bold">{r.label}</dt>
            <dd className="text-body">{r.value}</dd>
            <dd className="text-small text-ink-3">{r.source}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
  const setupNext = setupLayout && !snap.items.some((item) => item.lastDone?.pageId) && (
    <SetupNext
      a={a}
      guide={firstPage}
      canEdit={context.canEdit}
      books={pagesIn(loaded.input.logbook ?? [], loaded.input.page ?? [])}
      undated={snap.items.some((i) => i.source === "maintenance" && !i.lastDone?.date)}
    />
  );
  const empty = snap.items.length === 0 && (
    <div className="mt-4 border-t-2 border-ink pt-4">
      {context.canEdit ? (
        <div className="flex flex-wrap gap-2">
          <form action={seedStandardFromStatus.bind(null, id)}>
            <Button type="submit" variant="primary">Add the standard Part 91 items</Button>
          </form>
          <Button href={`${a}/maintenance/items?panel=new`}>Track an item</Button>
        </div>
      ) : (
        <p className="text-body text-ink-2">You can view this aircraft. Ask the owner to make you an editor to track items.</p>
      )}
    </div>
  );

  return (
    <Board section="status">
      {head(actions)}
      <StatusSpread
        aircraftId={id}
        today={snap.today}
        items={snap.items}
        lineAhead={snap.lineAhead}
        lanes={lanes}
        filter={filter}
        canEdit={context.canEdit}
        head={verdict}
        caps={caps}
        selectedCap={open ? visitParam(open) : null}
        right={
          open ? (
            <VisitPanel visit={open} c={vc} panel={sp.panel} booked={sp.booked === "1"} err={sp.err} />
          ) : (
            setupNext || undefined
          )
        }
        aside={
          situationPanel(snap.situation) ? (
            <SituationLeaf s={{ snap, input: loaded.input }} a={a} aircraftId={id} canEdit={context.canEdit} isOwner={context.isOwner} />
          ) : undefined
        }
        boxes={boxes}
        rowNotes={visitRowNotes(snap.visits.planned)}
        foot={
          <>
            {empty}
            {known}
            {snap.items.length > 0 && foot}
          </>
        }
      />
    </Board>
  );
}

/** A notice Well (02 §7.9) that may hold a form, so it is a div rather than Notice's paragraph. */
function Well({ children }: { children: React.ReactNode }) {
  return <div role="status" className="rounded-[var(--radius-s)] bg-leaf-2 px-4 py-3 text-body">{children}</div>;
}

/** W-SETUP-02 right leaf: the next step is the airframe logbook, three routes in, and what is in so far. */
function SetupNext({ a, guide, canEdit, books, undated }: { a: string; guide: Guide | null; canEdit: boolean; books: { type: string; label: string; pages: number }[]; undated: boolean }) {
  const add = `${a}/logbooks/add?book=airframe`;
  return (
    <section aria-labelledby="setup-next-title" className="flex min-w-0 flex-col gap-4 overflow-auto rounded-leaf bg-leaf px-7 pt-[22px] pb-5 text-ink shadow-leaf">
      <h2 id="setup-next-title" className="text-section">Your next step</h2>
      {guide && <FirstPageGuide guide={guide} />}
      {canEdit ? (
        <>
          <p className="text-body text-ink-2">
            One reviewed maintenance entry is enough to begin. Add more history at your own pace.
          </p>
          <div className="grid gap-4">
            <div className="grid gap-2">
              <p className="text-small text-ink-2">Already scanned? Drop PDFs or photos. Long PDFs are split into pages.</p>
              <Button href={add}>Upload pages</Button>
            </div>
            {undated && (
              <div className="grid gap-2">
                <p className="text-small text-ink-2">Know the dates? Type the last transponder, pitot-static and ELT dates.</p>
                <Button href={`${a}/setup`}>Add dates</Button>
              </div>
            )}
          </div>
        </>
      ) : (
        <p className="text-body text-ink-2">
          {books.some((b) => b.pages > 0)
            ? "Pages are in. What is due fills in as the owner confirms them."
            : "No pages are in yet. The owner can add them."}
        </p>
      )}
      <div>
        <h3 className="text-section">Pages in</h3>
        <ul className="mt-2 divide-y divide-rule border-y border-rule">
          {books.map((b) => (
            <li key={b.type} className="flex justify-between gap-3 py-2 text-body">
              <span>{b.label}</span>
              <span className="text-ink-2">{b.pages === 0 ? "none" : b.pages === 1 ? "1 page" : `${b.pages} pages`}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="text-small text-ink-3">Nothing the AI reads counts until you confirm it, and the line stays dashed until then.</p>
    </section>
  );
}
