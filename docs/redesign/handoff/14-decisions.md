# 14 · Decisions register

Five authors wrote this package in parallel. An independent review then compared every file against every other and listed the places where two files would lead a builder to two different results. This file records the single answer for each. **Where any other document disagrees with an entry here, this file wins** (it ranks directly after 00-product-principles.md). The most visible occurrences have been corrected in place. If you find a leftover that disagrees with this register, follow the register and fix the leftover in your PR.

Contents: 1 Data and behaviour · 2 The map · 3 Copy · 4 Accessibility, sizes and motion · 5 Tokens · 6 Native specifics · 7 Gaps filled · 8 Kickoff decisions · 9 Amendments after the build review

## 1. Data and behaviour
| # | Topic | Decision | Owner |
|---|---|---|---|
| D1 | Links offline | Making, extending or revoking a record room link or a mechanic (squawk) link is **online only and never queued**. Offline, the control is disabled with its reason ("Making a link needs signal."). Revoking is immediate and online. | 09 §5.3, 05 §6.5 |
| D2 | Mutation names | Use 09 §5.3's names everywhere: `squawkPhoto.create` / `squawkPhoto.delete` (not `squawk.addPhoto/removePhoto`), `visit.create` (not `visit.book`), `visit.setStatus {cancelled}` (not `visit.cancel`), `gap.setStatus` / `gap.create` (not `gap.mark`). There is no `squawk.share` or `recordRoom.*` mutation. | 09 |
| D3 | Enum values | Trust: `ai_read` · `confirmed` · `signed`. Due status: `overdue` · `due_soon` · `current` · `no_record` (plus the `advisory` flag). Visit status: `suggested` (derived) · `planned` · `in_shop` · `awaiting_records` · `done` · `cancelled`. Gap status: `open` · `asked_previous_owner` · `no_pages_exist` · `dismissed` · `filled`. Components use these values (02's `'ai'`, `'soon'`, `'unknown'`, `'booked'` are superseded). | 09 |
| D4 | Situations (home) | Chosen by 09 §3.6 exactly: annual month = annual due within 60 days; in the shop = owner override or a visit with status `in_shop`; preparing a sale = override or a live buyer record room. The owner **can** set or clear "in the shop" and "preparing a sale" by hand. "Offline with changes waiting" is not a situation; it is the OfflineBar shown above any situation. | 09 §3.6 |
| D5 | Plan ahead horizon | 24 months, fixed, on every platform, with the first 6 months drawn at double scale. No 6/12/24 presets. | 09 §3.4 |
| D6 | Widget horizon | 60 days, fixed. The widget configuration chooses the aircraft only. | 09 §3.4 |
| D7 | Notification limits | Due reminders: a lead, a lapse, and up to 8 weekly reminders while lapsed per due cycle; at most one push and one email digest per user per day; quiet hours 21:00 to 07:00. Reading-done and sync-conflict pushes are separate (one per batch / per conflict) and are not counted in the daily cap. "Remind me Friday" snoozes to the coming Friday 09:00 local. | 09 §3.11, 08 §3.17 |
| D8 | AI allowance | Rolling 24 hours: shared key 100 calls (about 50 pages); owner's own key 1,000 calls. Ask has its own cap of 30 questions per user per rolling 24 hours, separate from page reading. | 09 §4.8 |
| D9 | Upload limits | Pages ≤ 12 MB, photos ≤ 6 MB, documents ≤ 25 MB. Copy uses the limit that applies: "This file is larger than {limit} MB." | 09 §5.6 |
| D10 | Web offline | The web shows the OfflineStrip, disables write controls with their reason, and keeps pages added on W-BOOKS-06 in the browser until they upload. It has no general offline write queue. | 03 §16 |
| D11 | Native online-only controls | Disabled with a one-line reason (not enabled-then-toast). | 05 §6.5 |
| D12 | Phone visit screen | Matches 09 and W-STATUS-03: statuses Suggested · Planned · In the shop · Awaiting records · Done; "Book this visit" creates a `planned` visit with week, provider (Select from service providers, or a new one) and notes; "Send to {provider}" is offered for planned visits and makes a 30-day mechanic link (online) and opens the share sheet with the list and link. | 04, 09 |
| D13 | Visit capsule styles | Suggested: dashed ink, leaf-2 fill. Planned: solid ink, leaf-2 fill. In the shop: solid `section-ink` 3px, leaf-2 fill. Done: an ordinary interchange. | 10 §6 |
| D14 | Offline scan cache | Default 1 GB, owner adjustable; documents are never purged. | 05 §7 |
| D15 | Widget staleness | Shows "as of {time or day}" when the data is older than 24 hours. | 05 §11 |
| D16 | Squawk severity | Low · Watch · Ground, **no default** (the owner must choose); meanings as 08 §3.8. | 08 |
| D17 | Viewers on the phone | Viewers see the AddButton with one item, "Report a squawk". | 09 §5.3 |
| D18 | Record room expiry changes | "Extend 30 days" (repeatable up to 180 days from creation) on every platform; no free date picker. | 08 §3.16 |
| D19 | Gap sheet actions (phone) | Same as web: Scan these pages · Ask the previous owner · No pages exist · Not a gap (in the overflow menu). | 08 |

## 2. The map
| # | Topic | Decision |
|---|---|---|
| M1 | The Other logbook | Not drawn as a line on the Spine, RouteMap or LineAhead. Its entries are reachable from Logbooks › Pages, the list view and search. Lanes: Airframe, Engine, Propeller, Avionics (only those that exist). |
| M2 | Stops | Every stop has a leaf fill and an ink stroke; read-by-AI stops have a **dotted** stroke (dash 2 2.5). "Hollow" in other files means this; there are no solid-filled stops. Signed stops look like confirmed ones on the map; the diamond appears in the stop's detail. |
| M3 | Spine on the web | Not a single link. Click before today opens Logbooks › Map at ±2 years around the point; click after today opens Status › Plan ahead at that date; drag selects a range on map screens; keyboard model per 10 §10 and 03 §7.2. |
| M4 | Section colour on leaves | Never use a raw section hue on a leaf. Where a map needs the section's colour (DateScrubber window, in-shop capsule, selection ring) use `section-ink` (01) at the stated opacity. |
| M5 | Phone spine | Drawing per 02 (leaf fill on leaves; on the cover-coloured header the cover-2 fill variant). Placements are 06's: M-STATUS-01 header, M-BOOKS-02 (with previous / next stop chevrons), M-REVIEW-01, M-SCAN-03, M-SCAN-04, M-ASK-01, hangar rows (display only). |
| M6 | Hit-area ties | When two map hit areas overlap within 6pt / 6dp of both centres, show a small picker listing both. |
| M7 | DateScrubber steps | Web: arrow = 1 day, Page Up/Down = 1 month, Home/End = today/horizon. iOS and Android adjustable actions step 1 month (haptic detent per month). |

## 3. Copy (12-copy-and-voice.md is updated to match)
| # | Topic | Decision |
|---|---|---|
| C1 | Status words | Current · Due soon · Overdue · **No record** · Advisory. Never "Unknown" or "Needs information" as a status word. (A field the owner must fill may still say "Needs a date".) |
| C2 | Overdue wording | "lapsed 7 days ago" (never "7 days over"). |
| C3 | Verdict | The grammar and situation variants in 12 §4. The Verdict carries no offline, freshness or squawk wording; those are separate second lines (12 §4, items 5 to 7). |
| C4 | Review outcomes | Web: "Confirm {value}" (A), "Edit" (E), "Not on this page" (X), Enter confirms the field and moves on, Shift+Enter confirms the page and goes to the next. Phone: "Looks right", "Edit", "Not on this page"; "Confirm page and next". |
| C5 | Allowance | `allowance.today` / `allowance.byo` / `allowance.wait` strings in 12 §7 everywhere ("31 of 50 pages read in the last 24 hours"). Never "today", "resets at midnight" or "no limit". |
| C6 | Add menu | Six items, this order: Log a flight · Add oil · Scan logbook pages · Report a squawk · Add a document · Write a logbook entry. Submit buttons: "Report squawk". |
| C7 | "signal" vs "connection" | Phone copy says "signal" (owners at the airfield say it); web copy says "connection". |
| C8 | Theme names | Settings › Appearance: Match system · Light · Dark. Default: Match system. |
| C9 | Banned links | "Learn more" is replaced by a link naming its destination ("Read the announcement"). |
| C10 | Relative time | Days up to 90 days ("in 43 days", "3 days ago"); months up to 12 months; the date beyond. The absolute date is always shown nearby. |

## 4. Accessibility, sizes and motion
| # | Topic | Decision |
|---|---|---|
| A1 | Sub-tabs (web) | Links with `aria-current="page"` inside a `nav` (each sub-tab has its own URL); not an ARIA tablist. Arrow keys are not required. |
| A2 | Verdict | An `h2` directly after the board title. |
| A3 | Dialog focus | Ordinary dialogs focus their heading. Destructive confirmations focus the safe action ("Cancel", "Keep link"). |
| A4 | Text below 13px | Allowed only at 12px for map ticks, the phone tab label, KeyHint chips, count badges and the "first" badge, each at weight 600 or more and contrast 4.5:1 or more. |
| A5 | Phone body size | iOS uses the `.body` text style (17pt at the default size); Android `bodyLarge` (16sp). The 16 in tokens.json `type.phone.body` is the Android and web reference value; iOS maps to the system style. |
| A6 | Toasts | 6 s; 10 s with an action; 20 s while a screen reader runs; pause on hover or focus. |
| A7 | Stepper buttons | Log a flight's − and + are 64pt / 64dp. |
| A8 | Web targets | 24×24 minimum for any target; 40×40 for primary actions, rail tabs and table row actions at every width. |
| A9 | Default theme | Match system (C8). The light theme remains the design reference; outdoor legibility is met in both themes. |

## 5. Tokens
| Used in other files | Use instead |
|---|---|
| `color.alarm-ink` | `color.alarm-text` |
| `color.alarm-ink-strong` | `color.on-alarm-bg` |
| `color.control-edge` | `color.control-border` |
| secondary button border `rule-2` | `color.control-border` |
| `type.numeric` | the size's own type token with tabular figures (`font-variant-numeric: tabular-nums`; iOS `.monospacedDigit()`; Android `fontFeatureSettings = "tnum"`); tokens.json `font.numeric-features` |
| `motion.fast / base / slow` | `motion.duration-fast / -base / -slow` with `motion.ease-out` / `motion.ease-in-out` |
| `radius.round`, `radius.pill`, `border.*` | added to tokens.json (`radius.round` 50%, `radius.pill` 999px, `border.control`, `border.rule`, `border.focus`) |
| SectionTab maximum | 180px (`size.section-tab-max`); the 300px free-height cap in 02 applies to the whole column |

## 6. Native specifics
- Native type, icon and tab-bar decisions: 05 §5 and 01 §8 (Lucide everywhere, platform symbols only for OS chrome; D's own PhoneTabBar).
- Sync line wording comes from 12 §7 (`sync.*`); short forms for the header are `sync.short.waiting` "{n} waiting" and `sync.short.conflict` "{n} to decide".

## 7. Gaps filled
- Ask cap: 30 questions per user per rolling 24 hours (D8).
- Push cap scope: D7.
- Phone gap sheet: D19. Hit-area ties: M6. Scrubber steps: M7.
- Record room expiry: D18. SectionTab maximum: §5.
- Open questions in 02, 05 and 06 that these decisions answer are closed by this register.

## 8. Kickoff decisions (owner, 2026-11-18)
| # | Topic | Decision |
|---|---|---|
| K1 | Shared phone code | Kotlin Multiplatform core (05 §4.2) with fully native SwiftUI and Compose UIs. The GRDB/Room fallback is not used. |
| K2 | Minimum OS | iOS/iPadOS 18, Android 10 (API 29). |
| K3 | PDF for dossier and summary | **Superseded by K10 (2026-11-28).** Keep today's approach: print stylesheets and the browser's "Save as PDF" (phones print the same web page with the system print sheet). No server-side PDF renderer for now; 13 §5 phase 5's "render server-side to PDF" is deferred until owners need a generated file. |
| K4 | Time zone | No `aircraft.time_zone`. The user's time zone is captured automatically from the browser and phone (`profile.time_zone`, IANA name, no settings control) and is used for "today" in the due engine and status snapshot, quiet hours, "Remind me Friday" and the daily digest. UTC when unknown. Closes 09 open question 7. |

## 9. Amendments after the build review (owner, 2026-11-28)
Once most of this package was built, the build was compared with it. The owner decided the questions that comparison raised on 2026-11-28. These entries rank like the rest of this register. Where one replaces an earlier entry or section, that entry or section says so, and the files named in the last column have been updated to match.

### 9.1 Scope, structure and copy
| # | Topic | Decision | Owner |
|---|---|---|---|
| D20 | Costs ledger | **In scope, owner only** (00 §6 is amended). The aircraft owner keeps a ledger of what the aircraft costs: recorded spending and reserve estimates, by category, in the currency paid (currencies are never converted or added together), each optionally linked to a document, a logbook entry or an approved invoice; CSV import and export. A cost per measured hour is shown only when two verified readings on one meter fall inside the chosen period; dates are never extrapolated and ADS-B estimates are never used. **Owner only:** the sub-tab and its data are not rendered for editors or viewers, and the ledger never appears in a record room, a mechanic link, the dossier, the maintenance summary or the annual packet. The owner's own export and backups include it. It lives at Aircraft › Costs and never on Status. It is a maintained part of the product, not a frozen side feature. On the phone, changes need signal (D11). | 00 §6, 03 §4, 04 W-AIRCRAFT-06, 06 M-AIRCRAFT-07; API in `docs/owner-records-api.md` |
| D21 | Engine history | **Folds into Aircraft › Hours and engine.** There is no separate Engine history sub-tab. Hours and engine gains a second view, "Engine history" (web `/hours/engine`; phone: a group on M-AIRCRAFT-02), holding each engine's installation periods with the overhauls, cylinder replacements and compression tests recorded for it, plus the oil services, lab samples and top-offs that fall in each period. Compression readings found in entries stay listed on Oil analysis as well. A recorded engine event is an observation of what a source says; it never signs off maintenance and never changes a tracked item. The earlier `/engine-history` route redirects to `/hours/engine`. On the phone, recording an event needs signal. | 03 §4, §9, §10; 04 W-AIRCRAFT-01; 06 M-AIRCRAFT-02 |
| D22 | Aircraft sub-tabs | Editors and viewers see five: Hours and engine · Oil analysis · Equipment · W&B · Details. The owner sees a sixth, **Costs**, between W&B and Details. This is the only exception to the five-sub-tab limit in 03 §1 rule 1. | 03 §1, §4 |
| D23 | Document inbox | Not a seventh item in the Add menu; C6's six items stand on all three platforms. "Add a document" offers a second mode, **Upload for review**: originals go into the aircraft's document inbox, are read, proposed as logbook pages, an invoice, an oil analysis report or a plain document, and are approved into place by a person. Owners and editors upload; an editor sees only their own uploads; approving an invoice is owner only (it creates a D20 expense). Viewers do not see the inbox. | 03 §4, §9, §14; 04 W-DOCS-01 |
| D24 | AI reading stays free | No paid tier, sponsorship or paid allowance. The allowance (D8) and what happens when the shared daily ceiling is reached (reading pauses, pages wait, everything else keeps working, and typing a date by hand still works) are published in the product and on the public site. The owner's own key remains the way past the shared allowance. The launch ceiling and the number of warm server instances are operations settings, not product behaviour. | 00 §3.8 |
| D25 | Calendar feed | A private, revocable ICS calendar feed of an aircraft's **confirmed** due items (rule 2), web first. The feed URL carries a random token that the server stores only as a hash; revoking it stops the old URL at once, and a new one can be made. Events carry no alarms, so the feed adds no notifications beyond D7. Dates are the ones the due list states (calendar items on their due date, hours items on their projected "about" date) and the wording follows 12 §3. | 08 §2.10 |
| D26 | New-AD line | Opt-in, off by default. When a newly published AD names the aircraft's make and model, engine or propeller, one line is added to the existing daily email digest and one item to the in-app inbox. It is worded as something to check ("names your engine model; check whether it applies"), never as applying or as a compliance finding. There is no separate email or push, so D7's limits are unchanged. | 08 §2.10, 09 §3.11 |
| D27 | Credit on the authored-entry sticker | None. The sticker goes into the legal logbook, so it carries no MyTailLog credit. Credit lines stay on the maintenance summary and dossier footers only. | 04 W-BOOKS-11 |
| C11 | Overdue Verdict | With more than one item overdue, the Verdict names the oldest: "3 items are overdue. The oldest: transponder check, lapsed 173 days ago." Replaces the bare "{n} items are overdue." | 12 §4 |

### 9.2 Build, release and platform
| # | Topic | Decision | Owner |
|---|---|---|---|
| K5 | Native 2.0 release gate | The public store release of the native iOS and Android apps requires: the Hangar, Add an aircraft and first setup; Mark done, including the VOR check log with a typed signature; Settings with account deletion; offline search with online Ask; a disk cache for page images (D14); the minAppVersion gate (05 §29.2); and a staged rollout (App Store phased release; Play staged rollout with a halt on a vitals regression). **Web-only for 2.0**, and said so in the release notes: writing an authored entry, and page management. The remaining phase 6 platform extras ship in 2.0.x updates. Replaces 13 §6's "native parity gate". | 13 §4, §5, §6; 05 §29 |
| K6 | Upgrading from the Capacitor app | A final Capacitor release (1.7.2) ships 2 to 4 weeks before native iOS general availability. It syncs whenever the app comes to the foreground and keeps a visible count of changes still on the phone. On first launch the native apps detect the Capacitor database and file queues, tell the owner once, keep the files, and import unsent changes and held pages with one mapping shared in the core (05 §29.3). Old files are deleted only after every imported change is accepted or discarded. | 05 §29.3, 13 §6 |
| K7 | Capacitor sunset | 90 days after native general availability, the server stops accepting the Capacitor app's routes and returns a minAppVersion above its build. Usage is measured with first-party distinct-user counts per sync protocol and no device identifiers. Owners on iOS below 18 or Android below 10 use the web, which the store listings name as the supported path. Replaces the 2%-for-30-days rule in 05 §29.4. | 05 §29.4, 13 §6 |
| K8 | Web cut-over | **New accounts first.** D becomes the default for accounts created after a cut-over date, decided on the server from the account rather than the browser, once D has the phone-width shell, its own error and not-found pages, status-first setup and the CSV import wizard. Existing accounts keep their current choice, stored per user in `profile.preferences`, and "Switch back" stays. The default flips for everyone when the rest of the cut-over list is met (the source page reachable at every width, loading states, and a green end-to-end run with D as the default). v1 is removed two releases after that flip. Replaces "default-on at phase 6 start" in 13 §6. | 13 §2, §6 |
| K9 | One due engine; the public status API | `computeStatus` (09 §3.2) is the only TypeScript due source. v1 pages, the dashboard and the public API use it through an adapter that keeps their existing field names. `GET /api/v1/aircraft/{id}/airworthiness` keeps its path and fields and adds `nothing_overdue` and `as_of`. `summary.airworthy` is deprecated: it stays, with the same meaning as `nothing_overdue`, until MyFlightBook confirms it has moved to the new field, and is removed only then. There is no alias route. | 09 §4.15 |
| K10 | PDFs rendered on the server | Supersedes K3. The dossier, the maintenance summary, record room PDFs and the annual packet are rendered on the server from the same content as the screen, on light paper, with page citations. Print stylesheets stay for printing from the browser, and the phone's offline maintenance summary (05 §22) is unchanged. | 13 §5, §10; 07 F17 |
| K11 | Native version number | The native apps ship as **2.0.0**, with build numbers continuing from the Capacitor app's highest build. Capacitor import code ships in 2.x and is removed in 3.0. | 05 §29, 13 §6 |
| K12 | Test tools | The test layers in 13 §7.1 stay; the tools named there change to the ones in use: `node:test` (through `tsx`) with server-rendered markup checks for web unit and component tests, Playwright for web end-to-end, Swift Testing and XCUITest on iOS, JUnit with Robolectric and Compose UI tests on Android, and `kotlin.test` for the core on the JVM and the iOS simulator. Where a layer has no tool yet (axe in the browser, visual snapshots, native snapshot tests), the change that adds the layer picks the tool. | 13 §1, §7.1; 05 §28; 11 §14 |
| K13 | Security testing | Active security testing (a scheduled ZAP baseline and the penetration test plan) runs only against the existing test deployment and the test Supabase project, with seeded fake tenants. Never production and never real owner data. Runs are scheduled around MyFlightBook's partner testing on the same deployment. No new hosting is added for it. | 13 §7.3 |
| K14 | Native code layout, as built | Recorded so this package describes the build. iOS: one app target and a widget extension; the intents, share and notification extensions and the separate Swift packages in 05 §4.1 are not built. Android: `:app` and `:core-design`; map, widgets and features live in `:app`. Core: `domain`, `api`, `db`, `sync`, `framework`. No SKIE: Swift calls the core's plain Objective-C API and exchanges JSON strings. Android's page camera finds page edges with its own `PageFinder` instead of OpenCV. Android backs up nothing (`allowBackup="false"`; the keys are device-bound), so unsent work does not move to a new phone, and the sync line's count of waiting changes is the safeguard. | 05 §1, §4.1, §4.2, §6.2, §15, §31 |
| K15 | What the shared core owns, as built | The Kotlin Multiplatform core (`apps/core`: `domain`, `api`, `db`, `sync`, `framework`) owns what loses data or misstates what is due if two copies drift: the sync engine (pull, push, the outbox, access changes, the minAppVersion gate), `mirror.db` and `outbox.db` with the offline search index, the three-way conflict diff and its column aliases, the Capacitor import mapping (K6), Mark done's payload and new-due preview, the page-image cache rules, map layout and plan dates. Status stays the server's snapshot (09 §3.12): phones show unsent changes as "On this phone" and do not recompute due items; the Kotlin due engine is fixture-tested against the web and not called by either app. The online API clients are in `core:api` and used by Android; iOS has Swift ports of them. Presentation text, deep links and widget shaping are written per platform, Android first, with the shared fixtures where they exist. iOS reaches the core through `OfflineCore` with JSON strings and no SKIE (K14). New pure logic both phones need goes into the core, not the Android app module. | 05 §4.2, 09 §3.12 |
| K16 | Native tests and release CI for 2.0 | Replaces the snapshot and flow rows of 05 §28 for 2.0. **iOS:** Swift Testing unit tests; XCUITest on fixture screens; `RootFlowUITests`, which run the real app against a Debug-only URLProtocol stub inside the app (`MTL_UI_TEST_ROOT`; the core's sync session uses the same stub) for sign in by code, a change made offline that uploads after reconnect, and a conflict decided in M-SYS-01; `performAccessibilityAudit` with a baseline that only shrinks; all on one iPhone and one iPad simulator with the release Xcode (`project.yml` `xcodeVersion`), plus an unsigned Release archive on main. **Android:** JUnit, Robolectric and Compose tests on the JVM; instrumented smoke tests (links, WorkManager, widgets, Google's Accessibility Test Framework) on API 29 and 35 emulators nightly and on Android PRs; an R8 release bundle signed with a throwaway key and checked by `verify-release.py` on main. **No native snapshot tests in 2.0**: they would not fit the macOS job's time, and a tool is picked when the layer is added (K12). Camera flows (log a flight by photo, scan pages offline) need recorded frames and stay manual for 2.0, with the VoiceOver and TalkBack pass and the device matrix in `docs/release-2.0.md`. | 05 §28, §29.2; 13 §7.1 |
| K17 | Release pipeline, as built | No Xcode Cloud, fastlane or Gradle Play Publisher. iOS: `apps/ios/scripts/release.sh` archives and uploads to TestFlight with Xcode's account or an App Store Connect API key; the build number is a UTC timestamp. Android: `apps/android/scripts/release.sh` and `play.mjs` (the Play Developer API) upload a signed bundle as an internal draft and move it through internal, closed and the 5/20/50/100 staged rollout, with halt. `versionCode` lives in `app/build.gradle.kts` and continues above the Capacitor app's codes. The checklist, hold times and halt rules for 2.0 are in `docs/release-2.0.md`. | 05 §29.1, §29.2 |
