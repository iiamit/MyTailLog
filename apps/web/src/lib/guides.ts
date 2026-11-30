// The guides under /guides/{slug}: the page, its preview card (GRO-03), the /guides index, the sitemap and the
// structured data (GRO-11) all read this one list.

const SITE = "https://mytaillog.com";

/** A source the guide relies on: a regulation or an FAA document. */
export type GuideReference = { label: string; href: string };

export type Guide = {
  title: string;
  description: string;
  lede: string;
  /** Article for explanations; HowTo only when the sections really are steps an owner follows in order. */
  kind: "Article" | "HowTo";
  /** Where the guide sits on the index. */
  group: "rituals" | "start";
  published: string;
  updated: string;
  sections: readonly (readonly [string, string])[];
  references?: readonly GuideReference[];
  /** Help sections that show the screens the guide talks about. */
  help?: readonly GuideReference[];
};

// eCFR links point at the current text, so they stay right when a rule is amended.
const ECFR_91 = (subpart: string, section: string) =>
  `https://www.ecfr.gov/current/title-14/chapter-I/subchapter-F/part-91/subpart-${subpart}/section-${section}`;
const CFR = {
  "91.171": { label: "14 CFR 91.171, VOR equipment check for IFR operations", href: ECFR_91("C", "91.171") },
  "91.207": { label: "14 CFR 91.207, Emergency locator transmitters", href: ECFR_91("C", "91.207") },
  "91.403": { label: "14 CFR 91.403, Maintenance responsibility", href: ECFR_91("E", "91.403") },
  "91.409": { label: "14 CFR 91.409, Inspections", href: ECFR_91("E", "91.409") },
  "91.411": { label: "14 CFR 91.411, Altimeter system and altitude reporting equipment tests", href: ECFR_91("E", "91.411") },
  "91.413": { label: "14 CFR 91.413, ATC transponder tests and inspections", href: ECFR_91("E", "91.413") },
  "91.417": { label: "14 CFR 91.417, Maintenance records", href: ECFR_91("E", "91.417") },
  part43: { label: "14 CFR Part 43, including Appendices E and F", href: "https://www.ecfr.gov/current/title-14/chapter-I/subchapter-C/part-43" },
  // The FAA's document.current link always opens the AC's current revision (43-9D replaced 43-9C on 2025-09-22).
  ac43_9: {
    label: "FAA AC 43-9D, Maintenance Records and FAA Form 8130-3 Return to Service",
    href: "https://www.faa.gov/regulations_policies/advisory_circulars/index.cfm/go/document.current/documentNumber/43-9",
  },
} satisfies Record<string, GuideReference>;

const HELP = {
  annualPacket: { label: "Prepare an annual packet", href: "/help#annual-packet" },
  audit: { label: "Records gap audit", href: "/help#audit" },
  sharing: { label: "Sharing and record rooms", href: "/help#sharing" },
  maintenance: { label: "Maintenance forecast", href: "/help#maintenance" },
  status: { label: "Status overview", href: "/help#status" },
  csv: { label: "Import a CSV", href: "/help#csv-import" },
  duplicates: { label: "Fix duplicates", href: "/help#duplicates" },
  capture: { label: "Capture and upload pages", href: "/help#capture" },
  export: { label: "Export and backups", href: "/help#export" },
  identification: { label: "Identification pages", href: "/help#identification-pages" },
  inbox: { label: "Document inbox", href: "/help#document-inbox" },
  engine: { label: "Engine history", href: "/help#engine-history" },
  costs: { label: "Ownership costs", href: "/help#ownership-costs" },
  expenseCsv: { label: "Expense CSV guide and template", href: "/help#expense-csv" },
  compliance: { label: "AD tracking", href: "/help#compliance" },
} satisfies Record<string, GuideReference>;

export const GUIDES = {
  "annual-inspection-prep": {
    title: "Preparing records for your annual inspection",
    description: "Get the logbooks, due items, recurring ADs and open squawks ready before the annual, with an evidence packet for your IA.",
    lede: "The inspection is your inspector's work. Having the records ready is yours, and it starts weeks before the airplane goes in.",
    kind: "HowTo",
    group: "rituals",
    published: "2026-11-29",
    updated: "2026-11-29",
    sections: [
      ["Know what the annual covers", "14 CFR 91.409(a) calls for an annual inspection within the preceding 12 calendar months. Calendar months means the day doesn't matter: an annual signed any day in March 2026 is good through March 31, 2027. The inspection is done and signed by someone authorized under Part 43, usually an IA."],
      ["Start from the last confirmed annual", "Status shows the annual due date from the last annual entry you confirmed. If none is confirmed yet, photograph the page with the last annual and confirm the entry beside the scan. Entries read by AI don't count until you confirm them."],
      ["List what falls due before the annual", "Open Maintenance, then Annual prep. It shows the items that fall due before the annual or can ride along with it. It also lists recurring ADs, open squawks for the shop, and loose ends in the records. Take that list to the call where you book the shop."],
      ["Review the recurring ADs", "Each recurring AD shows its last recorded compliance and the next due date or tach time. Check each one against the signed logbook entry. Whether an AD applies to your aircraft is for your mechanic to decide, not the app."],
      ["Close the loose ends", "Confirm entries still waiting for review, explain or fill suspected gaps, and log a current tach reading. A suspected gap can simply be a page that isn't scanned yet."],
      ["Prepare the annual packet", "Choose Prepare annual packet. Download the PDF summary on its own, or pick scanned pages and Documents for an evidence ZIP. No originals go in unless you pick them. Unconfirmed entries and records gaps stay marked in the packet."],
      ["Bring the books as well", "The packet is an index and a copy. The paper logbooks remain the record under 14 CFR 91.417, and your IA will want them. After the annual, scan the new entry and confirm it so Status moves the next due date."],
    ],
    references: [CFR["91.409"], CFR["91.403"], CFR["91.417"], CFR.ac43_9],
    help: [HELP.annualPacket, HELP.maintenance, HELP.audit],
  },
  "prebuy-records-handoff": {
    title: "What to hand a pre-buy mechanic",
    description: "Share an aircraft's maintenance history with a buyer or their mechanic: a record room link, a printable dossier, and what a copy can't replace.",
    lede: "A pre-buy goes more smoothly when the records reach the mechanic before the airplane does.",
    kind: "HowTo",
    group: "rituals",
    published: "2026-11-29",
    updated: "2026-11-29",
    sections: [
      ["Expect the usual requests", "Expect requests for the airframe, engine and propeller logbooks and the AD compliance records. Buyers also ask for Form 337s for major repairs and alterations, the current weight and balance, and the equipment list. Put permanent records such as 337s in Documents so they can be shared too."],
      ["Confirm before you share", "A record room shows only the entries you've confirmed. Review what AI has read first, so the history the buyer sees is the whole history. Unconfirmed entries are left out rather than shown as fact."],
      ["Open a record room", "Under Share, create a record room link for the buyer or their mechanic. Choose what it holds: the maintenance summary, whole logbooks with their page scans, and individual documents. They don't need an account to open it. In the new design, Share starts from who it's for: your IA, a buyer, or your insurer or someone else. Each one has a link, a PDF and an evidence ZIP with the documents that reader usually asks for."],
      ["Set an end date", "A link expires after 7 to 180 days, and you can revoke it at any time. The list shows how many times each link was opened. Transferring the aircraft revokes every link."],
      ["Print the pre-buy dossier", "The pre-buy dossier under Share is a printable summary for the buyer's mechanic to read first. From it, Share with a buyer opens a record room."],
      ["Know what a copy is", "Anything downloaded from a record room is a copy. Revoking the link doesn't recall it. The paper logbooks go with the aircraft and remain the record under 14 CFR 91.417."],
      ["At the sale", "The full ZIP export holds every entry and scan, and it imports into another MyTailLog account. You can also transfer the aircraft to the buyer's MyTailLog account once they have one."],
    ],
    references: [CFR["91.417"], CFR.ac43_9],
    help: [HELP.sharing, HELP.export],
  },
  "finding-logbook-gaps": {
    title: "Finding gaps in aircraft logbooks",
    description: "How to find stretches the maintenance records don't account for, check the pages either side, and write down what you learn.",
    lede: "A gap is a question for the records, not an answer. Here is how to find them and work through them.",
    kind: "HowTo",
    group: "rituals",
    published: "2026-11-29",
    updated: "2026-11-29",
    sections: [
      ["Know what counts as a gap", "A gap is time the records don't account for. It can be a break in the annual chain, a year with no entries, or a recurring AD with no recorded compliance. It can mean a page not found or not scanned yet. Sometimes the work was never written up."],
      ["Scan newest first, in order", "Start with the newest volume of each logbook and work back, keeping page order. Status fills in from the first pages, and gaps get easier to read as each book fills in."],
      ["Look at the map", "The logbook map draws each book as a line across the aircraft's life. Dashed stretches are years with no pages. A dashed stretch on one line while the others run solid is worth a look."],
      ["Open the records check", "Under Maintenance, Records check lists suspected gaps, recurring ADs with no recorded compliance, duplicate scans, duplicate entries and mis-keyed meter readings. Each one is a lead to check, not a finding."],
      ["Check the pages either side", "Select a gap to see the pages on either side of it. Compare the dates and tach times. A tach jump can point to a missing page, a meter change or a misread digit."],
      ["Write down what you find", "Explain the gap: no pages exist for those years, you've asked the previous owner, or it isn't a real gap. Add a note. The note is shown with the gap on the map, in the record room and in the dossier."],
      ["When the work wasn't recorded", "Talk to your A&P or IA. The records an owner must keep are set out in 14 CFR 91.417, and AC 43-9D explains maintenance records in more depth. The app keeps your explanation; it can't supply a missing entry."],
    ],
    references: [CFR["91.417"], CFR["91.409"], CFR.ac43_9],
    help: [HELP.audit, HELP.duplicates],
  },
  "transponder-pitot-static-checks": {
    title: "Transponder, pitot-static and VOR check due dates",
    description: "How the 24-calendar-month transponder and pitot-static checks and the 30-day VOR check are counted, and how MyTailLog tracks them.",
    lede: "Three checks with three different clocks. Here is how each one counts, from the rule itself.",
    kind: "Article",
    group: "rituals",
    published: "2026-11-29",
    updated: "2026-11-29",
    sections: [
      ["Transponder: 24 calendar months", "14 CFR 91.413 says an ATC transponder may be used only if it was tested and inspected within the preceding 24 calendar months. The test and inspection follow Appendix F of Part 43."],
      ["Pitot-static and altimeter: 24 calendar months, for IFR", "14 CFR 91.411 covers IFR flight in controlled airspace. The static system, each altimeter and the altitude reporting system must have been tested and inspected within the preceding 24 calendar months. The tests follow Appendix E of Part 43."],
      ["Why the day of the month doesn't matter", "Both rules count calendar months. A check signed any day in May 2025 is good through May 31, 2027. MyTailLog puts these due dates on the last day of the month."],
      ["VOR check: 30 days, for IFR", "14 CFR 91.171 requires a VOR equipment check within the preceding 30 days to use VOR navigation under IFR. It counts days, not calendar months. The person making the check enters the date, place and bearing error, and signs the log or other record."],
      ["The ELT has its own interval", "14 CFR 91.207 calls for an ELT inspection within 12 calendar months, with a battery date to watch as well."],
      ["How MyTailLog tracks them", "The transponder, pitot-static, VOR and ELT checks are in the standard Part 91 set you can add to each aircraft. Each counts from the last confirmed entry. Pitot-static and VOR are labelled IFR only. An item shows Due soon 90 days before it lapses, or 5 days for the VOR check."],
      ["Keep the entry, not just the date", "A due date is only as good as the entry behind it. Scan the signed entry for each check and confirm it, so the date on Status cites its page. The logbooks remain the record."],
    ],
    references: [CFR["91.413"], CFR["91.411"], CFR["91.171"], CFR["91.207"], CFR.part43],
    help: [HELP.maintenance, HELP.status],
  },
  "moving-from-a-spreadsheet": {
    title: "Moving from a maintenance spreadsheet",
    description: "Bring a maintenance spreadsheet into MyTailLog as CSV: map the columns once, keep dates exact, and review every imported entry before it counts.",
    lede: "Your spreadsheet holds years of work. Here is how to bring it across without losing a date or inventing a row.",
    kind: "HowTo",
    group: "start",
    published: "2026-11-29",
    updated: "2026-11-29",
    sections: [
      ["Save each sheet as CSV", "MyTailLog imports CSV, not XLSX. Save each sheet you want to bring in as a CSV file. Comma, semicolon and tab separators all work, up to 5 MB or 5,000 rows a file."],
      ["Keep one logbook per file", "A spreadsheet doesn't say which logbook a row belongs to, so you pick the logbook for each file. If one sheet mixes airframe and engine work, split it by logbook before importing."],
      ["Confirm the column mapping once", "Open Account, then Import and export, and upload the file. One AI pass reads the header and a few rows and proposes what each column means, such as Tach Out to Tach. You confirm or correct that once. Every row is then converted in plain code."],
      ["Let the dates settle themselves", "Dates are never guessed. The whole date column is scanned, and the first date with a day past the 12th settles the reading for the file. You're asked only when every row reads both ways."],
      ["Check the count before anything is written", "You see how many entries will be created before anything is saved. A row with an unreadable date or an implausible tach fails on its own and is listed with the reason. The rest of the file still imports."],
      ["Review what was imported", "Imported entries arrive unconfirmed and grouped as imported with no scan. They drive no due date or reminder until you confirm them. Then scan the pages behind the entries you rely on most, so they cite their page."],
      ["Check for duplicates", "Importing into an aircraft that already has entries can create duplicates. Records check lists duplicate entries so you can keep one copy."],
    ],
    help: [HELP.csv, HELP.duplicates, HELP.expenseCsv],
  },
  "coming-from-another-app": {
    title: "Coming from another app",
    description: "How to move aircraft maintenance records from any other logbook or tracking app into MyTailLog: export first, then bring in scans, entries and documents.",
    lede: "Whatever you used before, the move has the same shape: export everything, bring it in, then check it against the paper.",
    kind: "HowTo",
    group: "start",
    published: "2026-11-29",
    updated: "2026-11-29",
    sections: [
      ["Export everything first", "Before closing an account elsewhere, export what it holds. Take maintenance history as CSV if it offers one, and scanned pages and documents as PDF or image files. Keep that export after the move."],
      ["Bring scans in as pages", "Upload PDFs and photos to the matching logbook. Multi-page PDFs are split into one page each. AI reads each page into entries, and you confirm them beside the scan."],
      ["Bring entries in as CSV", "If the export includes a CSV of maintenance entries, import it and confirm the column mapping once. Imported entries stay unconfirmed until you review them. The spreadsheet guide covers the details."],
      ["File permanent records in Documents", "The registration, airworthiness certificate, POH, STCs, Form 337s and 8130-3 tags go in Documents, where you can share them in a record room."],
      ["Avoid double entries", "A CSV import and scans of the same pages produce the same entries twice. Pick one source per stretch of history, or use Records check afterwards to find the duplicates."],
      ["Check Status against what you knew", "Status should show the annual and the checks you expected. An item with No record may only need its entry confirmed. Compare anything that looks wrong with the paper logbook, which remains the record."],
      ["Keep the way out open", "A full ZIP export, scans included, is there whenever you want it, and it imports into any MyTailLog instance. You shouldn't have to do this move twice."],
    ],
    help: [HELP.capture, HELP.csv, HELP.export],
  },
  "digitize-aircraft-logbooks": {
    title: "How to digitize aircraft logbooks",
    description: "A practical workflow for scanning aircraft maintenance logbooks without replacing or risking the physical records.",
    lede: "Turn paper aircraft logbooks into a searchable index while keeping the originals as the legal record.",
    kind: "HowTo",
    group: "start",
    published: "2026-08-20",
    updated: "2026-11-29",
    sections: [
      ["Prepare before scanning", "Inventory every airframe, engine, propeller, and avionics volume. Photograph the cover and identifying pages first, keep books in order, and avoid removing bound pages. A phone document scanner is usually enough; even lighting and a flat page matter more than expensive hardware."],
      ["Review identification pages", "Covers and original-equipment lists can fill source-linked aircraft and equipment details without inventing maintenance entries. Compare suggestions with the current record and keep the full registration, including its country prefix. A historical equipment list is not proof of a current installation."],
      ["Capture in small batches", "Scan one logbook at a time and preserve page order. MyTailLog accepts camera captures and PDF uploads, then extracts dates, times, maintenance descriptions, signatures, AD references, and service-bulletin references. Handwritten pages are read by a stronger AI model that copes better with handwriting; typed and printed pages use a simpler, cheaper text reader."],
      ["Review every extraction", "Machine extraction is a draft, not a maintenance determination. Compare each result with the page image, correct uncertain fields, and confirm it only when the transcription matches. MyTailLog keeps the source scan beside the structured entry so later checks remain possible."],
      ["Protect the originals", "Keep physical records secure and backed by a complete export of the digital index and scans. MyTailLog is not the legal maintenance record; verify anything used for an airworthiness decision against the original records and applicable current data."],
    ],
    references: [CFR["91.417"], CFR.ac43_9],
    help: [HELP.identification, HELP.capture, HELP.inbox],
  },
  "aircraft-maintenance-tracking": {
    title: "Aircraft maintenance tracking for owners",
    description: "Track aircraft inspections, recurring maintenance, squawks, equipment, hours, and due dates from the records you already have.",
    lede: "Build a useful maintenance picture from logbook evidence instead of maintaining a second disconnected spreadsheet.",
    kind: "Article",
    group: "start",
    published: "2026-08-20",
    updated: "2026-11-29",
    sections: [
      ["Start with the evidence", "Add the aircraft and its logbooks, then scan or import the records you already rely on. Confirm extracted entries before treating them as trusted. The timeline remains linked to the original page image, so a date or tach value can always be checked."],
      ["Record the current meters", "Enter tach, Hobbs, or airframe time readings as they become available. MyTailLog separates recorded readings from estimates and accounts for meter replacements. An old or estimated value never outranks a newer owner-confirmed reading."],
      ["Turn entries into status", "Track annual and recurring inspections, life-limited equipment, AD and service-bulletin compliance, oil history, and open squawks. Due dates and projected hour limits are planning aids; they do not replace an A&P or IA review."],
      ["Follow engine history", "Engine history groups historical compression readings and oil records by documented engine installation and service period. Test pressures remain as written. Accessories are separate from complete engines; ambiguous records stay available for review rather than being combined across engines."],
      ["Track ownership spending", "Costs keeps an owner-only ledger of actual expenses and reserve estimates, with CSV import/export and separate currency totals. Hourly estimates show which dates in the period have verified readings, and use spending only within those dates. Hours are not extrapolated across missing dates or meter replacements."],
      ["Prepare an annual packet", "Use Document inbox to review incoming logbook pages, invoices and oil reports before filing. For the annual, download a current PDF summary and explicitly select scans and Documents for an evidence ZIP. Missing records remain flagged."],
      ["Share a concise snapshot", "The maintenance summary combines current status, upcoming attention items, equipment counts, AD/SB counts, and weight-and-balance figures. Print it to PDF or share a redacted text snapshot with an IA, co-owner, or prospective buyer."],
    ],
    references: [CFR["91.409"], CFR["91.417"]],
    help: [HELP.maintenance, HELP.engine, HELP.costs, HELP.annualPacket],
  },
  "airworthiness-directive-tracking": {
    title: "Airworthiness Directive tracking from aircraft records",
    description: "Organize AD compliance evidence, recurring intervals, and upcoming due items while preserving the mechanic's records as the source of truth.",
    lede: "Make AD evidence easier to find without pretending software can determine applicability on its own.",
    kind: "Article",
    group: "start",
    published: "2026-08-20",
    updated: "2026-11-29",
    sections: [
      ["Find the recorded compliance", "Search confirmed logbook entries for AD references and review the underlying signed page. A reference alone does not prove applicability or continuing compliance, but it gives an owner or mechanic a fast path back to the evidence."],
      ["Track the disposition", "Record whether an AD is open, complied with, previously complied with, not applicable, or superseded. For recurring directives, capture the calendar or hour interval and the last compliance basis so the next review point is visible."],
      ["Check the whole aircraft", "Applicability can depend on model, serial range, engine, propeller, appliance, or installed modification. MyTailLog can help discover candidates from aircraft and equipment data, but a qualified person must verify current FAA data and the actual configuration."],
      ["Keep an audit trail", "Use the AD list under Maintenance and the maintenance summary to find open and upcoming items. Then check each conclusion against the physical logbooks and current regulatory material. Export the aircraft archive regularly so scans and structured records remain portable."],
    ],
    references: [CFR["91.403"], CFR["91.417"]],
    help: [HELP.compliance],
  },
} as const satisfies Record<string, Guide>;

export type GuideSlug = keyof typeof GUIDES;

/** The guide for a slug, or undefined. Own keys only, so `constructor` and friends never resolve. */
export const guideBySlug = (slug: string): Guide | undefined => (Object.hasOwn(GUIDES, slug) ? GUIDES[slug as GuideSlug] : undefined);

export const GUIDE_SLUGS = Object.keys(GUIDES) as GuideSlug[];

export const GUIDE_GROUPS: { id: Guide["group"]; title: string; lede: string }[] = [
  { id: "rituals", title: "Annual, pre-buy and the checks between", lede: "For the moments someone asks to see the records." },
  { id: "start", title: "Getting your records in", lede: "Scanning, importing and tracking from the books you already have." },
];

export const guidePath = (slug: string) => `/guides/${slug}`;
export const guideUrl = (slug: string) => `${SITE}${guidePath(slug)}`;
/** The sign-up link at the end of a guide carries the guide as its first-touch source (signupSource.ts). */
export const guideSignupHref = (slug: string) => `/login?mode=create&ref=${encodeURIComponent(`guide-${slug}`)}`;

const PUBLISHER = { "@type": "Organization", name: "MyTailLog", url: SITE } as const;

/**
 * The guide's schema.org markup. Every guide is an Article (headline, dates, author, publisher, citations). A HowTo
 * guide also carries its sections as HowToSteps, each linking to its anchor on the page.
 */
export function guideJsonLd(slug: string, g: Guide): Record<string, unknown> {
  const url = guideUrl(slug);
  const image = `${SITE}/guides/${slug}/og.png`;
  const article: Record<string, unknown> = {
    "@type": "Article",
    "@id": `${url}#article`,
    headline: g.title,
    description: g.description,
    url,
    mainEntityOfPage: url,
    image,
    datePublished: g.published,
    dateModified: g.updated,
    inLanguage: "en-US",
    author: PUBLISHER,
    publisher: PUBLISHER,
    isAccessibleForFree: true,
    ...(g.references?.length ? { citation: g.references.map((r) => ({ "@type": "CreativeWork", name: r.label, url: r.href })) } : {}),
  };
  if (g.kind !== "HowTo") return { "@context": "https://schema.org", ...article };
  const howTo = {
    "@type": "HowTo",
    "@id": `${url}#howto`,
    name: g.title,
    description: g.description,
    url,
    image,
    step: g.sections.map(([name, text], i) => ({ "@type": "HowToStep", position: i + 1, name, text, url: `${url}#step-${i + 1}` })),
  };
  return { "@context": "https://schema.org", "@graph": [article, howTo] };
}

/** JSON for a <script type="application/ld+json">: `<` escaped so no string can close the script element. */
export const jsonLdScript = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c");
