// ===========================================================================
// The device record a phone sends to POST /api/push (05 §10.1): its token and platform, plus the app version, locale
// and IANA time zone it runs with. Pure, so it is unit-tested; app/api/push/route.ts stores it through
// register_device_token (migration 0210). Relative imports only: tests load this file outside Next.
//
// The extra fields are best effort: a value the server can't use (too long, not a version, not a zone this runtime
// knows) is stored as null rather than refusing the registration, because a phone that can't register gets no
// reminders at all. An older build that sends only token and platform keeps working.
// ===========================================================================

export const PUSH_PLATFORMS: ReadonlySet<string> = new Set(["ios", "android"]);

export type DeviceRecord = {
  token: string;
  platform: string;
  appVersion: string | null;
  locale: string | null;
  timeZone: string | null;
  /** The app installation id (0225): a lower-case UUID, null when the app didn't send one, false when it is malformed. */
  installation: string | null | false;
};

/** "2.0.0", "2.0.1 (108)", "2.1.0-beta.2": digits first, at most 32 characters. */
const VERSION = /^\d+(\.\d+){0,3}([-+. ][\w.()+ -]{0,20})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A BCP 47 tag as phones report it ("en-US", "pt-BR", "zh-Hant-TW", "en_GB" from older Android). */
const LOCALE = /^[A-Za-z]{2,8}([-_][A-Za-z0-9]{1,8}){0,4}$/;

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null);

export function deviceAppVersion(v: unknown): string | null {
  const s = text(v, 32);
  return s && VERSION.test(s) ? s : null;
}

export function deviceLocale(v: unknown): string | null {
  const s = text(v, 35);
  return s && LOCALE.test(s) ? s.replace(/_/g, "-") : null;
}

/** An IANA zone this runtime can use ("America/New_York", "UTC"); a custom offset or an unknown name is null. */
export function deviceTimeZone(v: unknown): string | null {
  const s = text(v, 64);
  if (!s || !/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(s)) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: s });
    return s;
  } catch {
    return null;
  }
}

/** The record from a request body, or null when the token is missing or unbounded. `platform` defaults to iOS (1.x). */
export function deviceRecord(body: unknown): DeviceRecord | null {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const token = typeof b?.token === "string" ? b.token.trim() : "";
  // FCM tokens are longer than APNs tokens. Bound both without assuming an exact provider format that could change.
  if (!token || token.length > 4096) return null;
  const platform = typeof b?.platform === "string" ? b.platform : "ios";
  // Optional for apps that have not updated; when sent it must be a UUID. Unlike the details above, a malformed id is
  // refused (false), not dropped: dropping it would register the token without the installation binding.
  const raw = b?.installation_id;
  const installation = raw == null ? null : typeof raw === "string" && UUID.test(raw) ? raw.toLowerCase() : false;
  return {
    token,
    platform,
    appVersion: deviceAppVersion(b?.appVersion),
    locale: deviceLocale(b?.locale),
    timeZone: deviceTimeZone(b?.timeZone),
    installation,
  };
}
