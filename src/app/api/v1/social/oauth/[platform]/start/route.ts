import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { problemJson } from "@/lib/smm/api-helpers";
import { isSecureRequest, requireWorkspaceAuth } from "@/lib/smm/auth";
import {
  buildPlatformAuthorizeUrl,
  getPlatformOAuthConfigStatus,
  isSmmPlatform,
} from "@/lib/smm/social/oauth-providers";
import {
  OAUTH_STATE_COOKIE_NAME,
  TokenVaultConfigError,
  createPkcePair,
  getTokenEncryptionKey,
  signOAuthStateCookie,
  signOAuthStateParam,
} from "@/lib/smm/social/token-vault";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ platform: string }> }
) {
  const { platform } = await context.params;
  const instance = `/api/v1/social/oauth/${platform}/start`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin"],
    instance,
  });
  if (!auth.ok) return auth.response;

  if (!isSmmPlatform(platform)) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Unsupported Social Platform",
      detail: "Platform must be youtube_shorts, instagram_reels, or tiktok.",
      instance,
    });
  }

  const config = getPlatformOAuthConfigStatus(platform);
  if (!config.configured && !config.sandboxEnabled) {
    return problemJson({
      status: 503,
      code: "ERR-5031",
      title: "OAuth Credentials Not Configured",
      detail: `Configure ${config.missingEnvVars.join(", ")} in environment variables before connecting ${platform}.`,
      instance,
    });
  }

  try {
    // Fail closed early if SMM_TOKEN_ENCRYPTION_KEY is missing/invalid in production
    getTokenEncryptionKey();
  } catch (error) {
    return problemJson({
      status: 500,
      code: "ERR-5002",
      title: "Token Encryption Key Not Configured",
      detail:
        error instanceof TokenVaultConfigError
          ? error.message
          : "Configure a 32-byte SMM_TOKEN_ENCRYPTION_KEY before connecting social accounts.",
      instance,
    });
  }

  const nonce = crypto.randomBytes(24).toString("base64url");
  const pkce = platform === "tiktok" ? createPkcePair() : null;
  const stateParam = signOAuthStateParam(nonce, auth.tenantId, platform);
  const signedCookie = signOAuthStateCookie({
    tenantId: auth.tenantId,
    userId: auth.session.sub,
    platform,
    nonce,
    codeVerifier: pkce?.codeVerifier,
    returnTo: "/settings",
  });

  const forwardedHost =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim();
  const forwardedProto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    request.nextUrl.protocol.replace(/:$/, "");
  const origin = forwardedHost
    ? `${forwardedProto}://${forwardedHost}`
    : request.nextUrl.origin;
  const redirectUri = `${origin}/api/v1/social/oauth/${platform}/callback`;
  const authorizeUrl = buildPlatformAuthorizeUrl({
    platform,
    redirectUri,
    state: stateParam,
    codeChallenge: pkce?.codeChallenge,
  });

  const res = NextResponse.redirect(authorizeUrl, 307);
  res.headers.set("Cache-Control", "no-store");
  res.cookies.set(OAUTH_STATE_COOKIE_NAME, signedCookie, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/api/v1/social/oauth",
    maxAge: 600,
  });
  return res;
}
