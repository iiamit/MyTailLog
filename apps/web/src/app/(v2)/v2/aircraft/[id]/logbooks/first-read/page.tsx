import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { Board, BoardHead, HungSection, Leaf, Leaves, Spine } from "@/ui/Board";
import { Button } from "@/ui/Button";
import { aircraftTail } from "@/lib/v2/landing";
import { loadBooks } from "@/lib/v2/booksLoad";
import { fmtDay } from "@/lib/v2/books";
import { BOOK_NAME } from "@/lib/mapModel";
import { FINDING_GROUPS, FIRST_READ_MIN_PAGES, firstRead, firstReadLogbookId } from "@/lib/firstRead";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: `First read · ${await aircraftTail(id)}` };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/**
 * W-BOOKS-09 First read: what one logbook revealed once it is in (gaps, big changes, annuals, ADs mentioned but not
 * tracked), each finding pinned to its pages. Computed on read from confirmed entries only (lib/firstRead, the same
 * rules as GET /api/aircraft/{id}/first-read). Reached from Pages and the reading-done notification.
 */
export default async function FirstReadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ book?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const books = await loadBooks(id);
  const { context, due } = books;
  const a = `/aircraft/${id}`;
  const input = due?.loaded.input;
  const logbookId = input ? firstReadLogbookId(input, sp.book) : null;
  const fr = input && logbookId ? firstRead(input, logbookId) : null;
  const type = input?.logbook?.find((b) => b.id === logbookId)?.type as keyof typeof BOOK_NAME | undefined;
  const bookName = type ? BOOK_NAME[type] : "logbook";
  const canEdit = context.canEdit;
  const pagesHref = `${a}/logbooks/pages${type ? `?book=${type}` : ""}`;

  const head = (
    <>
      <BoardHead
        title="Logbooks"
        actions={
          <Link href={pagesHref} className="state-layer mb-3 inline-flex min-h-11 items-center gap-1 rounded-control px-2 text-[15px] font-semibold text-on-board">
            <ChevronLeft aria-hidden size={18} /> Pages
          </Link>
        }
      />
      <Spine
        tail={context.reg}
        context={fr?.from && fr.to ? `${bookName} ${fr.from.slice(0, 4)} to ${fr.to.slice(0, 4)}` : `${bookName} book`}
        href={`${a}/logbooks/map`}
        model={books.model}
        window={fr?.from && fr.to ? { from: fr.from, to: fr.to } : null}
        linkLabel="Open the map"
        statusHref={`${a}/status`}
      />
    </>
  );

  if (!fr) {
    return (
      <Board section="books">
        {head}
        <Leaves split="1fr">
          <Leaf label="First read">
            <h2 className="text-heading">No logbook pages yet.</h2>
            <p className="mt-1 text-body text-ink-2">The first read is written once a whole logbook has been scanned, read and confirmed.</p>
            {canEdit && <div className="mt-4"><Button variant="primary" href={`${a}/logbooks/add`}>Add pages</Button></div>}
          </Leaf>
        </Leaves>
      </Board>
    );
  }

  const next = fr.nextBook;
  return (
    <Board section="books">
      {head}
      <Leaves split="1.62fr 1fr">
        <Leaf label={`What the ${bookName} logbook told us`}>
          <h2 className="text-heading">What the {bookName.toLowerCase()} logbook told us.</h2>
          {!fr.ready ? (
            <div className="mt-2 space-y-3">
              <p className="text-body text-ink-2">
                {fr.pages < FIRST_READ_MIN_PAGES
                  ? `The first read needs at least ${FIRST_READ_MIN_PAGES} pages of this book. ${plural(fr.pages, "page is", "pages are")} in so far.`
                  : fr.pagesBeingRead > 0
                    ? `The first read is written when every page is read. ${plural(fr.pagesBeingRead, "page is", "pages are")} still being read.`
                    : `The first read needs more confirmed entries. ${plural(fr.pagesToReview, "page waits", "pages wait")} for review.`}
              </p>
              {canEdit && fr.pagesToReview > 0 && <Button variant="primary" href={`${a}/logbooks/review`}>Review {plural(fr.pagesToReview, "page")}</Button>}
              {canEdit && fr.pages < FIRST_READ_MIN_PAGES && <Button variant="primary" href={`${a}/logbooks/add${type ? `?book=${type}` : ""}`}>Add pages</Button>}
            </div>
          ) : (
            <>
              <p className="mt-1 text-body text-ink-2">
                {plural(fr.pages, "page")}
                {fr.from && fr.to ? ` from ${fmtDay(fr.from)} to ${fmtDay(fr.to)}` : ""}, read and confirmed.{" "}
                {fr.findings.length ? `${plural(fr.findings.length, "thing stands", "things stand")} out.` : "Nothing stands out."}
              </p>
              {FINDING_GROUPS.map((g) => {
                const list = fr.findings.filter((f) => f.kind === g.kind);
                if (!list.length) return null;
                return (
                  <HungSection key={g.kind} title={g.title} count={String(list.length)}>
                    <ul className="space-y-3">
                      {list.map((f, i) => (
                        <li key={i}>
                          <p className="font-paper text-paper">{f.text}</p>
                          <p className="mt-0.5 flex flex-wrap gap-x-3 text-small">
                            {f.citations.map((c) => (
                              <Link
                                key={c.pageId + (c.entryId ?? "")}
                                href={c.entryId ? `${a}/logbooks/entries/${c.entryId}` : `${a}/logbooks/pages?page=${c.pageId}`}
                                className="text-caption text-board-ink underline decoration-dotted underline-offset-[3px]"
                              >
                                {c.label}
                              </Link>
                            ))}
                            {g.kind === "untracked_ad" && canEdit && (
                              <Link href={`${a}/maintenance/ads/find`} className="font-semibold text-board-ink underline decoration-dotted">Track it</Link>
                            )}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </HungSection>
                );
              })}
              {fr.aiPartial && (
                <p className="mt-4 text-small text-ink-3">Some findings couldn&apos;t be written today; the rest follow when reading resumes.</p>
              )}
            </>
          )}
          <p className="mt-6 border-t border-rule pt-3 text-small text-ink-3">
            Built only from entries you confirmed. A summary of the index, not of the aircraft; the logbooks remain the record.
          </p>
        </Leaf>
        <Leaf label="Next">
          {next ? (
            <>
              <h2 className="text-heading">Next, the {BOOK_NAME[next.logbook].toLowerCase()} logbook</h2>
              <p className="mt-1 text-body text-ink-2">{next.reason}</p>
              {canEdit && (
                <div className="mt-4">
                  <Button variant="primary" href={`${a}/logbooks/add?book=${next.logbook}`}>Scan the {BOOK_NAME[next.logbook].toLowerCase()} logbook</Button>
                </div>
              )}
            </>
          ) : (
            <p className="text-body text-ink-2">Every main book is in.</p>
          )}
          <ul className="mt-6 space-y-2 text-small">
            <li><Link href={`${a}/ask`} className="font-semibold text-board-ink underline decoration-dotted">Ask the {bookName.toLowerCase()} book a question</Link></li>
            <li><Link href={`${a}/logbooks/map`} className="font-semibold text-board-ink underline decoration-dotted">Open the map</Link></li>
          </ul>
        </Leaf>
      </Leaves>
    </Board>
  );
}
