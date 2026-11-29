// Seeded imports for .semgrep/service-role.yml. Never imported or run.
// ruleid: service-role-import-not-allowlisted
import { createServiceClient } from "@/lib/supabase/service";
// ruleid: service-role-import-not-allowlisted
import * as svc from "../apps/web/src/lib/supabase/service";
// ruleid: service-role-import-not-allowlisted
import {
  createServiceClient as elevated,
} from "@/lib/supabase/service";
// ruleid: service-role-import-not-allowlisted
export { createServiceClient as passThrough } from "@/lib/supabase/service";
// ruleid: service-role-import-not-allowlisted
export * from "../apps/web/src/lib/supabase/service";
// ok: service-role-import-not-allowlisted
export type { Room } from "@/lib/recordRoom";
// ok: service-role-import-not-allowlisted
import type { Database } from "@/lib/database.types";
// ok: service-role-import-not-allowlisted
import { createClient } from "@/lib/supabase/server";

export async function seeded() {
  // ruleid: service-role-import-not-allowlisted
  const lazy = await import("@/lib/supabase/service");
  // ruleid: service-role-import-not-allowlisted
  const old = require("../apps/web/src/lib/supabase/service");
  return [createServiceClient, svc, elevated, lazy, old, createClient] as unknown as Database;
}
