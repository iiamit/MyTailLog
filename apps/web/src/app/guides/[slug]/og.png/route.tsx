import { GUIDES, guideBySlug } from "@/lib/guides";
import { guideCard, ogImage } from "@/lib/og";

// GET /guides/{slug}/og.png: a guide's social preview card (GRO-03), its title and description.
export const runtime = "nodejs";
export const dynamicParams = false;

/** Drawn once per guide at build. */
export function generateStaticParams() {
  return Object.keys(GUIDES).map((slug) => ({ slug }));
}

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const guide = guideBySlug((await params).slug);
  if (!guide) return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return ogImage(guideCard(guide));
}
