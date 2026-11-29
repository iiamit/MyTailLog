import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { deviceRecord, PUSH_PLATFORMS } from "@/lib/pushDevice";

// The device half of push notifications (migrations 0059, 0210).
//
//   POST   /api/push  { token, platform, appVersion?, locale?, timeZone? }  → remember this device
//   DELETE /api/push  { token }                                            → forget it (sign-out, or the owner
//                                                                             turning notifications off)
//
// Bearer (the native app) or cookie (a browser), like every other route the
// phone calls. Registering goes through register_device_token(), a SECURITY
// DEFINER function, because a phone signed into a second account has to be able
// to take its token off the first — see 0059 for why RLS alone cannot.
export const runtime = "nodejs";

export async function POST(req: Request) {
  const supabase = await createSyncClient(req);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const input = deviceRecord(await req.json().catch(() => null));
  if (!input) return NextResponse.json({ error: "Device token missing." }, { status: 400 });
  if (!PUSH_PLATFORMS.has(input.platform)) {
    return NextResponse.json({ error: "Unsupported device." }, { status: 400 });
  }

  let { error } = await supabase.rpc("register_device_token", {
    p_token: input.token,
    p_platform: input.platform,
    p_app_version: input.appVersion,
    p_locale: input.locale,
    p_time_zone: input.timeZone,
  });
  // A database that doesn't have 0210 yet (the web can deploy before the migration runs): register without the
  // device details rather than leave the phone with no reminders.
  if (error?.code === "PGRST202") {
    ({ error } = await supabase.rpc("register_device_token", { p_token: input.token, p_platform: input.platform }));
  }
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const supabase = await createSyncClient(req);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const input = deviceRecord(await req.json().catch(() => null));
  if (!input) return NextResponse.json({ error: "Device token missing." }, { status: 400 });

  // Rule 7: read the delete back. RLS scopes it to this user's own rows, so a
  // token re-claimed by a second account on the same phone (register_device_token,
  // 0059) matches nothing and returns no error — and inferring success from that
  // would show "notifications off" while the device kept getting the other
  // account's nightly reminders.
  const { data, error } = await supabase
    .from("device_token")
    .delete()
    .eq("token", input.token)
    .eq("platform", input.platform)
    .select("token");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data?.length) {
    return NextResponse.json(
      { error: "This device is signed up for notifications under a different account. Sign in as that account to turn them off." },
      { status: 404 },
    );
  }
  return NextResponse.json({ ok: true });
}
