import { toNode, toFetchResponse } from "@/lib/oauth/bridge";
import { getOAuthProvider } from "@/lib/oauth/provider";
import { createClient } from "@/lib/supabase/server";
import { publicOrigin } from "@/lib/publicOrigin";
import { createServiceClient } from "@/lib/supabase/service";
import { sendEmail } from "@/lib/email";
import { grantNoticeEmail, redirectHost, wantsAccountWide } from "@/lib/oauth/consent";

// Handles the consent form submission: resolves the oidc login+consent
// interaction and records the per-aircraft grant (the Resource Server's authz
// boundary). oidc-provider needs Node req/res, so this is a route handler, not
// a server action.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ uid: string }> }): Promise<Response> {
  const { uid } = await params;
  try {
    return await decide(request, uid);
  } catch (err) {
    // A one-time consent interaction that's already been completed or has expired
    // (e.g. a Back-button re-submit) makes interactionDetails/interactionFinished
    // throw. Send them to the consent page's friendly "expired" state instead of
    // a raw 500 — and log the real error so a genuine server-side failure in the
    // authorize→consent→redirect chain is diagnosable (not swallowed).
    console.error("[oidc] consent decide failed:", err);
    return Response.redirect(new URL(`/oauth/consent/${uid}`, publicOrigin(request)), 303);
  }
}

async function decide(request: Request, uid: string): Promise<Response> {
  const form = await request.clone().formData();
  const approve = form.get("decision") === "approve";
  const aircraftIds = form.getAll("aircraft").map(String).filter(Boolean);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { req, res } = toNode(request);
  const provider = getOAuthProvider();
  const details = await provider.interactionDetails(req, res);

  if (!user) {
    // Session lapsed between rendering and submitting — bounce to login.
    return Response.redirect(new URL(`/login?next=/oauth/consent/${uid}`, publicOrigin(request)), 303);
  }

  // Only an explicit Deny refuses. Approving with no aircraft is allowed — a new
  // account may not have added one yet; the client is still authorized and the
  // API just returns empty results until an aircraft is shared (re-consent adds
  // it). Blocking here stranded first-time users mid-signup (reported by MFB).
  if (!approve) {
    await provider.interactionFinished(
      req,
      res,
      { error: "access_denied", error_description: "The owner declined to share access." },
      { mergeWithLastSubmission: false },
    );
    return toFetchResponse(res);
  }

  const accountId = user.id;
  const clientId = String(details.params.client_id);
  const requested = String(details.params.scope ?? "").split(" ").filter(Boolean);

  // Default to per-aircraft grants: an account-wide grant ("all my aircraft, now
  // and future") only when the owner explicitly picks it (share_scope=all).
  const allAircraft = wantsAccountWide(form);

  // For the "selected" path, NEVER trust the submitted ids: keep only aircraft
  // this user actually OWNS (possibly none — a brand-new account can still
  // authorize). RLS (0035) enforces the same on write; this is a clean filter.
  let ownedIds: string[] = [];
  let ownedTails: string[] = [];
  if (!allAircraft && aircraftIds.length > 0) {
    const { data: owned } = await supabase
      .from("aircraft")
      .select("id, tail_number")
      .eq("owner_id", accountId)
      .in("id", aircraftIds);
    ownedIds = (owned ?? []).map((a) => a.id);
    ownedTails = (owned ?? []).map((a) => a.tail_number);
  }

  // The oidc grant carries the requested scopes; the per-aircraft restriction is
  // ours (oauth_aircraft_grant), enforced by the Resource Server (P2).
  const grant = new provider.Grant({ accountId, clientId });
  grant.addOIDCScope(requested.join(" "));
  const grantId = await grant.save();

  const dataScopes = requested.filter((s) => s !== "openid" && s !== "offline_access");
  const now = new Date().toISOString();
  const serverError = async () => {
    await provider.interactionFinished(
      req,
      res,
      { error: "server_error", error_description: "Could not save consent." },
      { mergeWithLastSubmission: false },
    );
    return toFetchResponse(res);
  };

  if (allAircraft) {
    // Account-wide grant: every owned aircraft, now and future (0040). It
    // supersedes any specific per-aircraft rows for this client, so clear those.
    const { error } = await supabase
      .from("oauth_account_grant")
      .upsert(
        { account_id: accountId, client_id: clientId, scopes: dataScopes, revoked_at: null },
        { onConflict: "account_id,client_id" },
      );
    if (error) return serverError();
    await supabase
      .from("oauth_aircraft_grant")
      .update({ revoked_at: now })
      .eq("account_id", accountId)
      .eq("client_id", clientId)
      .is("revoked_at", null);
  } else {
    // Specific aircraft: revoke any account-wide grant (switching all → selected),
    // upsert the selected owned aircraft, then revoke per-aircraft rows the owner
    // did NOT re-select (M1 narrowing — ALL of them when none was selected).
    await supabase
      .from("oauth_account_grant")
      .update({ revoked_at: now })
      .eq("account_id", accountId)
      .eq("client_id", clientId)
      .is("revoked_at", null);

    if (ownedIds.length > 0) {
      const rows = ownedIds.map((aircraft_id) => ({
        account_id: accountId,
        client_id: clientId,
        aircraft_id,
        scopes: dataScopes,
        revoked_at: null,
      }));
      const { error } = await supabase
        .from("oauth_aircraft_grant")
        .upsert(rows, { onConflict: "account_id,client_id,aircraft_id" });
      if (error) return serverError();
    }

    let revoke = supabase
      .from("oauth_aircraft_grant")
      .update({ revoked_at: now })
      .eq("account_id", accountId)
      .eq("client_id", clientId)
      .is("revoked_at", null);
    if (ownedIds.length > 0) {
      revoke = revoke.not("aircraft_id", "in", `(${ownedIds.join(",")})`);
    }
    await revoke;
  }

  await provider.interactionFinished(
    req,
    res,
    { login: { accountId }, consent: { grantId } },
    { mergeWithLastSubmission: false },
  );
  await notifyOwnerOfGrant({
    to: user.email,
    clientId,
    grantId,
    redirectUri: details.params.redirect_uri,
    aircraft: allAircraft ? "all" : ownedTails,
    scopes: dataScopes,
    origin: publicOrigin(request),
  });
  return toFetchResponse(res);
}

/**
 * Every approval is emailed to the owner, with where to revoke it. Best effort:
 * a delivery problem is logged (without the address) and never blocks consent.
 */
async function notifyOwnerOfGrant(n: {
  to: string | undefined;
  clientId: string;
  grantId: string;
  redirectUri: unknown;
  aircraft: string[] | "all";
  scopes: string[];
  origin: string;
}) {
  if (!n.to) return;
  try {
    const { data: client } = await createServiceClient()
      .from("oauth_client")
      .select("name")
      .eq("client_id", n.clientId)
      .maybeSingle();
    const mail = grantNoticeEmail({
      appName: client?.name ?? "An app",
      redirectHost: redirectHost(n.redirectUri),
      aircraft: n.aircraft,
      scopes: n.scopes,
      origin: n.origin,
    });
    await sendEmail({ to: n.to, ...mail, idempotencyKey: `oauth-grant:${n.grantId}` });
  } catch (e) {
    console.error("[oidc] grant notice email failed:", (e as Error).message);
  }
}
