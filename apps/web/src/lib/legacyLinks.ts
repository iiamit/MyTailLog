/**
 * Old links that the server cannot redirect on its own (03 §10).
 *
 * Browsers never send the `#fragment`, so a today's-design link such as `/aircraft/{id}/maintenance#item-{itemId}`
 * reaches the new design's board without it; the board reads `location.hash` on load and replaces the URL
 * ("client" in 03 §10.2). App links (`https://…/app/…`, 03 §10.3) opened in a browser are answered by a 307 to the
 * matching web route. Both mappings are pure so the redirect table can be tested.
 */

/** The boards that carry a client hash redirect, and the old link each one takes over. */
export type HashBoard = "maintenance-items" | "maintenance-ads" | "share";

const UUIDISH = /^[0-9a-f-]{8,}$/i;

/**
 * Where an old fragment link on a board goes, or null to stay put. `hash` is `location.hash` (with or without `#`).
 * - `/maintenance#item-{id}` (now on `/maintenance/items`) → `/status/item/mx:{id}`
 * - `/compliance#item-{id}` (now on `/maintenance/ads`) → `/maintenance/ads?ad={id}`
 * - `/share#delete-aircraft` → `/details#delete`
 */
export function hashRedirectTarget(board: HashBoard, aircraftId: string, hash: string): string | null {
  const h = decodeURIComponentSafe(hash.replace(/^#/, ""));
  const a = `/aircraft/${encodeURIComponent(aircraftId)}`;
  const item = /^item-([0-9a-zA-Z-]+)$/.exec(h);
  if (board === "maintenance-items" && item) return `${a}/status/item/${encodeURIComponent(`mx:${item[1]}`)}`;
  if (board === "maintenance-ads" && item) return `${a}/maintenance/ads?ad=${encodeURIComponent(item[1])}`;
  if (board === "share" && h === "delete-aircraft") return `${a}/details#delete`;
  return null;
}

const AUDIENCES = new Set(["ia", "buyer", "insurer", "people"]);

/**
 * `/share?room=Buyer#record-room` (the old dossier link): a `room` value that is not a room id is read as an
 * audience (03 §10.2). Returns the audience to select, or null when `room` is a real id or unknown.
 */
export function legacyRoomAudience(room: string | undefined | null): string | null {
  if (!room || UUIDISH.test(room)) return null;
  const v = room.trim().toLowerCase();
  return AUDIENCES.has(v) ? v : null;
}

/**
 * The web route for an app link opened in a browser (03 §10.3). `appPath` is the path after `/app` (it may start
 * with or without `/`). Anything not listed goes to the aircraft's Status, or the hangar when no aircraft is named.
 */
export function appLinkToWeb(appPath: string, search: URLSearchParams): string {
  const path = ("/" + appPath.replace(/^\/+/, "")).replace(/\/+$/, "");
  const m = /^\/aircraft\/([^/]+)(\/.*)?$/.exec(path);
  if (!m) return "/hangar";
  const id = m[1];
  if (!/^[0-9A-Za-z-]+$/.test(id)) return "/hangar";
  const a = `/aircraft/${id}`;
  const rest = m[2] ?? "";
  const q = (k: string) => search.get(k);
  const seg = (s: string) => encodeURIComponent(decodeURIComponentSafe(s));

  if (rest === "/status" || rest === "") return `${a}/status`;
  let r: RegExpExecArray | null;
  if ((r = /^\/status\/item\/([^/]+)$/.exec(rest))) return `${a}/status/item/${seg(r[1])}`;
  if (rest === "/status/plan") {
    const date = q("date");
    return /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? `${a}/status/plan?date=${date}` : `${a}/status/plan`;
  }
  if ((r = /^\/status\/visit\/([^/]+)$/.exec(rest))) {
    const v = decodeURIComponentSafe(r[1]);
    return `${a}/status/plan?visit=${encodeURIComponent(UUIDISH.test(v) || v.startsWith("sugg:") ? v : `sugg:${v}`)}`;
  }
  if (rest === "/books/map") {
    const at = q("at");
    const y = /^(\d{4})-\d{2}-\d{2}$/.exec(at ?? "");
    if (y) {
      const mm = at!.slice(5, 7);
      return `${a}/logbooks/map?from=${Number(y[1]) - 2}-${mm}&to=${Number(y[1]) + 2}-${mm}`;
    }
    return `${a}/logbooks/map`;
  }
  if (rest === "/books/review") {
    const batch = q("batch");
    return batch ? `${a}/logbooks/review?batch=${encodeURIComponent(batch)}` : `${a}/logbooks/review`;
  }
  if ((r = /^\/books\/entry\/([^/]+)$/.exec(rest))) return `${a}/logbooks/entries/${seg(r[1])}`;
  if ((r = /^\/maint\/squawk\/([^/]+)$/.exec(rest))) return `${a}/maintenance/squawks?squawk=${seg(r[1])}`;
  if (rest === "/share") return `${a}/share`;
  return `${a}/status`;
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
