import { withTenantRls } from "@/lib/prisma";
import { safeJsonParse } from "@/lib/smm/api-helpers";
import { publishSmmEvent } from "@/lib/smm/event-bus";
import { SMM_PLATFORMS, type SmmPlatform } from "@/lib/smm/post-studio";
import {
  type StoredOAuthTokens,
  decryptSocialTokens,
  encryptSocialTokens,
} from "./token-vault";

export type SocialFetch = typeof fetch;

export const IG_HASHTAG_ROLLING_LIMIT_7D = 30;
const ROLLING_7D_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_BUFFER_SHORT_MS = 10 * 60 * 1000; // 10 min for YouTube & TikTok
const REFRESH_BUFFER_IG_MS = 10 * 24 * 60 * 60 * 1000; // 10 days for 60d IG token

export interface PlatformOAuthConfigStatus {
  platform: SmmPlatform;
  configured: boolean;
  sandboxEnabled: boolean;
  missingEnvVars: string[];
  directPostEnabled: boolean;
}

export interface AvailableInstagramAccount {
  id: string;
  handle: string;
  name?: string;
  pageId: string;
}

export interface SanitizedSocialAccount {
  id: string | null;
  platform: SmmPlatform;
  configured: boolean;
  sandboxEnabled: boolean;
  missingEnvVars: string[];
  status: "disconnected" | "pending_review" | "connected" | "expired";
  publishCapability: "none" | "inbox_draft" | "direct";
  accountHandle: string;
  externalAccountId: string;
  scopes: string[];
  tokenExpiresAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  metadata: Record<string, unknown>;
  igHashtagBudget?: {
    used7d: number;
    limit7d: number;
    remaining7d: number;
  };
}

export function isSmmPlatform(value: string): value is SmmPlatform {
  return (SMM_PLATFORMS as readonly string[]).includes(value);
}

/**
 * Explicit opt-in sandbox mode for local/CI verification without live social keys.
 * Always false unless SMM_SOCIAL_SANDBOX="true".
 */
export function isSocialSandboxAllowed(): boolean {
  return process.env.SMM_SOCIAL_SANDBOX === "true";
}

export function getMetaGraphVersion(): string {
  const version = process.env.META_GRAPH_API_VERSION?.trim();
  return version && /^v\d+\.\d+$/.test(version) ? version : "v27.0";
}

export function isTikTokDirectPostEnabled(): boolean {
  return process.env.TIKTOK_DIRECT_POST_ENABLED === "true";
}

export function getPlatformOAuthConfigStatus(
  platform: SmmPlatform
): PlatformOAuthConfigStatus {
  const sandboxEnabled = isSocialSandboxAllowed();

  if (platform === "youtube_shorts") {
    const missing: string[] = [];
    if (!process.env.GOOGLE_OAUTH_CLIENT_ID?.trim()) {
      missing.push("GOOGLE_OAUTH_CLIENT_ID");
    }
    if (!process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim()) {
      missing.push("GOOGLE_OAUTH_CLIENT_SECRET");
    }
    return {
      platform,
      configured: missing.length === 0,
      sandboxEnabled,
      missingEnvVars: missing,
      directPostEnabled: true,
    };
  }

  if (platform === "instagram_reels") {
    const missing: string[] = [];
    if (!process.env.META_APP_ID?.trim()) {
      missing.push("META_APP_ID");
    }
    if (!process.env.META_APP_SECRET?.trim()) {
      missing.push("META_APP_SECRET");
    }
    return {
      platform,
      configured: missing.length === 0,
      sandboxEnabled,
      missingEnvVars: missing,
      directPostEnabled: true,
    };
  }

  const missing: string[] = [];
  if (!process.env.TIKTOK_CLIENT_KEY?.trim()) {
    missing.push("TIKTOK_CLIENT_KEY");
  }
  if (!process.env.TIKTOK_CLIENT_SECRET?.trim()) {
    missing.push("TIKTOK_CLIENT_SECRET");
  }
  return {
    platform,
    configured: missing.length === 0,
    sandboxEnabled,
    missingEnvVars: missing,
    directPostEnabled: isTikTokDirectPostEnabled(),
  };
}

export function getPlatformOAuthScopes(platform: SmmPlatform): string[] {
  if (platform === "youtube_shorts") {
    return [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/yt-analytics.readonly",
    ];
  }
  if (platform === "instagram_reels") {
    return [
      "instagram_basic",
      "instagram_content_publish",
      "instagram_manage_insights",
      "pages_show_list",
    ];
  }
  const base = [
    "user.info.basic",
    "user.info.stats",
    "video.list",
    "video.upload",
  ];
  if (isTikTokDirectPostEnabled()) {
    base.push("video.publish");
  }
  return base;
}

export function buildPlatformAuthorizeUrl(params: {
  platform: SmmPlatform;
  redirectUri: string;
  state: string;
  codeChallenge?: string;
}): string {
  const { platform, redirectUri, state, codeChallenge } = params;

  if (isSocialSandboxAllowed() && !getPlatformOAuthConfigStatus(platform).configured) {
    const url = new URL(redirectUri);
    url.searchParams.set("code", "sandbox_ok");
    url.searchParams.set("state", state);
    return url.toString();
  }

  if (platform === "youtube_shorts") {
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? "");
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", getPlatformOAuthScopes(platform).join(" "));
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "true");
    url.searchParams.set("state", state);
    return url.toString();
  }

  if (platform === "instagram_reels") {
    const version = getMetaGraphVersion();
    const url = new URL(`https://www.facebook.com/${version}/dialog/oauth`);
    url.searchParams.set("client_id", process.env.META_APP_ID?.trim() ?? "");
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", getPlatformOAuthScopes(platform).join(","));
    url.searchParams.set("state", state);
    return url.toString();
  }

  const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
  url.searchParams.set("client_key", process.env.TIKTOK_CLIENT_KEY?.trim() ?? "");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", getPlatformOAuthScopes(platform).join(","));
  url.searchParams.set("state", state);
  if (codeChallenge) {
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
  }
  return url.toString();
}

export interface ExchangeOAuthResult {
  tokens: StoredOAuthTokens;
  expiresAt: Date | null;
  scopes: string[];
  accountHandle: string;
  externalAccountId: string;
  publishCapability: "inbox_draft" | "direct";
  accountMetadata: Record<string, unknown>;
}

function buildSandboxExchangeResult(platform: SmmPlatform): ExchangeOAuthResult {
  if (platform === "youtube_shorts") {
    return {
      tokens: {
        accessToken: "sandbox_access_yt_token",
        refreshToken: "sandbox_refresh_yt_token",
        tokenType: "Bearer",
        scope: getPlatformOAuthScopes(platform).join(" "),
      },
      expiresAt: new Date(Date.now() + 3600 * 1000),
      scopes: getPlatformOAuthScopes(platform),
      accountHandle: "@MSBPMarketing",
      externalAccountId: "UC_SANDBOX_MSBP",
      publishCapability: "direct",
      accountMetadata: {
        channelTitle: "MSBP Marketing",
        defaultPrivacy: "private",
        sandbox: true,
      },
    };
  }

  if (platform === "instagram_reels") {
    return {
      tokens: {
        accessToken: "sandbox_access_ig_token",
        tokenType: "Bearer",
        scope: getPlatformOAuthScopes(platform).join(","),
        igPageId: "page_sandbox_1",
      },
      expiresAt: new Date(Date.now() + 60 * 86_400_000),
      scopes: getPlatformOAuthScopes(platform),
      accountHandle: "@msbp.official",
      externalAccountId: "17841400999888777",
      publishCapability: "direct",
      accountMetadata: {
        accountType: "BUSINESS",
        availableAccounts: [
          {
            id: "17841400999888777",
            handle: "@msbp.official",
            name: "MSBP Official",
            pageId: "page_sandbox_1",
          },
          {
            id: "17841400999888778",
            handle: "@msbp.labs",
            name: "MSBP Labs",
            pageId: "page_sandbox_2",
          },
        ],
        sandbox: true,
      },
    };
  }

  const directEnabled = isTikTokDirectPostEnabled();
  return {
    tokens: {
      accessToken: "sandbox_access_tt_token",
      refreshToken: "sandbox_refresh_tt_token",
      tokenType: "Bearer",
      scope: getPlatformOAuthScopes(platform).join(","),
    },
    expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
    scopes: getPlatformOAuthScopes(platform),
    accountHandle: "@msbp_app",
    externalAccountId: "tt_open_sandbox_01",
    publishCapability: directEnabled ? "direct" : "inbox_draft",
    accountMetadata: {
      displayName: "MSBP App",
      creatorInfo: {
        privacyLevelOptions: directEnabled
          ? ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"]
          : ["SELF_ONLY"],
        maxVideoPostDurationSec: 180,
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
      },
      sandbox: true,
    },
  };
}

export async function exchangePlatformOAuthCode(params: {
  platform: SmmPlatform;
  code: string;
  redirectUri: string;
  codeVerifier?: string;
  fetchImpl?: SocialFetch;
}): Promise<ExchangeOAuthResult> {
  const { platform, code, redirectUri, codeVerifier } = params;
  const fetchFn = params.fetchImpl ?? fetch;

  if (
    isSocialSandboxAllowed() &&
    code === "sandbox_ok" &&
    !params.fetchImpl &&
    !getPlatformOAuthConfigStatus(platform).configured
  ) {
    return buildSandboxExchangeResult(platform);
  }

  if (platform === "youtube_shorts") {
    const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? "";
    const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? "";
    const tokenRes = await fetchFn("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });
    if (!tokenRes.ok) {
      throw new Error("Google OAuth token exchange failed. Please retry connecting YouTube.");
    }
    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      token_type?: string;
    };
    if (!tokenData.access_token) {
      throw new Error("Google OAuth did not return an access token.");
    }

    const channelRes = await fetchFn(
      "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
      {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      }
    );
    const channelJson = channelRes.ok
      ? ((await channelRes.json()) as {
          items?: Array<{
            id?: string;
            snippet?: { title?: string; customUrl?: string };
          }>;
        })
      : { items: [] };
    const first = channelJson.items?.[0];
    const handle =
      first?.snippet?.customUrl ||
      (first?.snippet?.title ? `@${first.snippet.title.replace(/\s+/g, "")}` : "@YouTubeChannel");

    return {
      tokens: {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token ?? null,
        tokenType: tokenData.token_type ?? "Bearer",
        scope: tokenData.scope,
      },
      expiresAt: tokenData.expires_in
        ? new Date(Date.now() + tokenData.expires_in * 1000)
        : null,
      scopes: tokenData.scope
        ? tokenData.scope.split(/\s+/).filter(Boolean)
        : getPlatformOAuthScopes(platform),
      accountHandle: handle.startsWith("@") ? handle : `@${handle}`,
      externalAccountId: first?.id ?? "",
      publishCapability: "direct",
      accountMetadata: {
        channelTitle: first?.snippet?.title ?? handle,
        defaultPrivacy: "private",
      },
    };
  }

  if (platform === "instagram_reels") {
    const version = getMetaGraphVersion();
    const appId = process.env.META_APP_ID?.trim() ?? "";
    const appSecret = process.env.META_APP_SECRET?.trim() ?? "";

    const shortRes = await fetchFn(
      `https://graph.facebook.com/${version}/oauth/access_token?` +
        new URLSearchParams({
          client_id: appId,
          client_secret: appSecret,
          redirect_uri: redirectUri,
          code,
        }).toString()
    );
    if (!shortRes.ok) {
      throw new Error("Meta OAuth token exchange failed. Please retry connecting Instagram.");
    }
    const shortJson = (await shortRes.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!shortJson.access_token) {
      throw new Error("Meta OAuth did not return an access token.");
    }

    // Exchange for 60-day long-lived token
    const longRes = await fetchFn(
      `https://graph.facebook.com/${version}/oauth/access_token?` +
        new URLSearchParams({
          grant_type: "fb_exchange_token",
          client_id: appId,
          client_secret: appSecret,
          fb_exchange_token: shortJson.access_token,
        }).toString()
    );
    const longJson = longRes.ok
      ? ((await longRes.json()) as { access_token?: string; expires_in?: number })
      : shortJson;
    const accessToken = longJson.access_token ?? shortJson.access_token;
    const expiresInSec = longJson.expires_in ?? shortJson.expires_in ?? 5184000;

    // Fetch linked Instagram Business/Creator accounts via Pages
    const pagesRes = await fetchFn(
      `https://graph.facebook.com/${version}/me/accounts?fields=id,name,instagram_business_account{id,username,name}&access_token=${encodeURIComponent(accessToken)}`
    );
    if (!pagesRes.ok) {
      throw new Error("Unable to inspect linked Instagram Business or Creator accounts.");
    }
    const pagesJson = (await pagesRes.json()) as {
      data?: Array<{
        id: string;
        name?: string;
        instagram_business_account?: {
          id: string;
          username?: string;
          name?: string;
        };
      }>;
    };

    const availableAccounts: AvailableInstagramAccount[] = [];
    for (const page of pagesJson.data ?? []) {
      const ig = page.instagram_business_account;
      if (ig?.id) {
        const rawHandle = ig.username || ig.name || ig.id;
        availableAccounts.push({
          id: ig.id,
          handle: rawHandle.startsWith("@") ? rawHandle : `@${rawHandle}`,
          name: ig.name,
          pageId: page.id,
        });
      }
    }

    if (availableAccounts.length === 0) {
      throw new Error(
        "No linked Instagram Business or Creator account found. Personal Instagram accounts are not supported by Meta's Graph API."
      );
    }

    const primary = availableAccounts[0];
    return {
      tokens: {
        accessToken,
        tokenType: "Bearer",
        igPageId: primary.pageId,
      },
      expiresAt: new Date(Date.now() + expiresInSec * 1000),
      scopes: getPlatformOAuthScopes(platform),
      accountHandle: primary.handle,
      externalAccountId: primary.id,
      publishCapability: "direct",
      accountMetadata: {
        accountType: "BUSINESS",
        availableAccounts,
      },
    };
  }

  // TikTok OAuth v2 + PKCE
  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim() ?? "";
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim() ?? "";
  const tokenParams = new URLSearchParams({
    client_key: clientKey,
    client_secret: clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });
  if (codeVerifier) {
    tokenParams.set("code_verifier", codeVerifier);
  }

  const tokenRes = await fetchFn("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: tokenParams,
  });
  if (!tokenRes.ok) {
    throw new Error("TikTok OAuth token exchange failed. Please retry connecting TikTok.");
  }
  const tokenJson = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    open_id?: string;
    scope?: string;
    token_type?: string;
  };
  if (!tokenJson.access_token) {
    throw new Error("TikTok OAuth did not return an access token.");
  }

  // Fetch user profile
  const userRes = await fetchFn(
    "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username",
    {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    }
  );
  const userJson = userRes.ok
    ? ((await userRes.json()) as {
        data?: { user?: { open_id?: string; display_name?: string; username?: string } };
      })
    : {};
  const user = userJson.data?.user;
  const rawHandle = user?.username || user?.display_name || "tiktok_creator";

  // Query Creator Info for Direct Post compliance metadata (non-fatal if unavailable)
  let creatorInfo: Record<string, unknown> = {
    privacyLevelOptions: ["SELF_ONLY"],
    maxVideoPostDurationSec: 180,
  };
  try {
    const infoRes = await fetchFn(
      "https://open.tiktokapis.com/v2/post/publish/creator_info/query/",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenJson.access_token}`,
          "content-type": "application/json; charset=UTF-8",
        },
        body: "{}",
      }
    );
    if (infoRes.ok) {
      const infoJson = (await infoRes.json()) as {
        data?: {
          privacy_level_options?: string[];
          max_video_post_duration_sec?: number;
          comment_disabled?: boolean;
          duet_disabled?: boolean;
          stitch_disabled?: boolean;
        };
      };
      if (infoJson.data) {
        creatorInfo = {
          privacyLevelOptions: infoJson.data.privacy_level_options ?? ["SELF_ONLY"],
          maxVideoPostDurationSec: infoJson.data.max_video_post_duration_sec ?? 180,
          commentDisabled: Boolean(infoJson.data.comment_disabled),
          duetDisabled: Boolean(infoJson.data.duet_disabled),
          stitchDisabled: Boolean(infoJson.data.stitch_disabled),
        };
      }
    }
  } catch {
    // Non-fatal fallback to safe defaults
  }

  const grantedScopes = tokenJson.scope
    ? tokenJson.scope.split(/[,\s]+/).filter(Boolean)
    : getPlatformOAuthScopes(platform);
  const hasDirectPost =
    isTikTokDirectPostEnabled() && grantedScopes.includes("video.publish");

  return {
    tokens: {
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token ?? null,
      tokenType: tokenJson.token_type ?? "Bearer",
      scope: tokenJson.scope,
    },
    expiresAt: tokenJson.expires_in
      ? new Date(Date.now() + tokenJson.expires_in * 1000)
      : null,
    scopes: grantedScopes,
    accountHandle: rawHandle.startsWith("@") ? rawHandle : `@${rawHandle}`,
    externalAccountId: user?.open_id ?? tokenJson.open_id ?? "",
    publishCapability: hasDirectPost ? "direct" : "inbox_draft",
    accountMetadata: {
      displayName: user?.display_name ?? rawHandle,
      creatorInfo,
    },
  };
}

export async function markSocialAccountExpired(params: {
  tenantId: string;
  platform: SmmPlatform;
  reason: string;
}): Promise<void> {
  const safeReason = params.reason.slice(0, 300);
  await withTenantRls(params.tenantId, async (tx) => {
    await tx.socialAccountConnection.updateMany({
      where: {
        tenantId: params.tenantId,
        platform: params.platform,
      },
      data: {
        status: "expired",
        lastError: safeReason,
      },
    });
    await publishSmmEvent({
      tenantId: params.tenantId,
      eventType: "smm.account.expired.v1",
      payload: {
        platform: params.platform,
        reason: safeReason,
      },
    });
  });
}

async function refreshAccessTokenForPlatform(params: {
  platform: SmmPlatform;
  tokens: StoredOAuthTokens;
  fetchImpl: SocialFetch;
}): Promise<
  | { ok: true; tokens: StoredOAuthTokens; expiresAt: Date | null }
  | { ok: false; detail: string }
> {
  const { platform, tokens, fetchImpl } = params;

  if (platform === "youtube_shorts") {
    if (!tokens.refreshToken) {
      return { ok: false, detail: "No YouTube refresh token available; reconnect YouTube." };
    }
    const res = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? "",
        client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? "",
        refresh_token: tokens.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!res.ok) {
      return {
        ok: false,
        detail: "YouTube authorization expired or was revoked. Reconnect YouTube in Settings.",
      };
    }
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      token_type?: string;
    };
    if (!data.access_token) {
      return { ok: false, detail: "Google token refresh returned no access token." };
    }
    return {
      ok: true,
      tokens: {
        ...tokens,
        accessToken: data.access_token,
        tokenType: data.token_type ?? tokens.tokenType,
      },
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : null,
    };
  }

  if (platform === "instagram_reels") {
    const version = getMetaGraphVersion();
    const res = await fetchImpl(
      `https://graph.facebook.com/${version}/oauth/access_token?` +
        new URLSearchParams({
          grant_type: "fb_exchange_token",
          client_id: process.env.META_APP_ID?.trim() ?? "",
          client_secret: process.env.META_APP_SECRET?.trim() ?? "",
          fb_exchange_token: tokens.accessToken,
        }).toString()
    );
    if (!res.ok) {
      return {
        ok: false,
        detail: "Instagram authorization expired or was revoked. Reconnect Instagram in Settings.",
      };
    }
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!data.access_token) {
      return { ok: false, detail: "Meta token refresh returned no access token." };
    }
    return {
      ok: true,
      tokens: { ...tokens, accessToken: data.access_token },
      expiresAt: new Date(Date.now() + (data.expires_in ?? 5184000) * 1000),
    };
  }

  // TikTok refresh
  if (!tokens.refreshToken) {
    return { ok: false, detail: "No TikTok refresh token available; reconnect TikTok." };
  }
  const res = await fetchImpl("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY?.trim() ?? "",
      client_secret: process.env.TIKTOK_CLIENT_SECRET?.trim() ?? "",
      grant_type: "refresh_token",
      refresh_token: tokens.refreshToken,
    }),
  });
  if (!res.ok) {
    return {
      ok: false,
      detail: "TikTok authorization expired or was revoked. Reconnect TikTok in Settings.",
    };
  }
  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!data.access_token) {
    return { ok: false, detail: "TikTok token refresh returned no access token." };
  }
  return {
    ok: true,
    tokens: {
      ...tokens,
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? tokens.refreshToken,
    },
    expiresAt: data.expires_in
      ? new Date(Date.now() + data.expires_in * 1000)
      : null,
  };
}

/**
 * Loads and decrypts a workspace's social access token, proactively refreshing
 * before expiry and marking the connection expired on upstream revocation.
 */
export async function getFreshSocialAccessToken(params: {
  tenantId: string;
  platform: SmmPlatform;
  fetchImpl?: SocialFetch;
}): Promise<
  | {
      ok: true;
      accessToken: string;
      connectionId: string;
      externalAccountId: string;
      accountHandle: string;
      publishCapability: string;
      metadata: Record<string, unknown>;
    }
  | {
      ok: false;
      reason: "not_connected" | "expired" | "refresh_failed";
      detail: string;
    }
> {
  const fetchFn = params.fetchImpl ?? fetch;

  const conn = await withTenantRls(params.tenantId, (tx) =>
    tx.socialAccountConnection.findUnique({
      where: {
        tenantId_platform: {
          tenantId: params.tenantId,
          platform: params.platform,
        },
      },
    })
  );

  if (!conn || conn.status === "disconnected" || !conn.encryptedTokens) {
    return {
      ok: false,
      reason: "not_connected",
      detail: `${params.platform} is not connected for this workspace.`,
    };
  }

  if (conn.status === "expired") {
    return {
      ok: false,
      reason: "expired",
      detail: conn.lastError || `${params.platform} authorization has expired.`,
    };
  }

  let tokens: StoredOAuthTokens;
  try {
    tokens = decryptSocialTokens({
      tenantId: params.tenantId,
      platform: params.platform,
      encryptedTokens: conn.encryptedTokens,
    });
  } catch {
    await markSocialAccountExpired({
      tenantId: params.tenantId,
      platform: params.platform,
      reason: "Stored OAuth credentials could not be decrypted. Reconnect account in Settings.",
    });
    return {
      ok: false,
      reason: "expired",
      detail: "Stored OAuth credentials could not be decrypted. Reconnect account in Settings.",
    };
  }

  const metadata = safeJsonParse<Record<string, unknown>>(
    conn.accountMetadataJson,
    {}
  );

  const refreshWindowMs =
    params.platform === "instagram_reels"
      ? REFRESH_BUFFER_IG_MS
      : REFRESH_BUFFER_SHORT_MS;

  const needsRefresh =
    conn.tokenExpiresAt !== null &&
    conn.tokenExpiresAt.getTime() - Date.now() <= refreshWindowMs;

  const isSandboxToken = Boolean(metadata.sandbox) && !params.fetchImpl;

  if (needsRefresh && !isSandboxToken) {
    const refreshed = await refreshAccessTokenForPlatform({
      platform: params.platform,
      tokens,
      fetchImpl: fetchFn,
    });
    if (!refreshed.ok) {
      await markSocialAccountExpired({
        tenantId: params.tenantId,
        platform: params.platform,
        reason: refreshed.detail,
      });
      return {
        ok: false,
        reason: "refresh_failed",
        detail: refreshed.detail,
      };
    }

    const reEncrypted = encryptSocialTokens({
      tenantId: params.tenantId,
      platform: params.platform,
      tokens: refreshed.tokens,
    });

    await withTenantRls(params.tenantId, (tx) =>
      tx.socialAccountConnection.update({
        where: { id: conn.id },
        data: {
          encryptedTokens: reEncrypted,
          tokenExpiresAt: refreshed.expiresAt,
          status: "connected",
          lastError: null,
        },
      })
    );

    tokens = refreshed.tokens;
  }

  return {
    ok: true,
    accessToken: tokens.accessToken,
    connectionId: conn.id,
    externalAccountId: conn.externalAccountId,
    accountHandle: conn.accountHandle,
    publishCapability: conn.publishCapability,
    metadata,
  };
}

/**
 * Returns sanitized connection metadata for all 3 platforms (never exposes encryptedTokens).
 */
export async function listWorkspaceSocialAccounts(
  tenantId: string
): Promise<SanitizedSocialAccount[]> {
  const cutoff = new Date(Date.now() - ROLLING_7D_MS);

  const { rows, igUsedCount } = await withTenantRls(tenantId, async (tx) => {
    const connections = await tx.socialAccountConnection.findMany({
      where: { tenantId },
      select: {
        id: true,
        platform: true,
        accountHandle: true,
        externalAccountId: true,
        status: true,
        publishCapability: true,
        scopesJson: true,
        accountMetadataJson: true,
        tokenExpiresAt: true,
        lastSyncedAt: true,
        lastError: true,
      },
    });

    const igConn = connections.find((c) => c.platform === "instagram_reels");
    const used7d = igConn?.externalAccountId
      ? await tx.instagramHashtagQuota.count({
          where: {
            tenantId,
            igAccountId: igConn.externalAccountId,
            firstQueriedAt: { gte: cutoff },
          },
        })
      : 0;

    return { rows: connections, igUsedCount: used7d };
  });

  const byPlatform = new Map(rows.map((r) => [r.platform, r]));

  return SMM_PLATFORMS.map((platform) => {
    const config = getPlatformOAuthConfigStatus(platform);
    const conn = byPlatform.get(platform);
    const status = (
      conn?.status === "connected" ||
      conn?.status === "expired" ||
      conn?.status === "pending_review"
        ? conn.status
        : "disconnected"
    ) as SanitizedSocialAccount["status"];

    const publishCapability = (
      conn?.publishCapability === "direct" ||
      conn?.publishCapability === "inbox_draft"
        ? conn.publishCapability
        : "none"
    ) as SanitizedSocialAccount["publishCapability"];

    const item: SanitizedSocialAccount = {
      id: conn?.id ?? null,
      platform,
      configured: config.configured,
      sandboxEnabled: config.sandboxEnabled,
      missingEnvVars: config.missingEnvVars,
      status,
      publishCapability: status === "connected" ? publishCapability : "none",
      accountHandle: conn?.accountHandle ?? "",
      externalAccountId: conn?.externalAccountId ?? "",
      scopes: safeJsonParse<string[]>(conn?.scopesJson, []),
      tokenExpiresAt: conn?.tokenExpiresAt?.toISOString() ?? null,
      lastSyncedAt: conn?.lastSyncedAt?.toISOString() ?? null,
      lastError: conn?.lastError ?? null,
      metadata: safeJsonParse<Record<string, unknown>>(
        conn?.accountMetadataJson,
        {}
      ),
    };

    if (platform === "instagram_reels") {
      item.igHashtagBudget = {
        used7d: igUsedCount,
        limit7d: IG_HASHTAG_ROLLING_LIMIT_7D,
        remaining7d: Math.max(0, IG_HASHTAG_ROLLING_LIMIT_7D - igUsedCount),
      };
    }

    return item;
  });
}
