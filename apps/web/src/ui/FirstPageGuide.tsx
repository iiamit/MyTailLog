import Link from "next/link";
import { Check, Camera, FileCheck2, Plane } from "lucide-react";
import type { FirstPageGuide as Guide } from "@/lib/firstPageGuide";
import { buttonClass } from "./Button";

/** The same resumable first-page guidance in both web designs. No separate tutorial state. */
export function FirstPageGuide({ guide, legacy = false }: { guide: Guide; legacy?: boolean }) {
  const current = guide.state === "add" ? 1 : guide.state === "done" ? 3 : 2;
  const secondary = legacy ? "text-dim" : "text-ink-2";
  const icons = [Plane, Camera, FileCheck2];
  return (
    <section aria-labelledby="first-page-title" className={legacy ? "panel p-5" : "mb-6 border-b-2 border-ink pb-6"}>
      <h2 id="first-page-title" className={legacy ? "font-display text-xl font-semibold" : "text-heading"}>
        {guide.state === "done" ? "Your first entry is reviewed" : "Start with one maintenance page"}
      </h2>
      <ol role="list" className="my-5 grid grid-cols-3 gap-3" aria-label="Your first reviewed record">
        {["Aircraft added", "One page added", "One entry reviewed"].map((label, index) => {
          const complete = index < current;
          const Icon = complete ? Check : icons[index];
          return (
            <li key={label} aria-current={index === current && current < 3 ? "step" : undefined} className={`min-w-0 border-t pt-3 ${legacy ? "border-line" : "border-rule"}`}>
              <Icon aria-hidden size={22} className="mb-2" />
              <span className={`block text-sm font-semibold ${complete ? "" : secondary}`}>{label}</span>
              <span className={`block text-xs ${secondary}`}>{complete ? "Done" : index === current ? "Next" : "After that"}</span>
            </li>
          );
        })}
      </ol>
      <p className={`max-w-[60ch] ${legacy ? "text-sm leading-relaxed" : "text-body"} ${secondary}`}>{guide.detail}</p>
      <Link href={guide.href} className={legacy
        ? "mt-4 inline-flex min-h-12 items-center rounded-lg bg-accent px-5 py-3 font-semibold text-bg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
        : `${buttonClass("primary", "l")} mt-4 h-auto min-h-12 max-w-full whitespace-normal text-center`}>
        {guide.action}
      </Link>
      {guide.state === "add" && <p className={`mt-3 text-sm ${secondary}`}>No current tach reading needed. Have a scan already? Choose a photo or PDF in Add pages.</p>}
      <p className={`mt-3 text-sm ${secondary}`}><Link href="/help#start" className="underline underline-offset-4">See the steps</Link>. Need a hand? <a href="mailto:mytaillog@iamit.org" className="underline underline-offset-4">Email us</a>.</p>
    </section>
  );
}
