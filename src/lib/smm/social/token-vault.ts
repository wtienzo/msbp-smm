import crypto from "node:crypto";
import { getSigningSecret } from "@/lib/smm/auth";
import { SMM_PLATFORMS, type SmmPlatform } from "@/lib/smm/post-studio";

export const OAUTH_STATE_COOKIE_NAME = "smm_oauth_state";
const ENVELOPE_VERSION = "v1";
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
const DEFAULT_OAUTH_STATE_TTL_SECONDS = 600; // 10 minutes
const DEV_FALLBACK_TOKEN_KEY_HEX =
  "4d5342505f534d4d5f4445565f544f4b454e5f5641554c545f4b45595f323032";

export interface StoredOAuthTokens {
  accessToken: string;
  refreshToken?: string | null;
  tokenType?: string;
  scope?: string;
  igPageId?: string | null;
}

export interface OAuthStateCookiePayload {
  tenantId: string;
  userId: string;
  platform: SmmPlatform;
  nonce: string;
  codeVerifier?: string;
  returnTo: string;
  exp: number;
}

export class TokenVaultConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenVaultConfigError";
  }
}

export class TokenDecryptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenDecryptError";
  }
}

function parseKeyMaterial(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    const buf = Buffer.from(trimmed, "hex");
    return buf.length === 32 ? buf : null;
  }

  // Accept 32-byte base64 or base64url encoded keys
  if (/^[A-Za-z0-9+/_-]{42,44}={0,2}$/.test(trimmed)) {
    const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const buf = Buffer.from(normalized, "base64");
    return buf.length === 32 ? buf : null;
  }

  return null;
}

/**
 * Resolves the 32-byte AES-256-GCM key dedicated to social OAuth token encryption.
 * Kept strictly separate from SMM_AUTH_SECRET; fails closed in production.
 */
export function getTokenEncryptionKey(): Buffer {
  const raw = process.env.SMM_TOKEN_ENCRYPTION_KEY?.trim();
  if (raw) {
    const parsed = parseKeyMaterial(raw);
    if (!parsed) {
      throw new TokenVaultConfigError(
        "SMM_TOKEN_ENCRYPTION_KEY must be a 64-character hex string or 32-byte base64/base64url key."
      );
    }
    return parsed;
  }

  if (process.env.NODE_ENV === "production") {
    throw new TokenVaultConfigError(
      "SMM_TOKEN_ENCRYPTION_KEY must be configured (32 bytes, hex or base64url) in production."
    );
  }

  return Buffer.from(DEV_FALLBACK_TOKEN_KEY_HEX, "hex");
}

function buildAad(tenantId: string, platform: SmmPlatform): Buffer {
  if (!tenantId.trim()) {
    throw new TokenDecryptError("tenantId is required for token AAD binding.");
  }
  return Buffer.from(`smm-oauth-v1:${tenantId}:${platform}`, "utf8");
}

/**
 * Encrypts OAuth tokens using AES-256-GCM bound via AAD to (tenantId, platform).
 * Format: v1:<iv_b64url>:<authTag_b64url>:<ciphertext_b64url>
 */
export function encryptSocialTokens(params: {
  tenantId: string;
  platform: SmmPlatform;
  tokens: StoredOAuthTokens;
}): string {
  const key = getTokenEncryptionKey();
  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(buildAad(params.tenantId, params.platform));

  const plaintext = Buffer.from(JSON.stringify(params.tokens), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    ENVELOPE_VERSION,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
}

/**
 * Decrypts and authenticates an AES-256-GCM social token envelope.
 * Throws TokenDecryptError on tampering, wrong tenant, or wrong platform.
 */
export function decryptSocialTokens(params: {
  tenantId: string;
  platform: SmmPlatform;
  encryptedTokens: string;
}): StoredOAuthTokens {
  const key = getTokenEncryptionKey();
  const parts = params.encryptedTokens.split(":");
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
    throw new TokenDecryptError("Malformed encrypted token envelope.");
  }

  const [, ivB64, tagB64, cipherB64] = parts;
  if (!ivB64 || !tagB64 || !cipherB64) {
    throw new TokenDecryptError("Incomplete encrypted token envelope.");
  }

  try {
    const iv = Buffer.from(ivB64, "base64url");
    const authTag = Buffer.from(tagB64, "base64url");
    const ciphertext = Buffer.from(cipherB64, "base64url");

    if (iv.length !== GCM_IV_BYTES || authTag.length !== GCM_TAG_BYTES) {
      throw new TokenDecryptError("Invalid AES-GCM IV or auth tag length.");
    }

    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(buildAad(params.tenantId, params.platform));
    decipher.setAuthTag(authTag);

    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");

    const parsed = JSON.parse(plaintext) as Partial<StoredOAuthTokens>;
    if (typeof parsed.accessToken !== "string" || !parsed.accessToken) {
      throw new TokenDecryptError("Decrypted token payload missing accessToken.");
    }

    return {
      accessToken: parsed.accessToken,
      refreshToken:
        typeof parsed.refreshToken === "string" || parsed.refreshToken === null
          ? parsed.refreshToken
          : undefined,
      tokenType: typeof parsed.tokenType === "string" ? parsed.tokenType : undefined,
      scope: typeof parsed.scope === "string" ? parsed.scope : undefined,
      igPageId:
        typeof parsed.igPageId === "string" || parsed.igPageId === null
          ? parsed.igPageId
          : undefined,
    };
  } catch (error) {
    if (error instanceof TokenDecryptError) {
      throw error;
    }
    throw new TokenDecryptError(
      "Unable to decrypt or authenticate social OAuth tokens."
    );
  }
}

/**
 * Generates an RFC 7636 PKCE verifier and S256 challenge (required by TikTok OAuth v2).
 */
export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(48).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier, "ascii")
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

function hmacSign(input: string): string {
  return crypto
    .createHmac("sha256", getSigningSecret())
    .update(input, "utf8")
    .digest("base64url");
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Signs an httpOnly OAuth CSRF/PKCE state cookie payload.
 */
export function signOAuthStateCookie(
  payload: Omit<OAuthStateCookiePayload, "exp">,
  ttlSeconds = DEFAULT_OAUTH_STATE_TTL_SECONDS
): string {
  const fullPayload: OAuthStateCookiePayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), "utf8").toString(
    "base64url"
  );
  const sig = hmacSign(`smm-oauth-cookie:${encoded}`);
  return `${encoded}.${sig}`;
}

/**
 * Verifies signature, structure, and expiry of the OAuth state cookie.
 */
export function verifyOAuthStateCookie(
  cookieValue: string | undefined
): OAuthStateCookiePayload | null {
  if (!cookieValue) return null;
  const parts = cookieValue.split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  try {
    const expectedSig = hmacSign(`smm-oauth-cookie:${encoded}`);
    if (!timingSafeStringEqual(providedSig, expectedSig)) {
      return null;
    }

    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as Partial<OAuthStateCookiePayload>;

    if (
      typeof parsed.tenantId !== "string" ||
      !parsed.tenantId ||
      typeof parsed.userId !== "string" ||
      !parsed.userId ||
      typeof parsed.nonce !== "string" ||
      !parsed.nonce ||
      typeof parsed.returnTo !== "string" ||
      typeof parsed.platform !== "string" ||
      !(SMM_PLATFORMS as readonly string[]).includes(parsed.platform) ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) {
      return null;
    }

    return {
      tenantId: parsed.tenantId,
      userId: parsed.userId,
      platform: parsed.platform as SmmPlatform,
      nonce: parsed.nonce,
      codeVerifier:
        typeof parsed.codeVerifier === "string"
          ? parsed.codeVerifier
          : undefined,
      returnTo: parsed.returnTo,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

/**
 * Produces an HMAC-bound OAuth `state` query parameter tied to nonce, tenantId, and platform.
 */
export function signOAuthStateParam(
  nonce: string,
  tenantId: string,
  platform: SmmPlatform
): string {
  const sig = hmacSign(`smm-oauth-state:${nonce}:${tenantId}:${platform}`);
  return `${nonce}.${sig}`;
}

/**
 * Constant-time verification of the OAuth `state` query parameter against cookie context.
 */
export function verifyOAuthStateParam(
  stateParam: string | null,
  expected: { nonce: string; tenantId: string; platform: SmmPlatform }
): boolean {
  if (!stateParam) return false;
  const expectedParam = signOAuthStateParam(
    expected.nonce,
    expected.tenantId,
    expected.platform
  );
  return timingSafeStringEqual(stateParam, expectedParam);
}
