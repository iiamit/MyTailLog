/** A first useful record, separate from the whole-logbook First read summary. */
export type FirstPageState = "add" | "read" | "review" | "done";
export type FirstPageGuide = { state: FirstPageState; href: string; action: string; detail: string };
export type FirstPageEvidence = {
  confirmed: { id: string } | null;
  awaitingReview: { page_id: string | null } | null;
  unread: { id: string; logbook_id: string; extraction_status: string } | null;
};

export function firstPageGuide(aircraftId: string, evidence: FirstPageEvidence, modern = true): FirstPageGuide {
  const a = `/aircraft/${aircraftId}`;
  if (evidence.confirmed) return {
    state: "done", action: "See your entry on the map",
    href: modern ? `${a}/logbooks/map?stop=${encodeURIComponent(evidence.confirmed.id)}` : `${a}/timeline?entry=${encodeURIComponent(evidence.confirmed.id)}`,
    detail: "You have a reviewed entry linked to its scanned page. Add more history whenever you are ready; the paper logbook remains the legal record.",
  };
  if (evidence.awaitingReview?.page_id) return {
    state: "review", action: "Review your first entry",
    href: modern ? `${a}/logbooks/review/${evidence.awaitingReview.page_id}` : `${a}/pages/${evidence.awaitingReview.page_id}/review`,
    detail: "Your page has been read. Check the date, hours and work against the scan, correct anything that needs it, then confirm one entry. AI output is unverified until you review it.",
  };
  if (evidence.unread) {
    const status = evidence.unread.extraction_status;
    return {
      state: "read", action: status === "failed" ? "Open your saved page" : "Check your page",
      href: modern ? `${a}/logbooks/pages?vol=${evidence.unread.logbook_id}&page=${evidence.unread.id}` : `${a}/pages`,
      detail: status === "waiting_allowance"
        ? "Your page is saved and waiting for reading allowance. Open it to check the allowance and next step; you do not need to upload it again."
        : status === "failed"
          ? "Your original page is saved, but reading stopped. Open it to see the reason and retry when it is resolved; do not upload a duplicate."
          : status === "pending"
            ? "Your page is saved. Open it and choose Read page when you are ready. Reading uses your AI allowance."
            : "Your page is queued or being read. Check its status, then review one entry when it is ready. You can leave and come back.",
    };
  }
  return {
    state: "add", action: "Photograph one page",
    href: modern ? `${a}/logbooks/add?book=airframe&capture=1` : `${a}/capture`,
    detail: "Start with the page containing your last annual, or another recent maintenance entry. Keep all four corners and the signature readable. One page is enough to start; you can add the rest later.",
  };
}
