import type { AdminUserAttributes, SupabaseClient } from "@supabase/supabase-js";
import { AI_CONSENT_VERSION } from "../src/lib/aiDisclosure";

/** Non-signup specs start after the required signup agreement; signup specs use createUser directly. */
export async function createConsentedUser(admin: SupabaseClient, attributes: AdminUserAttributes) {
  const result = await admin.auth.admin.createUser(attributes);
  if (result.error || !result.data.user) return result;
  const { error } = await admin.rpc("set_ai_consent", { p_user_id: result.data.user.id, p_version: AI_CONSENT_VERSION, p_granted: true });
  if (error) throw new Error(`Could not prepare the test user's AI agreement: ${error.message}`);
  return result;
}
