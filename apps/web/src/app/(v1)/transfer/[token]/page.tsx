import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { claimPreview, fmtDate, maskEmail } from "@/lib/pendingTransfer";
import { buttonClass } from "@/ui/Button";
import { acceptTransfer } from "./actions";
import { AcceptForm } from "./AcceptForm";

export const metadata = { title: "Accept an aircraft transfer — MyTailLog", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * The buyer's claim page (owner decision 3, 0195). Anyone holding the link sees which aircraft it is for and the
 * masked address it was sent to; accepting needs a signed-in account with exactly that email. Unknown links get one
 * answer, so the page can't be used to probe tokens.
 */
export default async function TransferClaimPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const preview = await claimPreview(createServiceClient(), token);
  if (preview.state === "invalid") return <Card title="This transfer link isn't valid." line="Check that you opened the whole link from the email, or ask the owner to send a new one." />;
  const { tail } = preview;
  if (preview.state === "claimed") return <Card title={`${tail} has already been accepted.`} line="If that was you, it's in your hangar." action={<Link href="/dashboard" className={buttonClass("secondary", "m")}>Open my hangar</Link>} />;
  if (preview.state === "cancelled") return <Card title="The owner cancelled this transfer." line={`${tail} stays with its current owner. Ask them if you expected it.`} />;
  if (preview.state === "expired") return <Card title="This transfer link has expired." line={`Ask the owner of ${tail} to send a new one.`} />;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const next = `/transfer/${token}`;
  const sentTo = maskEmail(preview.buyerEmail);
  if (!user) {
    return (
      <Card
        title={`${tail} is being transferred to you.`}
        line={`Its logbook index, scanned pages and records move to a free MyTailLog account in your name. Create an account or sign in with the address this link was sent to (${sentTo}), then accept it here. The link works until ${fmtDate(preview.expiresAt)}.`}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Link href={`/login?mode=create&next=${encodeURIComponent(next)}`} className={buttonClass("primary", "m")}>Make a free account</Link>
            <Link href={`/login?next=${encodeURIComponent(next)}`} className={buttonClass("secondary", "m")}>Sign in</Link>
          </div>
        }
      />
    );
  }
  if ((user.email ?? "").toLowerCase() !== preview.buyerEmail) {
    return (
      <Card
        title="This transfer is for a different email address."
        line={`You're signed in as ${user.email}. Sign out, then sign in or create an account with the address the link was sent to (${sentTo}).`}
      />
    );
  }
  return (
    <Card
      title={`Accept ${tail}?`}
      line={`${tail} and its records move to your account, ${user.email}. Its current owner's record room and mechanic links stop working. The paper logbooks remain the legal record.`}
      action={<AcceptForm action={acceptTransfer.bind(null, token)} tail={tail} />}
    />
  );
}

function Card({ title, line, action }: { title: string; line: string; action?: React.ReactNode }) {
  return (
    <div className="min-h-full bg-cover-2 px-4 py-16">
      <main className="mx-auto max-w-xl rounded-leaf bg-leaf px-7 py-10 text-center text-ink shadow-leaf">
        <h1 className="text-heading">{title}</h1>
        <p className="mt-2 text-body text-ink-2">{line}</p>
        {action && <div className="mt-6">{action}</div>}
      </main>
    </div>
  );
}
