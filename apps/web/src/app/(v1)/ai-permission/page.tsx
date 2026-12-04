import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PublicRoot } from "@/components/public/PublicRoot";
import { createClient } from "@/lib/supabase/server";
import { hasPlatformAiConsent } from "@/lib/extraction/aiConsent";
import { safeNext } from "@/lib/uiV2";
import { PermissionForm } from "./PermissionForm";

export const metadata: Metadata = { title: "Complete your signup", robots: { index: false, follow: false } };

export default async function AiPermissionPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next, "/hangar");
  const destination = next.startsWith("/ai-permission") ? "/hangar" : next;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(destination)}`);
  if (await hasPlatformAiConsent(user.id)) redirect(destination);
  return <PublicRoot><main id="main-content" className="mx-auto w-full max-w-xl px-4 py-8 md:py-16">
    <section className="rounded-leaf bg-leaf p-6 text-ink shadow-leaf">
      <h1 id="board-title" className="text-heading">Complete your signup</h1>
      <p className="mt-2 text-body text-ink-2">Before you use MyTailLog, review how its AI features process your records.</p>
      <PermissionForm next={destination} userId={user.id} />
    </section>
  </main></PublicRoot>;
}
