import { after } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { createAccountRedirect } from "@/lib/publicCount";

export const dynamic = "force-dynamic";

/** GET /api/cta/create-account?from=home: the home page's create-account buttons, counted first-party (GRO-10). */
export function GET(request: Request) {
  return createAccountRedirect(request, after, createServiceClient);
}
