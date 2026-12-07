// ===========================================================================
// Transactional email via the Resend HTTP API (no SDK, no new dependency).
// Best-effort: a missing key or an API failure logs and returns false so the
// caller (the daily cron) never crashes on a delivery problem.
// ===========================================================================

// Must be an address on a Resend-verified domain. We verified the `send.`
// subdomain, so send from there by default; override via EMAIL_FROM if you later
// verify the root domain.
const FROM = process.env.EMAIL_FROM || "MyTailLog <noreply@send.mytaillog.com>";

export async function sendEmail(opts: {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  /** Keep durable send claims when the provider may have accepted the message. */
  throwOnUncertain?: boolean;
}): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.error("[email] RESEND_API_KEY not set — skipping send");
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        ...(opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: FROM, to: opts.to, subject: opts.subject, html: opts.html,
        ...(opts.text ? { text: opts.text } : {}),
        ...(opts.replyTo ? { reply_to: opts.replyTo } : {}),
        ...(opts.headers ? { headers: opts.headers } : {}),
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "response body unavailable");
      console.error(`[email] Resend failed (${res.status}): ${body.slice(0, 200)}`);
      if (opts.throwOnUncertain && res.status >= 500) throw new Error(`Email outcome is uncertain (${res.status}).`);
      return false;
    }
    return true;
  } catch (e) {
    console.error(`[email] Resend request error: ${(e as Error).message}`);
    if (opts.throwOnUncertain) throw e;
    return false;
  }
}
