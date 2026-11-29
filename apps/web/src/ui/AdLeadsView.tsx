import Link from "next/link";
import { leadsMissing, leadsSentence, type LeadTarget } from "@/lib/adLeads";
import { HungSection } from "@/ui/Board";
import { buttonClass } from "@/ui/Button";

export type Counts = { total: number; perTarget: { target: LeadTarget; count: number }[] };

/** The leads step's body (GRO-05), kept apart from the data reads so it renders in tests. */
export function AdLeadsView({ counts, findHref, equipmentHref = null }: { counts: Counts; findHref: string | null; equipmentHref?: string | null }) {
  const counted = counts.perTarget.map(({ target }) => target.role);
  const missing = leadsMissing(counted);
  return (
    <HungSection title="ADs to review" count="Leads, not a ruling">
      <p className="text-body font-bold">{leadsSentence(counts.total, counted)}</p>
      <p className="mt-1 max-w-[60ch] text-small text-ink-2">
        Each one is listed because its FAA title or abstract names the model. Whether it applies depends on serial numbers,
        installed equipment and modifications. Review them with your A&amp;P.
      </p>
      <ul className="mt-2 divide-y divide-rule">
        {counts.perTarget.map(({ target, count }) => (
          <li key={`${target.makeSlug}/${target.key}`} className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-1.5">
            <span className="text-body">
              <span className="sr-only">{target.role}: </span>
              {target.label}
              <span className="text-small text-ink-3"> · {target.role}</span>
            </span>
            <Link href={target.href} className="text-small font-semibold underline underline-offset-4">
              {count} {count === 1 ? "AD names it" : "ADs name it"}
            </Link>
          </li>
        ))}
      </ul>
      {missing && (
        <p className="mt-2 max-w-[60ch] text-small text-ink-2">
          {equipmentHref ? <Link href={equipmentHref} className="underline underline-offset-4">{missing}</Link> : missing}
        </p>
      )}
      {findHref && (
        <Link href={findHref} className={`${buttonClass("secondary", "s")} mt-3`}>Review them in Find ADs</Link>
      )}
    </HungSection>
  );
}

