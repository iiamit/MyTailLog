"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { encryptSecret } from "@/lib/crypto";
import { DATA_SCOPES } from "@/lib/oauth/scopes";
import { impersonatesUs, invalidClientName, invalidRedirect } from "@/lib/oauth/clientRules";

// Opaque client secret for confidential (server-to-server) clients.
function generateSecret(): string {
  return randomBytes(32).toString("base64url");
}

// An app registered before the 0226 rules whose name or redirect URIs no longer
// pass can't be updated in place (Postgres checks every update).
const RULES_CHANGED =
  "This app's name or redirect URIs no longer meet the rules (https or a loopback http redirect, an ASCII name that doesn't include MyTailLog). Register it again and delete this one.";

function parseForm(formData: FormData): { name: string; uris: string[]; scopes: string[]; error?: string } {
  const name = String(formData.get("name") ?? "").trim();
  const uris = String(formData.get("redirect_uris") ?? "")
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const picked = formData.getAll("scopes").map(String).filter((s) => (DATA_SCOPES as readonly string[]).includes(s));
  const scopes = ["openid", ...(formData.get("offline_access") === "on" ? ["offline_access"] : []), ...picked];

  if (!name) return { name, uris, scopes, error: "Give the app a name." };
  if (name.length > 80) return { name, uris, scopes, error: "Keep the app name to 80 characters." };
  if (invalidClientName(name))
    return { name, uris, scopes, error: "Use English letters, digits, spaces and basic punctuation in the app name." };
  if (impersonatesUs(name)) return { name, uris, scopes, error: "The app name can't include MyTailLog." };
  if (uris.length > 10) return { name, uris, scopes, error: "Use at most 10 redirect URIs." };
  if (uris.length === 0) return { name, uris, scopes, error: "Add at least one redirect URI." };
  const bad = uris.find(invalidRedirect);
  if (bad) return { name, uris, scopes, error: `Invalid redirect URI: ${bad} (https, or http://localhost, 127.0.0.1 or [::1]).` };
  if (picked.length === 0) return { name, uris, scopes, error: "Select at least one scope." };
  return { name, uris, scopes };
}

export async function createOAuthApp(
  formData: FormData,
): Promise<{ error?: string; clientId?: string; clientSecret?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  const parsed = parseForm(formData);
  if (parsed.error) return { error: parsed.error };

  // Confidential (server-to-server) apps get a secret, stored encrypted; public
  // apps use PKCE only. RLS check: owner_id = auth.uid().
  const confidential = formData.get("confidential") === "on";
  const secret = confidential ? generateSecret() : null;
  const { data, error } = await supabase
    .from("oauth_client")
    .insert({
      owner_id: user.id,
      name: parsed.name,
      redirect_uris: parsed.uris,
      scopes: parsed.scopes,
      is_confidential: confidential,
      client_secret_cipher: secret ? encryptSecret(secret) : null,
    })
    .select("client_id")
    .single();
  if (error) return { error: error.code === "23514" ? "Check the app name and redirect URIs." : "Couldn't register the app. Try again." };
  revalidatePath("/developers");
  return { clientId: data.client_id, clientSecret: secret ?? undefined };
}

/** Rotate (or first-issue) a confidential client's secret; shown once. */
export async function rotateOAuthSecret(clientId: string): Promise<{ error?: string; secret?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  const secret = generateSecret();
  // RLS-scoped to the caller's own apps. Rotating implies a confidential client.
  const { error } = await supabase
    .from("oauth_client")
    .update({ client_secret_cipher: encryptSecret(secret), is_confidential: true, updated_at: new Date().toISOString() })
    .eq("client_id", clientId);
  if (error) return { error: error.code === "23514" ? RULES_CHANGED : "Couldn't rotate the secret. Try again." };
  revalidatePath("/developers");
  return { secret };
}

/**
 * Update an existing app's scopes (owner, via RLS). Needed as the API grows —
 * e.g. adding hours:write to a client registered before it existed. Existing
 * per-aircraft grants keep their old scopes until the owner re-consents; the
 * client can only REQUEST what's listed here.
 */
export async function updateOAuthAppScopes(clientId: string, formData: FormData): Promise<{ error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  const picked = formData.getAll("scopes").map(String).filter((s) => (DATA_SCOPES as readonly string[]).includes(s));
  if (picked.length === 0) return { error: "Select at least one scope." };
  const scopes = ["openid", ...(formData.get("offline_access") === "on" ? ["offline_access"] : []), ...picked];

  const { error } = await supabase
    .from("oauth_client")
    .update({ scopes, updated_at: new Date().toISOString() })
    .eq("client_id", clientId);
  if (error) return { error: error.code === "23514" ? RULES_CHANGED : "Couldn't update the scopes. Try again." };
  revalidatePath("/developers");
  return {};
}

export async function deleteOAuthApp(clientId: string): Promise<{ error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };
  // RLS-scoped; cascades to grants + access logs via FK.
  const { error } = await supabase.from("oauth_client").delete().eq("client_id", clientId);
  if (error) return { error: "Couldn't delete the app. Try again." };
  revalidatePath("/developers");
  return {};
}
