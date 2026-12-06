/**
 * Direction D ("ui_v2") routing. From phase 6 the new design is the default (13-build-plan §6); an owner who chose
 * "Switch back" carries UI_COOKIE=v1 and keeps the current design. The proxy rewrites the URLs the new design covers
 * to the internal /v2 tree, so v1 and v2 share every public URL (03 §9). Everything not covered keeps rendering v1.
 */
export const WEB_DESIGN_START = Date.parse("2026-12-09T15:00:00Z");
export const WEB_DESIGN_END = Date.parse("2027-01-09T15:00:00Z");
export const webDesignLaunched = (now = Date.now()) => now >= WEB_DESIGN_START;
export const classicDesignAvailable = (now = Date.now()) => now < WEB_DESIGN_END;
const designEpoch = (now: number) => now < WEB_DESIGN_START ? "" : now < WEB_DESIGN_END ? ".launch" : ".only";

export const UI_COOKIE = "mtl_ui";
export const THEME_COOKIE = "mtl_theme";
export const UI_COOKIE_MAX_AGE_S = 60 * 60 * 24 * 365;

/**
 * The cut-over switch. On: everyone without a choice sees the new design. Set UI_V2_DEFAULT=off in the server
 * environment (or change this line) to make the current design the default again; a browser's own choice still wins.
 */
export const UI_V2_DEFAULT = process.env.UI_V2_DEFAULT !== "off";

/** Whether this browser gets the new design: its own choice first ("Try the new design" / "Switch back"), then the default. */
export function wantsV2(cookie: string | undefined, byDefault = UI_V2_DEFAULT): boolean {
  const { choice } = parseLegacy(cookie);
  return choice === "v2" || (choice !== "v1" && byDefault);
}

// --- The owner's choice follows the owner, and new accounts can start in D ----------------------
//
// The choice lives in profile.preferences.ui_design / ui_theme. The browser keeps a cache of it in DESIGN_COOKIE,
// bound to the signed-in user and re-read daily, so a choice made on another device arrives within a day and a
// fresh browser picks it up on its first request. A legacy UI_COOKIE ("Try the new design" before the choice
// moved to the profile, or a choice made while signed out) is copied into the profile once and then dropped.

export type DesignChoice = "v1" | "v2";

/** Cache of the owner's design choice: `<v1|v2|auto>.<user tag>`. "auto" means no choice: the server default. */
export const DESIGN_COOKIE = "mtl_design";
export const DESIGN_CACHE_MAX_AGE_S = 60 * 60 * 24;

/**
 * Accounts created on or after this instant get the new design by default; existing owners keep the
 * current one. An ISO date (midnight UTC) or date-time. Unset or unreadable: off. Setting it is an owner action.
 */
export function parseCutover(value: string | undefined): number | null {
  const s = value?.trim();
  if (!s || !/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) return null;
  const t = Date.parse(s.includes("T") ? s : `${s}T00:00:00Z`);
  return Number.isFinite(t) ? t : null;
}
export const UI_V2_NEW_ACCOUNTS_SINCE = parseCutover(process.env.UI_V2_NEW_ACCOUNTS_SINCE);

export const parseChoice = (v: unknown): DesignChoice | null => (v === "v1" || v === "v2" ? v : null);

/**
 * UI_COOKIE written by POST /api/ui when the profile could not take the choice (signed out, or the write failed):
 * `<v1|v2>!`. The mark says the browser's choice is newer than the profile's, so the next signed-in request copies
 * it over the saved one instead of letting an older saved choice win. A plain `v1`/`v2` is a stale pre-profile
 * cookie, which the saved choice beats.
 */
export const pendingChoice = (choice: DesignChoice, now = Date.now()) => `${choice}!${now >= WEB_DESIGN_START ? now : ""}`;
function pendingChoiceTime(value: string | undefined, now: number): number {
  const timestamp = Number(/^(?:v1|v2)!(\d+)$/.exec(value ?? "")?.[1]);
  return Number.isSafeInteger(timestamp) && timestamp >= WEB_DESIGN_START && timestamp <= now ? timestamp : 0;
}
export function parseLegacy(v: string | undefined): { choice: DesignChoice | null; pending: boolean } {
  const match = /^(v1|v2)!(?:\d+)?$/.exec(v ?? "");
  const pending = !!match;
  const choice = parseChoice(match ? match[1] : v);
  return { choice, pending: pending && choice !== null };
}

/**
 * The one decision: an explicit choice always wins ("Switch back" keeps v1), then the global default, then the
 * new-account cohort default.
 */
export function decideV2(o: {
  choice: DesignChoice | null;
  accountCreatedAt: string | null | undefined;
  globalDefault?: boolean;
  newAccountsSince?: number | null;
}): boolean {
  if (o.choice) return o.choice === "v2";
  if (o.globalDefault ?? UI_V2_DEFAULT) return true;
  const since = o.newAccountsSince === undefined ? UI_V2_NEW_ACCOUNTS_SINCE : o.newAccountsSince;
  if (since == null || !o.accountCreatedAt) return false;
  const created = Date.parse(o.accountCreatedAt);
  return Number.isFinite(created) && created >= since;
}

const userTag = (userId: string) => userId.replace(/-/g, "").slice(0, 12);

export function designCacheValue(choice: DesignChoice | null, userId: string, now = Date.now()): string {
  return `${choice ?? "auto"}.${userTag(userId)}${designEpoch(now)}`;
}

/** The cached choice for this user, or undefined on a miss (no cookie, another user's, or malformed). */
export function readDesignCache(value: string | undefined, userId: string, now = Date.now()): DesignChoice | null | undefined {
  const epoch = designEpoch(now);
  if (epoch && !value?.endsWith(epoch)) return undefined;
  const raw = epoch ? value?.slice(0, -epoch.length) : value;
  const m = /^(v1|v2|auto)\.([0-9a-f]+)$/i.exec(raw ?? "");
  if (!m || m[2] !== userTag(userId)) return undefined;
  return parseChoice(m[1]);
}

export type DesignPrefs = { ui_design?: unknown; ui_theme?: unknown; ui_design_chosen_at?: unknown; ui_design_rollout?: unknown; ui_design_welcome?: unknown } & Record<string, unknown>;
export type CookieWrite = { name: string; value: string; maxAge: number; httpOnly: boolean };

/**
 * Which design a signed-in request gets, and the cookies to write. Reads the profile only on a cache miss.
 * `loadPrefs` resolves to null for a profile without preferences and undefined when the read failed.
 */
export async function resolveDesign(o: {
  userId: string;
  accountCreatedAt: string | null | undefined;
  cache: string | undefined;
  legacy: string | undefined;
  theme: string | undefined;
  loadPrefs: () => Promise<DesignPrefs | null | undefined>;
  savePrefs: (patch: DesignPrefs) => Promise<boolean>;
  globalDefault?: boolean;
  newAccountsSince?: number | null;
  now?: number;
}): Promise<{ v2: boolean; set: CookieWrite[]; remove: string[] }> {
  const now = o.now ?? Date.now();
  const launched = now >= WEB_DESIGN_START;
  const decide = (choice: DesignChoice | null) =>
    launched ? (now >= WEB_DESIGN_END || choice !== "v1") : decideV2({ choice, accountCreatedAt: o.accountCreatedAt, globalDefault: o.globalDefault, newAccountsSince: o.newAccountsSince });
  const cached = readDesignCache(o.cache, o.userId, now);
  if (cached !== undefined) return { v2: decide(cached), set: [], remove: [] };

  const { choice: legacy, pending } = parseLegacy(o.legacy);
  const prefs = await o.loadPrefs().catch(() => undefined);
  // The profile could not be read: decide from what the browser has and try again on the next request.
  if (prefs === undefined) return { v2: decide(launched && pendingChoiceTime(o.legacy, now) < WEB_DESIGN_START ? "v2" : legacy), set: [], remove: [] };

  const saved = parseChoice(prefs?.ui_design);
  const savedTheme = prefs?.ui_theme === "system" || prefs?.ui_theme === "light" || prefs?.ui_theme === "dark" ? prefs.ui_theme : null;
  const patch: DesignPrefs = {};
  // A pending browser choice is newer than the saved one; a plain legacy cookie only fills an empty profile.
  if (legacy && (pending ? saved !== legacy : !saved)) patch.ui_design = legacy;
  if (pendingChoiceTime(o.legacy, now)) patch.ui_design_chosen_at = new Date(pendingChoiceTime(o.legacy, now)).toISOString();
  if (!savedTheme && o.theme !== undefined) patch.ui_theme = parseTheme(o.theme);
  let choice = pending ? legacy : saved ?? legacy;
  if (launched && prefs?.ui_design_rollout !== "2026-12") {
    const alreadyNew = decideV2({ choice, accountCreatedAt: o.accountCreatedAt, globalDefault: o.globalDefault, newAccountsSince: o.newAccountsSince });
    const chosenAt = pendingChoiceTime(o.legacy, now) || (typeof prefs?.ui_design_chosen_at === "string" ? Date.parse(prefs.ui_design_chosen_at) : 0);
    if (chosenAt < WEB_DESIGN_START || !Number.isFinite(chosenAt)) {
      choice = "v2";
      patch.ui_design = "v2";
    }
    patch.ui_design_rollout = "2026-12";
    patch.ui_design_welcome = !alreadyNew && chosenAt < WEB_DESIGN_START && (!o.accountCreatedAt || Date.parse(o.accountCreatedAt) < WEB_DESIGN_START);
  }
  const migrated = Object.keys(patch).length ? await o.savePrefs(patch).catch(() => false) : true;

  const set: CookieWrite[] = [];
  const remove: string[] = [];
  // A browser choice the profile does not hold yet stays in the browser until the copy succeeds.
  if ((!patch.ui_design && !patch.ui_design_rollout) || migrated) {
    set.push({ name: DESIGN_COOKIE, value: designCacheValue(choice, o.userId, now), maxAge: DESIGN_CACHE_MAX_AGE_S, httpOnly: true });
    if (o.legacy !== undefined) remove.push(UI_COOKIE);
  }
  if (savedTheme && savedTheme !== o.theme) set.push({ name: THEME_COOKIE, value: savedTheme, maxAge: UI_COOKIE_MAX_AGE_S, httpOnly: false });
  return { v2: decide(choice), set, remove };
}

export type Section = "status" | "books" | "maint" | "aircraft" | "docs" | "share" | "setup";
export type Theme = "system" | "light" | "dark";

/** First path segment under /aircraft/[id] → the binder section it belongs to (03 §4). */
const SEGMENT_SECTION: Record<string, Section> = {
  status: "status",
  setup: "status",
  logbooks: "books",
  ask: "books",
  maintenance: "maint",
  hours: "aircraft",
  oil: "aircraft",
  equipment: "aircraft",
  "weight-balance": "aircraft",
  details: "aircraft",
  documents: "docs",
  inbox: "docs",
  costs: "aircraft",
  share: "share",
};

export function sectionFor(segment: string | null | undefined): Section | null {
  return (segment && SEGMENT_SECTION[segment]) || null;
}

// Per-aircraft paths the v2 tree serves. The section landings exist for every section from phase 0; deeper
// screens are added here as their phase lands, so an unbuilt screen keeps working in v1.
const V2_AIRCRAFT =
  /^\/aircraft\/([^/]+)(?:\/(?:status|setup|logbooks|ask|maintenance|hours|oil|equipment|weight-balance|details|documents|inbox|costs|share)|\/hours\/engine|\/status\/(?:plan|item\/[^/]+)|\/share\/(?:dossier|summary)|\/logbooks\/(?:map|list|pages|add|first-read|review(?:\/[^/]+)?|entries\/[^/]+)|\/maintenance\/(?:items|ads(?:\/find)?|squawks|annual|records-check)|\/maintenance\/annual\/packet)?\/?$/;

// Account-level screens (03 §9.2), new in the v2 tree.
const V2_ACCOUNT = /^\/(?:hangar|account(?:\/(?:settings|data))?|aircraft\/new)\/?$/;

// Per-aircraft pages the current design's own tree, app/(v1)/aircraft/[id], still serves (test/v2-not-found.test.ts
// checks this against the folders). The /aircraft/<id>/... addresses neither tree serves go to the new design's Not found.
const V1_AIRCRAFT =
  /^\/aircraft\/[^/]+(?:\/(?:annual|ask|audit|capture|compliance(?:\/explore)?|details|documents|duplicates|entries\/[^/]+|equipment|export|import|maintenance|meters|oil-analysis|pages(?:\/[^/]+\/review)?|prebuy|review|share|squawks|start|status|summary|timeline|upload|weight-balance))?\/?$/;

/** The internal /v2 path for a request, or null when v1 should render it. */
export function v2Rewrite(pathname: string): string | null {
  const path = pathname.replace(/\/$/, "");
  if (V2_ACCOUNT.test(pathname)) return `/v2${path}`;
  const m = V2_AIRCRAFT.exec(pathname);
  if (m) return m[1] === "enroll" || m[1] === "new" ? null : `/v2${path}`;
  // A typo or a stale link inside an aircraft (or under the hangar or account) that no route serves: the new design
  // draws its own Not found (the binder's, with "Go to {tail}") instead of the public site's 404.
  const deeper = /^\/aircraft\/([^/]+)\/./.exec(pathname);
  if (deeper && deeper[1] !== "enroll" && deeper[1] !== "new" && !V1_AIRCRAFT.test(pathname)) return `/v2${path}`;
  if (/^\/(?:hangar|account)\/./.test(pathname)) return `/v2${path}`;
  return null;
}

// Index addresses that only send the owner on to a board (03 §9.3, 307). The proxy answers them itself: the binder's
// loading.tsx streams every page under it, so a redirect() inside the page would arrive as a 200 and a client redirect.
const V2_INDEX: Record<string, string> = { "": "status", logbooks: "logbooks/map", maintenance: "maintenance/items" };

/** Where a new-design index address sends the owner (a 307 in the proxy), or null. */
export function v2IndexRedirect(pathname: string): string | null {
  if (pathname === "/account" || pathname === "/account/") return "/account/settings";
  const m = /^\/aircraft\/([^/]+)(?:\/(logbooks|maintenance))?\/?$/.exec(pathname);
  if (!m || m[1] === "enroll" || m[1] === "new") return null;
  return `/aircraft/${m[1]}/${V2_INDEX[m[2] ?? ""]}`;
}

// Today's routes the new design fully replaces (03 §10.1–10.2).
const ACCOUNT_MOVES: Record<string, string> = {
  "/dashboard": "/hangar",
  "/aircraft/enroll": "/aircraft/new",
  "/profile": "/account/settings",
  "/profile/credentials": "/account/settings#signing",
};
const AIRCRAFT_MOVES: Record<string, string> = {
  start: "setup", // W-SETUP-01 reads the last annual from a photographed page too
  compliance: "maintenance/ads",
  "compliance/explore": "maintenance/ads/find",
  squawks: "maintenance/squawks",
  capture: "logbooks/add?capture=1",
  upload: "logbooks/add",
  pages: "logbooks/pages",
  review: "logbooks/review",
  meters: "hours",
  "oil-analysis": "oil",
  timeline: "logbooks/map",
  duplicates: "maintenance/records-check",
  audit: "maintenance/records-check",
  annual: "maintenance/annual",
  summary: "share/summary",
  prebuy: "share/dossier",
  "engine-history": "hours/engine", // 14 D21: Engine history is a view of Hours and engine
};

/** Where a v1 URL lives in the new design (temporary redirect), or null when it is unchanged or not covered yet. */
export function v1ToV2(pathname: string, search: URLSearchParams): string | null {
  const path = pathname.replace(/\/$/, "") || "/";
  // Add an aircraft keeps its query: an AD page's make and model ride along (GRO-05).
  if (path === "/aircraft/enroll" && search.toString()) return `/aircraft/new?${search}`;
  if (path === "/profile" && search.has("backup")) return `/account/data?${search}#backups`;
  if (ACCOUNT_MOVES[path]) return ACCOUNT_MOVES[path];
  const m = /^\/aircraft\/([^/]+)\/(.+)$/.exec(path);
  if (!m || m[1] === "enroll" || m[1] === "new") return null;
  const a = `/aircraft/${m[1]}`;
  const rest = m[2];
  if (rest === "export") return `/account/data?aircraft=${encodeURIComponent(m[1])}#export`;
  if (rest === "import") return `/account/data?aircraft=${encodeURIComponent(m[1])}#import`; // the CSV wizard (W-ACCOUNT-01)
  if (rest === "entries/new") return `${a}/logbooks/entries/new${search.toString() ? `?${search}` : ""}`;
  const entry = search.get("entry");
  if (rest === "timeline" && entry) return `${a}/logbooks/map?stop=${encodeURIComponent(entry)}`;
  if (AIRCRAFT_MOVES[rest]) return `${a}/${AIRCRAFT_MOVES[rest]}`;
  const page = /^pages\/([^/]+)\/review$/.exec(rest);
  if (page) return `${a}/logbooks/review/${page[1]}`;
  const one = /^entries\/([^/]+)$/.exec(rest);
  if (one && one[1] !== "new") return `${a}/logbooks/entries/${one[1]}`;
  return null;
}

/** The current design's page for a URL that exists only in the new design, for owners who switched back. */
export function v2ToV1(pathname: string, search: URLSearchParams): string | null {
  const path = pathname.replace(/\/$/, "") || "/";
  if (path === "/hangar") return "/dashboard";
  if (path === "/aircraft/new") return search.toString() ? `/aircraft/enroll?${search}` : "/aircraft/enroll";
  if (path === "/account" || path === "/account/settings") return "/profile";
  if (path === "/account/data") {
    const id = search.get("aircraft");
    return id ? `/aircraft/${encodeURIComponent(id)}/export` : "/profile";
  }
  if (/^\/(?:hangar|account)\//.test(path)) return "/dashboard";
  const m = /^\/aircraft\/([^/]+)\/(.+)$/.exec(path);
  if (!m || m[1] === "enroll" || m[1] === "new") return null;
  // A page the current design serves itself keeps rendering it.
  if (V1_AIRCRAFT.test(path)) return null;
  const a = `/aircraft/${m[1]}`;
  const rest = m[2];
  if (V2_TO_V1_AIRCRAFT[rest] !== undefined) return V2_TO_V1_AIRCRAFT[rest] ? `${a}/${V2_TO_V1_AIRCRAFT[rest]}` : a;
  if (rest === "logbooks/map" || rest === "logbooks/list") {
    const stop = search.get("stop");
    return stop ? `${a}/timeline?entry=${encodeURIComponent(stop)}` : `${a}/timeline`;
  }
  if (rest === "logbooks/add") return search.get("capture") === "1" ? `${a}/capture` : `${a}/upload`;
  if (rest === "logbooks/entries/new") {
    const corrects = search.get("corrects");
    return corrects ? `${a}/entries/new?corrects=${encodeURIComponent(corrects)}` : `${a}/entries/new`;
  }
  let r: RegExpExecArray | null;
  if ((r = /^logbooks\/review\/([^/]+)$/.exec(rest))) return `${a}/pages/${r[1]}/review`;
  if ((r = /^logbooks\/entries\/([^/]+)$/.exec(rest))) return `${a}/entries/${r[1]}`;
  if ((r = /^status\/item\/([^/]+)$/.exec(rest))) {
    let key = r[1];
    try {
      key = decodeURIComponent(key);
    } catch {
      // a malformed escape: match the raw text
    }
    if (key.startsWith("mx:")) return `${a}/maintenance#item-${key.slice(3)}`;
    if (key.startsWith("ad:")) return `${a}/compliance#item-${key.slice(3)}`;
    return `${a}/status`;
  }
  // Any other new-design page of an aircraft (a typo, or a screen with no counterpart): the aircraft's overview, not a 404.
  return a;
}

/**
 * New-design pages of an aircraft with no page of the same address in the current design, and the current design's
 * closest page ("" is the aircraft overview). The rest are mapped in v2ToV1.
 */
const V2_TO_V1_AIRCRAFT: Record<string, string> = {
  setup: "start",
  "status/plan": "status",
  logbooks: "timeline",
  "logbooks/pages": "pages",
  "logbooks/first-read": "pages",
  "logbooks/review": "review",
  "maintenance/items": "maintenance",
  "maintenance/ads": "compliance",
  "maintenance/ads/find": "compliance/explore",
  "maintenance/squawks": "squawks",
  "maintenance/annual": "annual",
  "maintenance/annual/packet": "annual",
  "maintenance/records-check": "audit",
  hours: "meters",
  "engine-history": "meters",
  oil: "oil-analysis",
  costs: "",
  inbox: "documents",
  "share/dossier": "prebuy",
  "share/summary": "summary",
};

export function parseTheme(value: string | undefined): Theme {
  return value === "light" || value === "dark" ? value : "system";
}

/**
 * The leaf colour (color.leaf in tokens.json, light and com.mytaillog.dark) of each theme: the browser chrome matches
 * the binder's paper, not v1's fixed cockpit #0a0d13.
 */
export const LEAF_COLOR = { light: "#ffffff", dark: "#1c1e23" } as const;

/** `<meta name="theme-color">` for a theme: one colour when the owner chose one, a light/dark pair for "Match system". */
export function themeColorFor(theme: Theme): string | { media: string; color: string }[] {
  if (theme !== "system") return LEAF_COLOR[theme];
  return [
    { media: "(prefers-color-scheme: light)", color: LEAF_COLOR.light },
    { media: "(prefers-color-scheme: dark)", color: LEAF_COLOR.dark },
  ];
}

/**
 * A same-origin relative path, or the fallback. The one guard for every post-sign-in and opt-in redirect.
 * Control characters are refused outright: the URL parser drops tabs and newlines, so a slash, a tab
 * and "/evil" would otherwise resolve as "//evil", another host. A backslash is refused anywhere (browsers read it as "/").
 */
export function safeNext(next: string | null | undefined, fallback = "/dashboard"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return fallback;
  if (/[\x00-\x1f\x7f\\]/.test(next)) return fallback;
  return next;
}
