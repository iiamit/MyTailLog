// ===========================================================================
// Set up the public sample record room for N734DM (GRO-06). Run by the owner, once per project:
//
//   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SECRET_KEY=<service key> ENCRYPTION_KEY=<the app's key> \
//     node --import tsx scripts/seed-sample-room.ts [--system-email sample-room@mytaillog.com] \
//       [--aircraft <uuid>] [--assign-owner] [--dry-run]
//
// What it does:
//   1. Finds or creates the system account (default sample-room@mytaillog.com; @mytaillog.com is never sent
//      onboarding email). It gets a random password nobody is told; nobody signs in as it.
//   2. Picks the sample aircraft: --aircraft, else the one is_demo N734DM (seed-demo.sql).
//   3. With --assign-owner, makes the system account that aircraft's owner, so the room is "Shared by MyTailLog
//      sample" and no person's account owns a public link. The owner change revokes the aircraft's existing
//      record rooms and mechanic links (0068, 0076); the demo's read-only shares stay. Without the flag the aircraft
//      keeps its owner and the script says so.
//   4. Sets app_setting sample_room_aircraft, then makes the first room (lib/sampleRoom.ts ensureSampleRoom). From
//      then on the daily cron (/api/cron/daily) renews it before its 180-day limit, and /sample-room redirects to it.
//
// ENCRYPTION_KEY must be the deployed app's key: the room's token is stored encrypted so /sample-room can rebuild the
// link. Nothing here is printed but ids and the link path. Never run it against a project you don't mean to change.
// ===========================================================================

import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../src/lib/database.types";
import { ensureSampleRoom, sampleRoomPath, SAMPLE_SETTING } from "../src/lib/sampleRoom";

function fail(message: string): never {
  console.error(`seed-sample-room: ${message}`);
  process.exit(1);
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(name);

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) fail("set SUPABASE_URL and SUPABASE_SECRET_KEY for the project to change");
  if (!process.env.ENCRYPTION_KEY) fail("set ENCRYPTION_KEY to the deployed app's key");
  const email = (arg("--system-email") ?? "sample-room@mytaillog.com").toLowerCase();
  const dry = flag("--dry-run");
  const db = createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  // 1. The system account.
  const { data: existing } = await db.from("profile").select("id").eq("email", email).maybeSingle();
  let systemId = existing?.id;
  if (!systemId) {
    if (dry) {
      console.log(`would create the system account ${email}`);
    } else {
      const { data, error } = await db.auth.admin.createUser({ email, password: randomBytes(32).toString("base64url"), email_confirm: true });
      if (error || !data.user) fail(`could not create ${email}: ${error?.message}`);
      systemId = data.user.id;
      console.log(`created the system account ${email} (${systemId})`);
    }
  } else {
    console.log(`system account ${email} exists (${systemId})`);
  }
  if (systemId && !dry) {
    await db.from("profile").update({ full_name: "MyTailLog sample", onboarding_opt_out: true }).eq("id", systemId);
  }

  // 2. The aircraft.
  const chosen = arg("--aircraft");
  const { data: acs, error: acErr } = chosen
    ? await db.from("aircraft").select("id, owner_id, tail_number").eq("id", chosen)
    : await db.from("aircraft").select("id, owner_id, tail_number").eq("is_demo", true).eq("tail_number", "N734DM");
  if (acErr) fail(acErr.message);
  if (acs?.length !== 1) fail(`expected exactly one sample aircraft, found ${acs?.length ?? 0}`);
  const ac = acs[0];
  console.log(`sample aircraft ${ac.tail_number} (${ac.id})`);

  // 3. Ownership.
  if (systemId && ac.owner_id !== systemId) {
    if (!flag("--assign-owner")) {
      console.log("the aircraft keeps its current owner; pass --assign-owner to give it to the system account");
    } else if (dry) {
      console.log("would make the system account its owner");
    } else {
      const { error } = await db.from("aircraft").update({ owner_id: systemId }).eq("id", ac.id);
      if (error) fail(`could not change the owner: ${error.message}`);
      console.log("the system account now owns the aircraft");
    }
  }

  if (dry) return console.log(`would set ${SAMPLE_SETTING} and make the first room`);

  // 4. The setting and the first room.
  const { error: setErr } = await db.from("app_setting").upsert({ key: SAMPLE_SETTING, value: ac.id }, { onConflict: "key" });
  if (setErr) fail(`could not save ${SAMPLE_SETTING}: ${setErr.message}`);
  const result = await ensureSampleRoom(db);
  if (result.status === "failed" || result.status === "missing_aircraft" || result.status === "unconfigured") fail(JSON.stringify(result));
  const path = await sampleRoomPath(db);
  console.log(`sample room ${result.status}, open until ${result.expiresAt.slice(0, 10)}; /sample-room redirects to ${path ? "/r/…" : "nothing yet"}`);
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
