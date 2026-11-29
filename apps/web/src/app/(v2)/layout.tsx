import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import "../globals.css";
import { THEME_COOKIE, parseTheme, themeColorFor } from "@/lib/uiV2";
import { franklin, literata } from "@/app/fontsV2";
import { ServiceWorkerRegistrar } from "@/components/ServiceWorkerRegistrar";
import { OfflineWatch } from "@/ui/OfflineStrip";
import { Shortcuts } from "@/ui/Shortcuts";

export const metadata: Metadata = {
  metadataBase: new URL("https://mytaillog.com"),
  title: { default: "MyTailLog", template: "%s · MyTailLog" },
  manifest: "/manifest.webmanifest",
  // Signed-in screens only: nothing in this tree is meant for search engines.
  robots: { index: false, follow: false },
  // A pasted link still unfurls with the default card (/og.png, drawn in lib/og), as it did under the single root layout.
  openGraph: { siteName: "MyTailLog", images: [{ url: "/og.png", width: 1200, height: 630, alt: "MyTailLog" }] },
  twitter: { card: "summary_large_image", images: ["/og.png"] },
  itunes: { appId: "6795396758" },
};

/**
 * The browser chrome follows the binder's theme (web-gap §4.3): the leaf colour of the light or dark tokens, picked
 * by the owner's theme cookie, or by the system scheme when the owner left it on "Match system".
 */
export async function generateViewport(): Promise<Viewport> {
  return { width: "device-width", initialScale: 1, themeColor: themeColorFor(parseTheme((await cookies()).get(THEME_COOKIE)?.value)) };
}

/**
 * The root layout of the new design (03 §2). Its own <html>: only the two D voices load (01 §5), no v1 header,
 * announcement bar or dark class, and "Skip to the board" is the first stop in the focus order (11 §2).
 * tokens.css and v2.css apply inside [data-ui="v2"]; globals.css still carries Tailwind and the shared utilities.
 */
export default async function V2RootLayout({ children }: { children: React.ReactNode }) {
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang="en" data-ui="v2" data-theme={theme === "system" ? undefined : theme} className={`${franklin.variable} ${literata.variable}`}>
      <body>
        <div className="v2-root">
          <a
            href="#board-title"
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-leaf focus:px-3 focus:py-2"
          >
            Skip to the board
          </a>
          {children}
          <Shortcuts />
          <OfflineWatch />
        </div>
        <ServiceWorkerRegistrar />
      </body>
    </html>
  );
}
