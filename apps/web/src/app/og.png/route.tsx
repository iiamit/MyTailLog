import { DEFAULT_CARD, ogImage } from "@/lib/og";

// GET /og.png: the site's default social preview card (GRO-03), drawn once at build from lib/og.tsx. Pages with
// their own card (AD models, guides) point at theirs; every other page inherits this one from the root layout.
export const runtime = "nodejs";
export const dynamic = "force-static";

export function GET() {
  return ogImage(DEFAULT_CARD, "public, max-age=86400");
}
