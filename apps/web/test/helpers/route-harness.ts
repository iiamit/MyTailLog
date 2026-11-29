// Loads Next.js route handlers outside Next: `server-only` becomes an empty module and `next/headers` reads a cookie
// jar the test sets per request, so a cookie-session route sees the same fake Supabase session as a Bearer one.
// Import this module before any route module.
import { registerHooks } from "node:module";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { FAKE_URL, type FakeUser } from "./fake-supabase";

type Cookie = { name: string; value: string };
const jar: { cookies: Cookie[] } = { cookies: [] };
(globalThis as Record<string, unknown>).__mtlCookieJar = jar;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: "mtl-fake:server-only", format: "commonjs", shortCircuit: true };
    if (specifier === "next/headers") return { url: "mtl-fake:next-headers", format: "commonjs", shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === "mtl-fake:server-only") return { format: "commonjs", source: "", shortCircuit: true };
    if (url === "mtl-fake:next-headers")
      return {
        format: "commonjs",
        shortCircuit: true,
        source: `
const jar = globalThis.__mtlCookieJar;
const store = {
  getAll: () => jar.cookies.slice(),
  get: (n) => jar.cookies.find((c) => c.name === n),
  has: (n) => jar.cookies.some((c) => c.name === n),
  set: (n, v) => { const name = typeof n === "string" ? n : n.name; const value = typeof n === "string" ? v : n.value;
    jar.cookies = jar.cookies.filter((c) => c.name !== name).concat(value ? [{ name, value }] : []); },
  delete: (n) => { jar.cookies = jar.cookies.filter((c) => c.name !== n); },
};
exports.cookies = async () => store;
exports.headers = async () => new Headers();
exports.draftMode = async () => ({ isEnabled: false });
`,
      };
    return next(url, context);
  },
});

/** The @supabase/ssr session cookie for a fake user (sb-<project ref>-auth-token, base64url JSON). */
export function sessionCookie(user: FakeUser): Cookie {
  const ref = new URL(FAKE_URL).hostname.split(".")[0];
  const session = {
    access_token: user.token, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: "fake-refresh", user: { id: user.id, email: user.email, aud: "authenticated", role: "authenticated" },
  };
  return { name: `sb-${ref}-auth-token`, value: "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url") };
}

export function setCookies(cookies: Cookie[]) {
  jar.cookies = cookies;
}


export const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

export type RouteFile = { file: string; route: string; params: string[] };

/** Every route.ts under src/app/api, as its URL pattern (`/api/aircraft/[id]/blob`). */
export function apiRoutes(root: string): RouteFile[] {
  const out: RouteFile[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name === "route.ts" || name === "route.js") {
        const rel = relative(root, dir).split(sep).filter((s) => !/^\(.*\)$/.test(s)); // route groups do not change URLs
        const route = "/api/" + rel.join("/");
        out.push({ file: p, route: route.replace(/\/$/, ""), params: rel.filter((s) => s.startsWith("[")).map((s) => s.replace(/^\[(\.\.\.)?|\]$/g, "")) });
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.route.localeCompare(b.route));
}
