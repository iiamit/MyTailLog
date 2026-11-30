// ===========================================================================
// App-layer secret encryption (AES-256-GCM, Node stdlib `crypto`).
//
// Used for the only true secrets in user data: MyFlightBook OAuth
// client_secret + tokens (0022), each user's own AI API key (0029/0055),
// cloud-backup tokens, OAuth client secrets, and the copyable record room and
// mechanic link tokens (`token_enc`). RLS already isolates these per user; this
// adds at-rest encryption so a DB backup leak, read-replica/log exposure, or a
// leaked SUPABASE_SECRET_KEY (which bypasses RLS) doesn't hand over usable
// credentials.
//
// Keys
//   ENCRYPTION_KEY           the current master secret (`openssl rand -base64 32`).
//   ENCRYPTION_KEY_ID        its key id, 1-16 of [A-Za-z0-9_-]. Default "k1".
//   ENCRYPTION_KEYS_PREVIOUS retired masters kept for decryption only during a
//                            rotation: "kid:secret" pairs, comma separated.
//
// Each purpose gets its own 32-byte subkey: HKDF-SHA256(master, salt, info =
// "mtl:<purpose>:v2"). A subkey cannot decrypt or sign for another purpose.
//
// Ciphertext formats
//   v2:<kid>:base64(iv|tag|ct)  current. The kid names the master that sealed it.
//   v1:base64(iv|tag|ct)        legacy: key = SHA-256(master), no kid. Still
//                               decrypts (current master first, then the retired
//                               ones), and is rewritten as v2 on the next write.
//   no prefix                   pre-encryption plaintext, passed through.
//
// Rotation: set the new secret as ENCRYPTION_KEY with a new ENCRYPTION_KEY_ID,
// move the old one into ENCRYPTION_KEYS_PREVIOUS ("k1:<old secret>"), deploy.
// Old ciphertext keeps decrypting; new writes use the new kid. Drop the old
// entry only once nothing sealed under it is left (needsReencryption).
// ===========================================================================

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

const V1 = "v1:";
const V2 = "v2:";
const IV_LEN = 12;
const TAG_LEN = 16; // pin GCM auth tag to 16 bytes — reject truncated tags (forgery hardening)
const KID = /^[A-Za-z0-9_-]{1,16}$/;
const HKDF_SALT = "mytaillog/kdf/v2";

/** What a subkey is for. Each one is derived separately, so one never stands in for another. */
export type KeyPurpose =
  | "secrets" // third-party credentials and BYOK keys
  | "link-token" // copyable record room and mechanic link tokens (token_enc)
  | "print-token" // HMAC for the short-lived authored-entry print token
  | "ip-hash"; // salt for the per-day hashed IPs of public views and counters

let warnedWeakKey = false;
let warnedPlaintext = false;

type Master = { kid: string; secret: string };

function currentMaster(): Master {
  const secret = process.env.ENCRYPTION_KEY;
  if (!secret) {
    throw new Error(
      "ENCRYPTION_KEY is not set — required to store MyFlightBook/Anthropic secrets encrypted.",
    );
  }
  const kid = process.env.ENCRYPTION_KEY_ID?.trim() || "k1";
  if (!KID.test(kid)) throw new Error("ENCRYPTION_KEY_ID must be 1-16 letters, digits, '-' or '_'.");
  // A short, human-chosen passphrase is cheaply brute-forceable if ciphertext
  // leaks. Warn once rather than throw: a hard failure would stop existing
  // ciphertext decrypting. Use `openssl rand -base64 32` (44 chars).
  if (secret.length < 32 && !warnedWeakKey) {
    warnedWeakKey = true;
    console.warn(
      "[crypto] ENCRYPTION_KEY is under 32 chars — low entropy is brute-forceable if ciphertext leaks. Rotate to `openssl rand -base64 32` when convenient.",
    );
  }
  return { kid, secret };
}

/** Retired masters, decrypt only. A malformed entry fails closed with a message that names no secret. */
function previousMasters(): Master[] {
  const raw = process.env.ENCRYPTION_KEYS_PREVIOUS?.trim();
  if (!raw) return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean).map((entry, i) => {
    const sep = entry.indexOf(":");
    const kid = sep > 0 ? entry.slice(0, sep) : "";
    const secret = sep > 0 ? entry.slice(sep + 1) : "";
    if (!KID.test(kid) || !secret) {
      throw new Error(`ENCRYPTION_KEYS_PREVIOUS entry ${i + 1} must be "kid:secret".`);
    }
    return { kid, secret };
  });
}

function allMasters(): Master[] {
  const current = currentMaster();
  return [current, ...previousMasters().filter((m) => m.kid !== current.kid)];
}

function deriveSubkey(secret: string, purpose: KeyPurpose): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), HKDF_SALT, `mtl:${purpose}:v2`, 32));
}

/** The current master's subkey for `purpose`. Throws when ENCRYPTION_KEY is unset. */
export function subkey(purpose: KeyPurpose): Buffer {
  return deriveSubkey(currentMaster().secret, purpose);
}

/** The `ip-hash` subkey as hex, or "" when no key is configured (the hashes then only rotate daily). */
export function ipHashSalt(): string {
  if (!process.env.ENCRYPTION_KEY) return "";
  try {
    return subkey("ip-hash").toString("hex");
  } catch {
    return "";
  }
}

function seal(plaintext: string, purpose: KeyPurpose): string {
  const { kid, secret } = currentMaster();
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", deriveSubkey(secret, purpose), iv, { authTagLength: TAG_LEN });
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `${V2}${kid}:${Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64")}`;
}

function openWith(key: Buffer, b64: string): string {
  const raw = Buffer.from(b64, "base64");
  // Reject anything too short to hold iv|tag|ct — otherwise a crafted value could
  // hand setAuthTag a truncated (weaker) GCM tag.
  if (raw.length < IV_LEN + TAG_LEN) throw new Error("ciphertext too short");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_LEN), { authTagLength: TAG_LEN });
  decipher.setAuthTag(raw.subarray(IV_LEN, IV_LEN + TAG_LEN));
  return Buffer.concat([decipher.update(raw.subarray(IV_LEN + TAG_LEN)), decipher.final()]).toString("utf8");
}

function open(stored: string | null, purpose: KeyPurpose): string | null {
  if (stored == null) return null;
  if (stored.startsWith(V2)) {
    const rest = stored.slice(V2.length);
    const sep = rest.indexOf(":");
    const kid = sep > 0 ? rest.slice(0, sep) : "";
    if (!KID.test(kid)) throw new Error("malformed ciphertext");
    const master = allMasters().find((m) => m.kid === kid);
    if (!master) throw new Error(`no key configured for kid "${kid}"`);
    return openWith(deriveSubkey(master.secret, purpose), rest.slice(sep + 1));
  }
  if (stored.startsWith(V1)) {
    // v1 carries no kid and used SHA-256(master) for every purpose. Try the
    // current master, then each retired one.
    const b64 = stored.slice(V1.length);
    let lastError: unknown = null;
    for (const m of allMasters()) {
      try {
        return openWith(createHash("sha256").update(m.secret).digest(), b64);
      } catch (e) {
        lastError = e;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("could not decrypt");
  }
  if (!warnedPlaintext) {
    warnedPlaintext = true;
    console.warn("[crypto] read a legacy plaintext secret — should be re-encrypted on next write.");
  }
  return stored;
}

/** Encrypt a third-party credential or BYOK key. Returns "v2:<kid>:base64(iv|tag|ciphertext)". */
export function encryptSecret(plaintext: string): string {
  return seal(plaintext, "secrets");
}

/**
 * Decrypt a value produced by encryptSecret (v2, or legacy v1). A value with no
 * prefix is legacy plaintext and is returned as-is (migration tolerance),
 * logged once so any straggler is visible while the sweep re-encrypts it.
 */
export function decryptSecret(stored: string | null): string | null {
  return open(stored, "secrets");
}

/** decryptSecret for display lists: a value sealed under another key reads as null instead of throwing. */
export function tryDecryptSecret(stored: string | null): string | null {
  try { return decryptSecret(stored); } catch { return null; }
}

/** Encrypt a copyable share-link token (`token_enc`) under the link-token subkey. */
export function encryptLinkToken(token: string): string {
  return seal(token, "link-token");
}

/** Decrypt a `token_enc` value (v2 under the link-token subkey, or legacy v1). */
export function decryptLinkToken(stored: string | null): string | null {
  return open(stored, "link-token");
}

/** decryptLinkToken that reads an undecryptable value as null. */
export function tryDecryptLinkToken(stored: string | null): string | null {
  try { return decryptLinkToken(stored); } catch { return null; }
}

/**
 * True if a stored secret predates at-rest encryption — no "v1:"/"v2:" prefix,
 * so decryptSecret would pass it through in the clear. Callers use this to
 * re-encrypt legacy rows in place (L9 sweep); see getValidAccessToken.
 */
export function isLegacyPlaintext(stored: string | null): boolean {
  return stored != null && stored.length > 0 && !stored.startsWith(V1) && !stored.startsWith(V2);
}

/** True when a stored value should be rewritten: plaintext, v1, or v2 sealed under a kid that is not current. */
export function needsReencryption(stored: string | null): boolean {
  if (stored == null || stored.length === 0) return false;
  if (!stored.startsWith(V2)) return true;
  const rest = stored.slice(V2.length);
  return rest.slice(0, rest.indexOf(":")) !== currentMaster().kid;
}
