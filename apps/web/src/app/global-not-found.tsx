import type { Metadata } from "next";
import "./globals.css";
import NotFound from "./(v1)/not-found";

export const metadata: Metadata = { title: "No page here · MyTailLog", robots: { index: false } };

/**
 * Any address no route matches. The app has two root layouts, (v1) and (v2), so no single layout can frame this page:
 * it brings its own document and draws the public site's 404 (the same page notFound() shows in the v1 tree).
 */
export default function GlobalNotFound() {
  return (
    <html lang="en">
      <body>
        <NotFound />
      </body>
    </html>
  );
}
