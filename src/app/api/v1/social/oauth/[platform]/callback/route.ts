import { NextRequest, NextResponse } from "next/server";
import { withTenantRls } from "@/lib/prisma";
import { problemJson } from "@/lib/smm/api-helpers";
import { isSecureRequest, requireWorkspaceAuth } from "@/lib/smm/auth";
import { publishSmmEvent } from "@/lib/smm/event-bus";
import {
  exchangePlatformOAuthCode,
  isSmmPlatform,
} from "@/lib/smm/social/oauth-providers";
import {
  OAUTH_STATE_COOKIE_NAME,
  TokenVaultConfigError,
  encryptSocialTokens,
  verifyOAuthStateCookie,
  verifyOAuthStateParam,
} from "@/lib/smm/social/token-vault";

function clearOAuthStateCookie(res: NextResponse, request: NextRequest): void {
  res.cookies.set(OAUTH_STATE_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/api/v1/social/oauth",
    maxAge: 0,
  });
}

function resolveOrigin(request: NextRequest): string {
  const forwardedHost =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim();
  const forwardedProto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    request.nextUrl.protocol.replace(/:$/, "");
  return forwardedHost
    ? `${forwardedProto}://${forwardedHost}`
    : request.nextUrl.origin;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ platform: string }> }
) {
  const { platform } = await context.params;
  const instance = `/api/v1/social/oauth/${platform}/callback`;
  const origin = resolveOrigin(request);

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

  const oauthError = request.nextUrl.searchParams.get("error");
  if (oauthError) {
    const dest = new URL("/settings", origin);
    dest.searchParams.set("oauthError", oauthError.slice(0, 80));
    dest.searchParams.set("platform", platform);
    const res = NextResponse.redirect(dest, 307);
    clearOAuthStateCookie(res, request);
    return res;
  }

  const code = request.nextUrl.searchParams.get("code")?.trim();
  const stateParam = request.nextUrl.searchParams.get("state");
  const rawStateCookie = request.cookies.get(OAUTH_STATE_COOKIE_NAME)?.value;
  const cookiePayload = verifyOAuthStateCookie(rawStateCookie);

  if (
    !code ||
    !cookiePayload ||
    cookiePayload.tenantId !== auth.tenantId ||
    cookiePayload.userId !== auth.session.sub ||
    cookiePayload.platform !== platform ||
    !verifyOAuthStateParam(stateParam, {
      nonce: cookiePayload.nonce,
      tenantId: auth.tenantId,
      platform,
    })
  ) {
    const errRes = problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid or Expired OAuth State",
      detail:
        "OAuth CSRF state verification failed or expired. Please start connecting again from Settings.",
      instance,
      headers: { "Cache-Control": "no-store" },
    });
    clearOAuthStateCookie(errRes, request);
    return errRes;
  }

  try {
    const redirectUri = `${origin}/api/v1/social/oauth/${platform}/callback`;
    const exchanged = await exchangePlatformOAuthCode({
      platform,
      code,
      redirectUri,
      codeVerifier: cookiePayload.codeVerifier,
    });

    const encryptedTokens = encryptSocialTokens({
      tenantId: auth.tenantId,
      platform,
      tokens: exchanged.tokens,
    });

    await withTenantRls(auth.tenantId, async (tx) => {
      await tx.socialAccountConnection.upsert({
        where: {
          tenantId_platform: {
            tenantId: auth.tenantId,
            platform,
          },
        },
        create: {
          tenantId: auth.tenantId,
          platform,
          accountHandle: exchanged.accountHandle,
          externalAccountId: exchanged.externalAccountId,
          status: "connected",
          publishCapability: exchanged.publishCapability,
          scopesJson: JSON.stringify(exchanged.scopes),
          encryptedTokens,
          accountMetadataJson: JSON.stringify(exchanged.accountMetadata),
          tokenExpiresAt: exchanged.expiresAt,
          lastSyncedAt: new Date(),
          lastError: null,
        },
        update: {
          accountHandle: exchanged.accountHandle,
          externalAccountId: exchanged.externalAccountId,
          status: "connected",
          publishCapability: exchanged.publishCapability,
          scopesJson: JSON.stringify(exchanged.scopes),
          encryptedTokens,
          accountMetadataJson: JSON.stringify(exchanged.accountMetadata),
          tokenExpiresAt: exchanged.expiresAt,
          lastSyncedAt: new Date(),
          lastError: null,
        },
      });

      await publishSmmEvent({
        tenantId: auth.tenantId,
        eventType: "smm.account.connected.v1",
        payload: {
          platform,
          accountHandle: exchanged.accountHandle,
          externalAccountId: exchanged.externalAccountId,
          publishCapability: exchanged.publishCapability,
          connectedByUserId: auth.session.sub,
        },
      });
    });

    const dest = new URL(cookiePayload.returnTo || "/settings", origin);
    dest.searchParams.set("connected", platform);
    const res = NextResponse.redirect(dest, 307);
    res.headers.set("Cache-Control", "no-store");
    clearOAuthStateCookie(res, request);
    return res;
  } catch (error) {
    if (error instanceof TokenVaultConfigError) {
      const errRes = problemJson({
        status: 500,
        code: "ERR-5002",
        title: "Token Encryption Key Not Configured",
        detail: error.message,
        instance,
        headers: { "Cache-Control": "no-store" },
      });
      clearOAuthStateCookie(errRes, request);
      return errRes;
    }

    const detail =
      error instanceof Error
        ? error.message.slice(0, 240)
        : "Unable to complete OAuth connection.";
    const dest = new URL("/settings", origin);
    dest.searchParams.set("oauthError", detail);
    dest.searchParams.set("platform", platform);
    const res = NextResponse.redirect(dest, 307);
    res.headers.set("Cache-Control", "no-store");
    clearOAuthStateCookie(res, request);
    return res;
  }
}
