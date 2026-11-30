import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import {
  decryptLinkToken,
  decryptSecret,
  encryptLinkToken,
  encryptSecret,
  ipHashSalt,
  isLegacyPlaintext,
  needsReencryption,
  subkey,
  tryDecryptLinkToken,
  tryDecryptSecret,
} from "../src/lib/crypto";
import { issueEntryPrintToken, verifyEntryPrintToken } from "../src/lib/entry-print-token";

// crypto reads ENCRYPTION_KEY* lazily (only inside encrypt/decrypt), so setting
// them here — after the hoisted import but before any test runs — is fine.
const KEY_A = "unit-test-encryption-key-at-least-32-chars-long";
const KEY_B = "a-second-rotation-key-that-is-also-32-chars-long";
const ENV_KEYS = ["ENCRYPTION_KEY", "ENCRYPTION_KEY_ID", "ENCRYPTION_KEYS_PREVIOUS"] as const;
const baseline = () => {
  process.env.ENCRYPTION_KEY = KEY_A;
  delete process.env.ENCRYPTION_KEY_ID;
  delete process.env.ENCRYPTION_KEYS_PREVIOUS;
};
baseline();
afterEach(baseline);

function withEnv(env: Partial<Record<(typeof ENV_KEYS)[number], string>>, fn: () => void) {
  for (const k of ENV_KEYS) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  try {
    fn();
  } finally {
    baseline();
  }
}

/** A v1 value exactly as the pre-HKDF code wrote it: SHA-256(master), no kid. */
function legacyV1(plaintext: string, master: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", createHash("sha256").update(master).digest(), iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return "v1:" + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

test("crypto: round-trips a secret as v2 with the default key id", () => {
  const secret = "sk-ant-abc123-SENSITIVE";
  const enc = encryptSecret(secret);
  assert.ok(enc.startsWith("v2:k1:"), `has version and kid prefix: ${enc.slice(0, 8)}`);
  assert.ok(!enc.includes(secret), "plaintext not present in ciphertext");
  assert.equal(decryptSecret(enc), secret);
});

test("crypto: a fresh random IV makes repeat encryptions differ", () => {
  const a = encryptSecret("same-plaintext");
  const b = encryptSecret("same-plaintext");
  assert.notEqual(a, b);
  assert.equal(decryptSecret(a), "same-plaintext");
  assert.equal(decryptSecret(b), "same-plaintext");
});

test("crypto: legacy un-prefixed plaintext passes through unchanged", () => {
  assert.equal(decryptSecret("legacy-plaintext"), "legacy-plaintext");
  assert.equal(isLegacyPlaintext("legacy-plaintext"), true);
  assert.equal(isLegacyPlaintext(encryptSecret("x")), false);
});

test("crypto: null in, null out", () => {
  assert.equal(decryptSecret(null), null);
});

test("crypto: a tampered ciphertext is rejected (GCM auth)", () => {
  const enc = encryptSecret("tamper-me");
  const head = "v2:k1:";
  // Zero out bytes in the ciphertext region (past iv[12]+tag[16]=28).
  const bad = head + Buffer.from(enc.slice(head.length), "base64").fill(0, 28).toString("base64");
  assert.throws(() => decryptSecret(bad));
});

test("crypto: a ciphertext too short to hold iv+tag is rejected", () => {
  assert.throws(() => decryptSecret("v1:" + Buffer.alloc(10).toString("base64")), /too short/);
  assert.throws(() => decryptSecret("v2:k1:" + Buffer.alloc(10).toString("base64")), /too short/);
});

test("crypto: a malformed or unknown kid is refused", () => {
  const body = encryptSecret("x").slice("v2:k1:".length);
  assert.throws(() => decryptSecret("v2:" + body), /malformed/);
  assert.throws(() => decryptSecret("v2:bad kid!:" + body), /malformed/);
  assert.throws(() => decryptSecret("v2:k9:" + body), /no key configured for kid "k9"/);
});

test("crypto: a short key still works (warns, does not throw)", () => {
  withEnv({ ENCRYPTION_KEY: "short" }, () => {
    const enc = encryptSecret("still-works");
    assert.equal(decryptSecret(enc), "still-works");
  });
});

test("crypto: tryDecryptSecret reads a value sealed under another key as null", () => {
  const enc = encryptSecret("room-token");
  withEnv({ ENCRYPTION_KEY: KEY_B }, () => {
    assert.throws(() => decryptSecret(enc));
    assert.equal(tryDecryptSecret(enc), null);
  });
  assert.equal(tryDecryptSecret(enc), "room-token");
});

test("crypto: legacy v1 ciphertext still decrypts after the HKDF change", () => {
  const old = legacyV1("mfb-refresh-token", KEY_A);
  assert.equal(decryptSecret(old), "mfb-refresh-token");
  assert.equal(decryptLinkToken(legacyV1("room-token", KEY_A)), "room-token");
  assert.equal(needsReencryption(old), true);
});

test("crypto rotation: old ciphertext decrypts with the old kid, new ciphertext with the new one", () => {
  const sealedUnderK1 = encryptSecret("old-secret");
  const v1UnderA = legacyV1("older-secret", KEY_A);
  assert.ok(sealedUnderK1.startsWith("v2:k1:"));

  withEnv({ ENCRYPTION_KEY: KEY_B, ENCRYPTION_KEY_ID: "k2", ENCRYPTION_KEYS_PREVIOUS: `k1:${KEY_A}` }, () => {
    const sealedUnderK2 = encryptSecret("new-secret");
    assert.ok(sealedUnderK2.startsWith("v2:k2:"), "new writes carry the new kid");
    assert.equal(decryptSecret(sealedUnderK2), "new-secret");
    assert.equal(decryptSecret(sealedUnderK1), "old-secret", "old kid still decrypts during rotation");
    assert.equal(decryptSecret(v1UnderA), "older-secret", "v1 falls back to the retired master");
    assert.equal(needsReencryption(sealedUnderK1), true);
    assert.equal(needsReencryption(sealedUnderK2), false);

    // Once the old key is dropped, its ciphertext no longer opens, and the new one still does.
    withEnv({ ENCRYPTION_KEY: KEY_B, ENCRYPTION_KEY_ID: "k2" }, () => {
      assert.throws(() => decryptSecret(sealedUnderK1), /no key configured for kid "k1"/);
      assert.equal(decryptSecret(sealedUnderK2), "new-secret");
    });
  });
});

test("crypto rotation: a malformed ENCRYPTION_KEYS_PREVIOUS fails closed without echoing the secret", () => {
  withEnv({ ENCRYPTION_KEY: KEY_B, ENCRYPTION_KEY_ID: "k2", ENCRYPTION_KEYS_PREVIOUS: "no-separator-secret-value" }, () => {
    assert.throws(
      () => decryptSecret(encryptSecret("x").replace("v2:k2:", "v2:k1:")),
      (e: Error) => /entry 1 must be "kid:secret"/.test(e.message) && !e.message.includes("no-separator-secret-value"),
    );
  });
  withEnv({ ENCRYPTION_KEY: KEY_A, ENCRYPTION_KEY_ID: "has space" }, () => {
    assert.throws(() => encryptSecret("x"), /ENCRYPTION_KEY_ID/);
  });
});

test("crypto subkeys: each purpose gets its own key, none equal to the master digest", () => {
  const purposes = ["secrets", "link-token", "print-token", "ip-hash"] as const;
  const keys = purposes.map((p) => subkey(p).toString("hex"));
  assert.equal(new Set(keys).size, purposes.length, "subkeys are distinct");
  const legacy = createHash("sha256").update(KEY_A).digest("hex");
  assert.ok(!keys.includes(legacy), "no subkey is the old single key");
  assert.equal(ipHashSalt(), subkey("ip-hash").toString("hex"));
  withEnv({}, () => assert.equal(ipHashSalt(), "", "no key configured: empty salt, no throw"));
});

test("crypto subkeys: a link token does not decrypt as a secret, nor a secret as a link token", () => {
  const link = encryptLinkToken("room-token-abc");
  const secret = encryptSecret("sk-live-xyz");
  assert.equal(decryptLinkToken(link), "room-token-abc");
  assert.equal(decryptSecret(secret), "sk-live-xyz");
  assert.throws(() => decryptSecret(link));
  assert.throws(() => decryptLinkToken(secret));
  assert.equal(tryDecryptLinkToken(secret), null);
});

test("entry print token: signed with the print-token subkey, not the raw master", () => {
  const now = Date.now();
  const token = issueEntryPrintToken("entry-1", "user-1", now);
  assert.equal(verifyEntryPrintToken(token, "entry-1", now), true);
  // A token forged with the master secret itself (the pre-HKDF scheme) is refused.
  const payload = token.split(".")[0];
  const forged = `${payload}.${createHmac("sha256", KEY_A).update(payload).digest("base64url")}`;
  assert.equal(verifyEntryPrintToken(forged, "entry-1", now), false);
});
