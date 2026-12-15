import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  OAUTH_STATE_COOKIE_NAME,
  TokenDecryptError,
  TokenVaultConfigError,
  createPkcePair,
  decryptSocialTokens,
  encryptSocialTokens,
  getTokenEncryptionKey,
  signOAuthStateCookie,
  signOAuthStateParam,
  verifyOAuthStateCookie,
  verifyOAuthStateParam,
} from "@/lib/smm/social/token-vault";

async function main() {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevKey = process.env.SMM_TOKEN_ENCRYPTION_KEY;

  try {
    // 1. Round-trip encryption with v1 envelope & unique 12-byte random IVs
    process.env.SMM_TOKEN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    const payload = {
      accessToken: "ya29.secret_access_token_12345",
      refreshToken: "1//0g_secret_refresh_token_67890",
      tokenType: "Bearer",
      scope: "youtube.upload youtube.readonly",
      igPageId: "17841400112233445",
    };

    const enc1 = encryptSocialTokens({
      tenantId: "tenant-alpha",
      platform: "youtube_shorts",
      tokens: payload,
    });
    const enc2 = encryptSocialTokens({
      tenantId: "tenant-alpha",
      platform: "youtube_shorts",
      tokens: payload,
    });

    assert.ok(enc1.startsWith("v1:"), "Encrypted envelope must begin with v1:");
    assert.notEqual(enc1, enc2, "Each encryption must use a fresh random IV");
    assert.equal(enc1.split(":").length, 4, "Envelope must have 4 colon-delimited segments");
    assert.equal(enc1.includes("ya29.secret"), false, "Ciphertext must never contain plaintext");

    const decrypted = decryptSocialTokens({
      tenantId: "tenant-alpha",
      platform: "youtube_shorts",
      encryptedTokens: enc1,
    });
    assert.deepEqual(decrypted, payload);
    console.log("  [PASS] Check 1/5: AES-256-GCM round-trip with v1 envelope and unique random IVs");

    // 2. Review Focus #1: Cross-tenant & cross-platform AAD transplant + byte tampering rejected
    assert.throws(
      () =>
        decryptSocialTokens({
          tenantId: "tenant-beta",
          platform: "youtube_shorts",
          encryptedTokens: enc1,
        }),
      TokenDecryptError,
      "Cross-tenant ciphertext transplant must throw TokenDecryptError"
    );

    assert.throws(
      () =>
        decryptSocialTokens({
          tenantId: "tenant-alpha",
          platform: "tiktok",
          encryptedTokens: enc1,
        }),
      TokenDecryptError,
      "Cross-platform ciphertext transplant must throw TokenDecryptError"
    );

    const parts = enc1.split(":");
    const tamperedCipher =
      parts[3].slice(0, -2) + (parts[3].endsWith("AA") ? "BB" : "AA");
    assert.throws(
      () =>
        decryptSocialTokens({
          tenantId: "tenant-alpha",
          platform: "youtube_shorts",
          encryptedTokens: `${parts[0]}:${parts[1]}:${parts[2]}:${tamperedCipher}`,
        }),
      TokenDecryptError,
      "Tampered ciphertext must fail GCM tag verification"
    );
    console.log("  [PASS] Check 2/5: Cross-tenant, cross-platform AAD transplant and byte tampering rejected");

    // 3. Production fail-closed key validation + base64url 32-byte key support
    const b64Key = crypto.randomBytes(32).toString("base64url");
    process.env.SMM_TOKEN_ENCRYPTION_KEY = b64Key;
    assert.equal(getTokenEncryptionKey().length, 32);

    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.SMM_TOKEN_ENCRYPTION_KEY = "";
    assert.throws(
      () => getTokenEncryptionKey(),
      TokenVaultConfigError,
      "Missing SMM_TOKEN_ENCRYPTION_KEY in production must fail closed"
    );

    process.env.SMM_TOKEN_ENCRYPTION_KEY = "too-short";
    assert.throws(
      () => getTokenEncryptionKey(),
      TokenVaultConfigError,
      "Invalid SMM_TOKEN_ENCRYPTION_KEY in production must fail closed"
    );
    (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    process.env.SMM_TOKEN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    console.log("  [PASS] Check 3/5: Fail-closed production key guard and 32-byte hex/base64url parsing verified");

    // 4. PKCE S256 pair verification
    const pkce = createPkcePair();
    assert.ok(pkce.codeVerifier.length >= 43, "PKCE verifier must be >= 43 chars");
    const expectedChallenge = crypto
      .createHash("sha256")
      .update(pkce.codeVerifier, "ascii")
      .digest("base64url");
    assert.equal(pkce.codeChallenge, expectedChallenge);
    console.log("  [PASS] Check 4/5: RFC 7636 PKCE S256 verifier & challenge verified");

    // 5. OAuth state cookie + state param HMAC anti-CSRF & expiry verification
    assert.equal(OAUTH_STATE_COOKIE_NAME, "smm_oauth_state");
    const nonce = crypto.randomBytes(24).toString("base64url");
    const signedCookie = signOAuthStateCookie({
      tenantId: "tenant-alpha",
      userId: "user-1",
      platform: "tiktok",
      nonce,
      codeVerifier: pkce.codeVerifier,
      returnTo: "/settings",
    });
    const verifiedCookie = verifyOAuthStateCookie(signedCookie);
    assert.ok(verifiedCookie);
    assert.equal(verifiedCookie.tenantId, "tenant-alpha");
    assert.equal(verifiedCookie.platform, "tiktok");
    assert.equal(verifiedCookie.codeVerifier, pkce.codeVerifier);

    // Forged cookie rejected
    assert.equal(verifyOAuthStateCookie(`${signedCookie}tamper`), null);

    // Expired cookie rejected
    const expiredCookie = signOAuthStateCookie(
      {
        tenantId: "tenant-alpha",
        userId: "user-1",
        platform: "tiktok",
        nonce,
        returnTo: "/settings",
      },
      -5
    );
    assert.equal(verifyOAuthStateCookie(expiredCookie), null);

    // State param verification
    const stateParam = signOAuthStateParam(nonce, "tenant-alpha", "tiktok");
    assert.equal(
      verifyOAuthStateParam(stateParam, {
        nonce,
        tenantId: "tenant-alpha",
        platform: "tiktok",
      }),
      true
    );
    assert.equal(
      verifyOAuthStateParam(stateParam, {
        nonce,
        tenantId: "tenant-beta",
        platform: "tiktok",
      }),
      false
    );
    assert.equal(
      verifyOAuthStateParam(stateParam, {
        nonce,
        tenantId: "tenant-alpha",
        platform: "instagram_reels",
      }),
      false
    );
    console.log("  [PASS] Check 5/5: OAuth CSRF state cookie & state param reject expiry, forgery, and cross-tenant replay");
    console.log("\nPhase 2 Token Vault verification passed (5/5 checks).");
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    if (prevKey === undefined) {
      delete process.env.SMM_TOKEN_ENCRYPTION_KEY;
    } else {
      process.env.SMM_TOKEN_ENCRYPTION_KEY = prevKey;
    }
  }
}

main().catch((err) => {
  console.error("  [FAIL] Token vault verification failed:", err);
  process.exit(1);
});
