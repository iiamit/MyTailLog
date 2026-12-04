// Synthetic, local-only fixture. No hosted secrets or copied customer data.
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

async function main() {
  const url = process.env.API_URL!;
  if (new URL(url).hostname !== "127.0.0.1" || new URL(url).protocol !== "http:") {
    throw new Error("Local fixture refuses a non-loopback Supabase URL");
  }
  const db = createClient(url, process.env.SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const email = "e2e@example.com";
  const password = randomBytes(24).toString("hex");
  for (const address of ["demo-owner@example.com", email]) {
    const { data, error } = await db.auth.admin.createUser({ email: address, password, email_confirm: true });
    if (error) throw error;
    const { error: consentError } = await db.rpc("set_ai_consent", {
      p_user_id: data.user!.id, p_version: "2026-12-04", p_granted: true,
    });
    if (consentError) throw consentError;
  }
  const seed = readFileSync("scripts/seed-demo.sql", "utf8")
    .replace(/v_owner_email text := '[^']+';/, "v_owner_email text := 'demo-owner@example.com';");
  execFileSync("docker", ["exec", "-i", "supabase_db_mytaillog-e2e", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"], { input: seed, stdio: ["pipe", "ignore", "pipe"] });
  appendFileSync(process.argv[2], `\nTEST_SUPABASE_URL=${url}\nTEST_SUPABASE_ANON_KEY=${process.env.ANON_KEY}\nTEST_SUPABASE_SECRET_KEY=${process.env.SERVICE_ROLE_KEY}\nTEST_USER_EMAIL=${email}\nTEST_USER_PASSWORD=${password}\nTEST_ENCRYPTION_KEY=${randomBytes(32).toString("hex")}\n`);
  console.log("Local E2E account and synthetic demo seeded.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
