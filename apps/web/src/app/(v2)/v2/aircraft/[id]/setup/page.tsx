import { FindDetails } from "./FindDetails";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getAircraftShellContext } from "@/lib/aircraftContext";
import { dueSnapshot } from "@/lib/due/load";
import { fmtDate } from "@/lib/due/engine";
import { DEFAULT_SEED_KINDS } from "@/lib/maintenance";
import { aircraftTail } from "@/lib/v2/landing";
import { SOURCE_WORD } from "@/lib/v2/hours";
import { AdLeads } from "@/ui/AdLeads";
import { Board, BoardHead, HungSection, Leaf, Leaves } from "@/ui/Board";
import { Button, buttonClass } from "@/ui/Button";
import { StatusMark } from "@/ui/Marks";
import { Qr } from "@/ui/Qr";
import { Verdict } from "@/ui/Verdict";
import { ItemDateForm, KnownAnnual, LastAnnual, MetersForm, RemindersToggle } from "./SetupClient";
import { sharedBudgetUse } from "@/lib/extraction/aiContext";
import { FirstPageGuide } from "@/ui/FirstPageGuide";
import { loadFirstPageGuide } from "@/lib/loadFirstPageGuide";
import { typeDateFirst } from "@/lib/extraction/aiBudget";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  return { title: `Set up ${await aircraftTail((await params).id)}` };
}

const NAME: Record<string, string> = { annual: "Annual inspection", transponder: "Transponder", pitot_static: "Pitot-static and altimeter", elt: "ELT inspection" };

/**
 * First-session setup leads with one useful, reviewed maintenance page. Current meters, manual dates and
 * reminders remain optional below, using the same write paths as before.
 * Every answer saves on its own and can be changed; there is no stepper. Replaces /start (308, lib/uiV2).
 */
export default async function SetupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const [context, { data: auth }] = await Promise.all([getAircraftShellContext(supabase, id), supabase.auth.getUser()]);
  if (!context || !auth.user) notFound();
  const a = `/aircraft/${id}`;
  if (!context.canEdit) redirect(`${a}/status`);

  const [due, { data: profile }, { data: ownKey }, budget, firstPage] = await Promise.all([
    dueSnapshot(id, auth.user.id).catch(() => null),
    supabase.from("profile").select("preferences").eq("id", auth.user.id).maybeSingle(),
    supabase.rpc("my_ai_key_metadata"),
    sharedBudgetUse(supabase),
    loadFirstPageGuide(supabase, id),
  ]);
  // M8 / G-06: once 70% of the shared AI budget is spent, typing the date leads; reading may pause before the page
  // is read. An owner with their own key isn't affected.
  const readingBusy = !ownKey?.last4 && typeDateFirst(budget);
  const pages: { id: string; label: string }[] = [];
  const { data: books } = await supabase.from("logbook").select("id,type,title").eq("aircraft_id", id);
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.from("page").select("id,logbook_id,page_sequence").eq("aircraft_id", id).order("id").range(offset, offset + 999);
    if (error) throw new Error(error.message);
    for (const p of data ?? []) { const b = books?.find((b) => b.id === p.logbook_id); pages.push({ id: p.id, label: `${b?.title ?? b?.type ?? "Logbook"} p. ${p.page_sequence ?? "unnumbered"}` }); }
    if (!data || data.length < 1000) break;
  }
  const { data: awaitingDetails } = await supabase.from("page").select("id,identity_suggestions").eq("aircraft_id", id).eq("review_status", "unreviewed").not("content_kinds", "eq", "{}");
  const detailsCount = (awaitingDetails ?? []).reduce((n, p) => n + p.identity_suggestions.filter((s) => s.status === "pending").length, 0);
  const today = due?.snap.today ?? new Date().toISOString().slice(0, 10);
  const airframe = books?.find((b) => b.type === "airframe") ?? null;
  // The phone hand-off: the same link as Add pages' QR, which opens the scanner on the airframe logbook.
  const h = await headers();
  const origin = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
  const handoff = `${origin}${a}/logbooks/add?book=airframe&vol=${airframe?.id ?? ""}&capture=1`;
  const items = DEFAULT_SEED_KINDS.map((kind) => ({ kind, item: due?.snap.items.find((i) => i.kind === kind && i.source === "maintenance") ?? null }));
  const annual = items[0].item;
  const annualKnown = Boolean(annual?.lastDone?.date);

  return (
    <Board section="status">
      <BoardHead title={`Set up ${context.reg}`} spine={false} actions={<Button variant="on-board" href={`${a}/status`}>Skip for now</Button>} />
      <Leaves split="1.4fr 1fr">
        <Leaf label="Setup">
          <FirstPageGuide guide={firstPage} />
          <p className="mb-4 max-w-[56ch] text-body text-ink-2">Already know your hours or inspection dates? Add them below whenever you are ready. They are not required to scan and review a page.</p>
          <HungSection title="Meters today (optional)" count="Needed for hour-based forecasts, not for reading a page" first>
            <p className="mb-3 text-small text-ink-2">{["tach", "hobbs"].map((key) => { const m = due?.snap.meters[key as "tach" | "hobbs"]; return m?.source ? `${key === "tach" ? "Tach" : "Hobbs"} ${m.face?.toFixed(1) ?? "unknown"} · ${m.asOf ? fmtDate(m.asOf) : "date unknown"} · ${m.source === "entry" ? "confirmed logbook entry" : m.source === "myflightbook" ? "MyFlightBook" : m.source === "api" ? SOURCE_WORD.api : m.source}` : `${key === "tach" ? "Tach" : "Hobbs"} not recorded`; }).join(". ")}</p>
            {/* Only readings someone gave; never a hobbs worked out from the tach. */}
            <MetersForm
              aircraftId={id}
              tach={due ? (due.snap.meters.tach.source ? due.snap.meters.tach.face : null) : context.tach}
              hobbs={due ? (due.snap.meters.hobbs.source ? due.snap.meters.hobbs.face : null) : null}
            />
          </HungSection>
          <HungSection title="Last annual" count="Usually the last inspection in the airframe logbook">
            {annualKnown ? (
              <KnownAnnual
                aircraftId={id}
                airframeLogbookId={airframe?.id ?? null}
                today={today}
                date={annual!.lastDone!.date!}
                dateLabel={fmtDate(annual!.lastDone!.date!)}
                source={annual!.lastDone!.entryId ? `, ${annual!.lastDone!.pageLabel ?? "confirmed logbook entry"}` : ", your answer"}
                entryBacked={Boolean(annual!.lastDone!.entryId)}
                itemHref={annual!.key ? `${a}/status/item/${encodeURIComponent(annual!.key)}` : null}
              />
            ) : (
              <LastAnnual aircraftId={id} airframeLogbookId={airframe?.id ?? null} today={today} readingBusy={readingBusy} />
            )}
          </HungSection>
          <HungSection title="Reminders">
            <RemindersToggle on={profile?.preferences?.notify_due === true} email={auth.user.email ?? "your email"} />
          </HungSection>
          <HungSection title="Your first status">
            {due ? (
              <>
                <Verdict verdict={due.snap.verdict} overdue={due.snap.counts.overdue > 0} />
                <ul className="mt-3 divide-y divide-rule border-y border-rule">
                  {items.map(({ kind, item }) => (
                    <li key={kind} className="grid gap-2 py-2.5 sm:grid-cols-[1fr_auto] sm:items-center">
                      <span>
                        <span className="block text-body font-bold">{item?.label ?? NAME[kind]}</span>
                        <span className="block text-small text-ink-2">
                          {item?.firstDate ? `Due ${fmtDate(item.firstDate)}` : "Needs its last date"}
                          {item?.lastDone?.date && !item.lastDone.entryId ? " · from your answer, no page yet" : ""}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-3">
                        <StatusMark kind={item?.status ?? "no_record"} />
                      </span>
                      {!item?.lastDone?.date && kind !== "annual" && (
                        <div className="sm:col-span-2">
                          <ItemDateForm aircraftId={id} kind={kind} label={`Last ${(NAME[kind] ?? kind).toLowerCase()}`} today={today} cta="Add date" />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-body text-ink-2">Status could not be worked out yet. Your answers are saved; open Status to check.</p>
            )}
          </HungSection>
          {/* GRO-05: catalog ADs naming the airframe, engine and propeller, worded as leads. */}
          <AdLeads aircraftId={id} canEdit={context.canEdit} />
          <div className="flex flex-wrap items-center gap-3 border-t-2 border-ink pt-4">
            <Link href={`${a}/status`} className={buttonClass("primary", "l")}>Done, show my status</Link>
          </div>
        </Leaf>
        <Leaf label="Where to find it">
          <div className="rounded-[var(--radius-s)] bg-leaf-2 px-5 py-4">
            <h2 className="text-section">Where to find the last annual</h2>
            <p className="mt-2 text-body text-ink-2">
              Usually the last inspection entry in the airframe logbook: “I certify that this aircraft has been inspected in accordance with an annual
              inspection…”, signed by an IA.
            </p>
          </div>
          <section aria-labelledby="setup-next" className="mt-5 px-1">
            <h2 id="setup-next" className="text-section">Your page, from paper to review</h2>
            <p className="mt-2 text-body text-ink-2">
              Photograph one maintenance page, let MyTailLog read it, then compare the extracted entry beside the original. Covers and identification pages are useful too, but do not contain a maintenance entry to review.
            </p>
            <div className="mt-3 rounded-[var(--radius-s)] bg-leaf-2 px-4 py-3.5">
              <h3 className="text-body-strong">Use your phone for the photo</h3>
              <p className="mt-1 text-small text-ink-2">Scan the code with your phone&apos;s camera. It opens the scanner on the airframe logbook, and pages wait on the phone until there is signal.</p>
              <div className="mt-3 flex items-center gap-3">
                <Qr value={handoff} size={112} label="QR code: scan it with your phone's camera to open the scanner on the airframe logbook" />
                <code className="min-w-0 flex-1 truncate rounded-[var(--radius-s)] bg-leaf px-2 py-1.5 text-caption">{handoff}</code>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-3">
              <Button href={`${a}/logbooks/add?book=airframe`}>Choose a photo or PDF</Button>
              <Button variant="quiet" href={`${a}/logbooks/review`}>Review extracted information{detailsCount ? ` · ${detailsCount} details to review` : ""}</Button>
            </div>
            <FindDetails aircraftId={id} pages={pages} />
          </section>
        </Leaf>
      </Leaves>
    </Board>
  );
}
