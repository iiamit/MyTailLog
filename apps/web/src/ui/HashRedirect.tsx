"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { hashRedirectTarget, type HashBoard } from "@/lib/legacyLinks";

/**
 * Takes over an old fragment link on this board (03 §10.2, "client"): browsers never send `#…`, so the page reads
 * it once on load and replaces the URL. Renders nothing.
 */
export function HashRedirect({ board, aircraftId }: { board: HashBoard; aircraftId: string }) {
  const router = useRouter();
  useEffect(() => {
    const to = hashRedirectTarget(board, aircraftId, window.location.hash);
    if (to) router.replace(to);
  }, [board, aircraftId, router]);
  return null;
}
