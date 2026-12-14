import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma, withTenantRls } from "@/lib/prisma";
import {
  SESSION_COOKIE_NAME,
  signSessionToken,
} from "@/lib/smm/auth";
import {
  OAUTH_STATE_COOKIE_NAME,
  encryptSocialTokens,
} from "@/lib/smm/social/token-vault";
import {
  exchangePlatformOAuthCode,
  getFreshSocialAccessToken,
  type SocialFetch,
} from "@/lib/smm/social/oauth-providers";
import { GET as listAccountsGet } from "@/app/api/v1/social/accounts/route";
import {
  PATCH as patchAccount,
  DELETE as deleteAccount,
} from "@/app/api/v1/social/accounts/[platform]/route";
import { GET as oauthStartGet } from "@/app/api/v1/social/oauth/[platform]/start/route";
import { GET as oauthCallbackGet } from "@/app/api/v1/social/oauth/[platform]/callback/route";

function makeReq(
  url: string,
  options: {
    method?: string;
    token?: string;
    extraCookies?: Record<string, string>;
    body?: unknown;
  } = {}
): NextRequest {
  const headers = new Headers();
  const cookieParts: string[] = [];
  if (options.token) {
    cookieParts.push(`${SESSION_COOKIE_NAME}=${options.token}`);
  }
  if (options.extraCookies) {
    for (const [k, v] of Object.entries(options.extraCookies)) {
      cookieParts.push(`${k}=${v}`);
    }
  }
  if (cookieParts.length > 0) {
    headers.set("cookie", cookieParts.join("; "));
  }
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new NextRequest(url, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) return null;
  const regex = new RegExp(`${name}=([^;]+)`);
  const match = setCookieHeader.match(regex);
  return match ? match[1] : null;
}

async function main() {
  const prevSandbox = process.env.SMM_SOCIAL_SANDBOX;
  const prevDirectPost = process.env.TIKTOK_DIRECT_POST_ENABLED;
  let wsId = "";

  try {
    process.env.SMM_SOCIAL_SANDBOX = "true";
    delete process.env.TIKTOK_DIRECT_POST_ENABLED;

    const ws = await prisma.workspace.findUnique({
      where: { slug: "msbp-marketing" },
    });
    assert.ok(ws, "Expected seeded msbp-marketing workspace");
    wsId = ws.id;

    // Clean any pre-existing connections in ws for deterministic test state
    await withTenantRls(wsId, async (tx) => {
      await tx.instagramHashtagQuota.deleteMany({ where: { tenantId: wsId } });
      await tx.socialAccountConnection.deleteMany({ where: { tenantId: wsId } });
    });

    const [adminUser, marketerUser] = await withTenantRls(wsId, async (tx) => {
      const a = await tx.workspaceUser.findFirstOrThrow({
        where: { tenantId: wsId, roleName: "workspace_admin", isActive: true },
      });
      const m = await tx.workspaceUser.findFirstOrThrow({
        where: { tenantId: wsId, roleName: "marketer", isActive: true },
      });
      return [a, m];
    });

    const viewerUser = await withTenantRls(wsId, (tx) =>
      tx.workspaceUser.upsert({
        where: {
          tenantId_email: {
            tenantId: wsId,
            email: "oauth-verify-viewer@msbp-smm.io",
          },
        },
        create: {
          tenantId: wsId,
          email: "oauth-verify-viewer@msbp-smm.io",
          firstName: "OAuth",
          lastName: "Viewer",
          roleName: "viewer",
          isActive: true,
        },
        update: { isActive: true, roleName: "viewer" },
      })
    );

    const adminToken = signSessionToken({
      sub: adminUser.id,
      email: adminUser.email,
      name: `${adminUser.firstName} ${adminUser.lastName}`,
      role: "workspace_admin",
      tenant_id: wsId,
      authorized_tenants: [wsId],
    });
    const marketerToken = signSessionToken({
      sub: marketerUser.id,
      email: marketerUser.email,
      name: `${marketerUser.firstName} ${marketerUser.lastName}`,
      role: "marketer",
      tenant_id: wsId,
      authorized_tenants: [wsId],
    });
    const viewerToken = signSessionToken({
      sub: viewerUser.id,
      email: viewerUser.email,
      name: "OAuth Viewer",
      role: "viewer",
      tenant_id: wsId,
      authorized_tenants: [wsId],
    });

    // 1. GET /api/v1/social/accounts returns all 3 platforms for all roles, zero token leaks
    for (const tok of [adminToken, marketerToken, viewerToken]) {
      const res = await listAccountsGet(
        makeReq("http://127.0.0.1:3000/api/v1/social/accounts", { token: tok })
      );
      assert.equal(res.status, 200);
      const rawText = await res.text();
      assert.equal(rawText.includes("encryptedTokens"), false, "Must never expose encryptedTokens");
      assert.equal(rawText.includes("accessToken"), false, "Must never expose accessToken");
      const json = JSON.parse(rawText) as {
        accounts: Array<{
          platform: string;
          status: string;
          igHashtagBudget?: { used7d: number; limit7d: number; remaining7d: number };
        }>;
      };
      assert.equal(json.accounts.length, 3);
      const ig = json.accounts.find((a) => a.platform === "instagram_reels");
      assert.deepEqual(ig?.igHashtagBudget, {
        used7d: 0,
        limit7d: 30,
        remaining7d: 30,
      });
    }
    console.log("  [PASS] Check 1/6: GET /api/v1/social/accounts returns 3 platforms, IG budget, and zero token fields");

    // 2. OAuth start enforces workspace_admin RBAC & sets httpOnly state cookie
    const marketerStart = await oauthStartGet(
      makeReq("http://127.0.0.1:3000/api/v1/social/oauth/youtube_shorts/start", {
        token: marketerToken,
      }),
      { params: Promise.resolve({ platform: "youtube_shorts" }) }
    );
    assert.equal(marketerStart.status, 403);

    const viewerStart = await oauthStartGet(
      makeReq("http://127.0.0.1:3000/api/v1/social/oauth/tiktok/start", {
        token: viewerToken,
      }),
      { params: Promise.resolve({ platform: "tiktok" }) }
    );
    assert.equal(viewerStart.status, 403);

    const adminStart = await oauthStartGet(
      makeReq("http://127.0.0.1:3000/api/v1/social/oauth/tiktok/start", {
        token: adminToken,
      }),
      { params: Promise.resolve({ platform: "tiktok" }) }
    );
    assert.equal(adminStart.status, 307);
    const redirectLocation = adminStart.headers.get("location") ?? "";
    const stateCookie = extractCookieValue(
      adminStart.headers.get("set-cookie"),
      OAUTH_STATE_COOKIE_NAME
    );
    assert.ok(stateCookie, "Expected smm_oauth_state cookie on OAuth start");
    const redirectUrl = new URL(redirectLocation);
    const stateParam = redirectUrl.searchParams.get("state");
    assert.ok(stateParam, "Expected signed state param on redirect");
    console.log("  [PASS] Check 2/6: OAuth start enforces workspace_admin RBAC and issues signed httpOnly state cookie");

    // 3. OAuth callback rejects bad state/cookie; succeeds with valid state, encrypts tokens & sets inbox_draft
    const badCb = await oauthCallbackGet(
      makeReq("http://127.0.0.1:3000/api/v1/social/oauth/tiktok/callback?code=sandbox_ok&state=forged", {
        token: adminToken,
        extraCookies: { [OAUTH_STATE_COOKIE_NAME]: stateCookie },
      }),
      { params: Promise.resolve({ platform: "tiktok" }) }
    );
    assert.equal(badCb.status, 400);

    const goodCb = await oauthCallbackGet(
      makeReq(
        `http://127.0.0.1:3000/api/v1/social/oauth/tiktok/callback?code=sandbox_ok&state=${encodeURIComponent(stateParam)}`,
        {
          token: adminToken,
          extraCookies: { [OAUTH_STATE_COOKIE_NAME]: stateCookie },
        }
      ),
      { params: Promise.resolve({ platform: "tiktok" }) }
    );
    assert.equal(goodCb.status, 307);
    assert.ok(
      (goodCb.headers.get("location") ?? "").includes("/settings?connected=tiktok"),
      "Expected redirect back to /settings?connected=tiktok"
    );

    const savedTt = await withTenantRls(wsId, (tx) =>
      tx.socialAccountConnection.findUnique({
        where: { tenantId_platform: { tenantId: wsId, platform: "tiktok" } },
      })
    );
    assert.ok(savedTt);
    assert.equal(savedTt.status, "connected");
    assert.equal(savedTt.publishCapability, "inbox_draft");
    assert.ok(savedTt.encryptedTokens.startsWith("v1:"), "Tokens must be stored AES-256-GCM encrypted");

    const connectedEvent = await withTenantRls(wsId, (tx) =>
      tx.smmDomainEvent.findFirst({
        where: { tenantId: wsId, eventType: "smm.account.connected.v1" },
        orderBy: { createdAt: "desc" },
      })
    );
    assert.ok(connectedEvent, "Expected smm.account.connected.v1 event");
    assert.equal(
      connectedEvent.payloadJson.includes("sandbox_access"),
      false,
      "Domain event must never leak raw token"
    );
    console.log("  [PASS] Check 3/6: OAuth callback verifies CSRF state, encrypts tokens, sets inbox_draft, and emits event");

    // 4. PATCH /api/v1/social/accounts/[platform] updates YouTube defaultPrivacy & IG active account (admin only)
    // Seed YouTube & IG connections with multi-account metadata
    await withTenantRls(wsId, async (tx) => {
      await tx.socialAccountConnection.upsert({
        where: { tenantId_platform: { tenantId: wsId, platform: "youtube_shorts" } },
        create: {
          tenantId: wsId,
          platform: "youtube_shorts",
          accountHandle: "@MSBPMarketing",
          externalAccountId: "UC_MSBP_TEST",
          status: "connected",
          publishCapability: "direct",
          scopesJson: JSON.stringify(["youtube.upload", "youtube.readonly"]),
          encryptedTokens: encryptSocialTokens({
            tenantId: wsId,
            platform: "youtube_shorts",
            tokens: { accessToken: "yt_acc_1", refreshToken: "yt_ref_1" },
          }),
          accountMetadataJson: JSON.stringify({ defaultPrivacy: "private" }),
          tokenExpiresAt: new Date(Date.now() + 60_000), // expiring in 1 min -> triggers refresh in Check 5
        },
        update: {
          status: "connected",
          publishCapability: "direct",
          tokenExpiresAt: new Date(Date.now() + 60_000),
          accountMetadataJson: JSON.stringify({ defaultPrivacy: "private" }),
          encryptedTokens: encryptSocialTokens({
            tenantId: wsId,
            platform: "youtube_shorts",
            tokens: { accessToken: "yt_acc_1", refreshToken: "yt_ref_1" },
          }),
        },
      });

      await tx.socialAccountConnection.upsert({
        where: { tenantId_platform: { tenantId: wsId, platform: "instagram_reels" } },
        create: {
          tenantId: wsId,
          platform: "instagram_reels",
          accountHandle: "@brand_one",
          externalAccountId: "ig_acc_1",
          status: "connected",
          publishCapability: "direct",
          scopesJson: JSON.stringify(["instagram_basic", "instagram_content_publish"]),
          encryptedTokens: encryptSocialTokens({
            tenantId: wsId,
            platform: "instagram_reels",
            tokens: { accessToken: "ig_acc_tok_1", igPageId: "page_1" },
          }),
          accountMetadataJson: JSON.stringify({
            availableAccounts: [
              { id: "ig_acc_1", handle: "@brand_one", pageId: "page_1" },
              { id: "ig_acc_2", handle: "@brand_two", pageId: "page_2" },
            ],
          }),
          tokenExpiresAt: new Date(Date.now() + 30 * 86_400_000),
        },
        update: {},
      });
    });

    const marketerPatch = await patchAccount(
      makeReq("http://127.0.0.1:3000/api/v1/social/accounts/youtube_shorts", {
        method: "PATCH",
        token: marketerToken,
        body: { defaultPrivacy: "unlisted" },
      }),
      { params: Promise.resolve({ platform: "youtube_shorts" }) }
    );
    assert.equal(marketerPatch.status, 403);

    const adminPatchYt = await patchAccount(
      makeReq("http://127.0.0.1:3000/api/v1/social/accounts/youtube_shorts", {
        method: "PATCH",
        token: adminToken,
        body: { defaultPrivacy: "unlisted" },
      }),
      { params: Promise.resolve({ platform: "youtube_shorts" }) }
    );
    assert.equal(adminPatchYt.status, 200);
    const ytJson = (await adminPatchYt.json()) as {
      account: { metadata: { defaultPrivacy?: string } };
    };
    assert.equal(ytJson.account.metadata.defaultPrivacy, "unlisted");

    const adminPatchIg = await patchAccount(
      makeReq("http://127.0.0.1:3000/api/v1/social/accounts/instagram_reels", {
        method: "PATCH",
        token: adminToken,
        body: { selectedIgAccountId: "ig_acc_2" },
      }),
      { params: Promise.resolve({ platform: "instagram_reels" }) }
    );
    assert.equal(adminPatchIg.status, 200);
    const igJson = (await adminPatchIg.json()) as {
      account: { externalAccountId: string; accountHandle: string };
    };
    assert.equal(igJson.account.externalAccountId, "ig_acc_2");
    assert.equal(igJson.account.accountHandle, "@brand_two");
    console.log("  [PASS] Check 4/6: PATCH accounts updates YouTube privacy & IG multi-account selection with admin RBAC");

    // 5. getFreshSocialAccessToken auto-refreshes expiring token and marks expired on 401/invalid_grant
    process.env.GOOGLE_OAUTH_CLIENT_ID = "test-google-client-id";
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "test-google-client-secret";
    process.env.SMM_SOCIAL_SANDBOX = "false";

    const mockRefreshSuccess: SocialFetch = async () =>
      new Response(
        JSON.stringify({
          access_token: "yt_refreshed_access_token",
          expires_in: 3600,
          token_type: "Bearer",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );

    const freshOk = await getFreshSocialAccessToken({
      tenantId: wsId,
      platform: "youtube_shorts",
      fetchImpl: mockRefreshSuccess,
    });
    assert.equal(freshOk.ok, true);
    if (freshOk.ok) {
      assert.equal(freshOk.accessToken, "yt_refreshed_access_token");
    }

    // Force immediate expiry and simulate revoked refresh token (400 invalid_grant)
    await withTenantRls(wsId, (tx) =>
      tx.socialAccountConnection.update({
        where: { tenantId_platform: { tenantId: wsId, platform: "youtube_shorts" } },
        data: { tokenExpiresAt: new Date(Date.now() - 60_000) },
      })
    );
    const mockRefreshRevoked: SocialFetch = async () =>
      new Response(JSON.stringify({ error: "invalid_grant" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });

    const freshRevoked = await getFreshSocialAccessToken({
      tenantId: wsId,
      platform: "youtube_shorts",
      fetchImpl: mockRefreshRevoked,
    });
    assert.equal(freshRevoked.ok, false);
    const expiredConn = await withTenantRls(wsId, (tx) =>
      tx.socialAccountConnection.findUnique({
        where: { tenantId_platform: { tenantId: wsId, platform: "youtube_shorts" } },
      })
    );
    assert.equal(expiredConn?.status, "expired");
    const expiredEvt = await withTenantRls(wsId, (tx) =>
      tx.smmDomainEvent.findFirst({
        where: { tenantId: wsId, eventType: "smm.account.expired.v1" },
        orderBy: { createdAt: "desc" },
      })
    );
    assert.ok(expiredEvt, "Expected smm.account.expired.v1 event on revoked refresh");

    // Also verify exchangePlatformOAuthCode rejects personal Instagram accounts (no linked business account)
    process.env.META_APP_ID = "test-meta-app";
    process.env.META_APP_SECRET = "test-meta-secret";
    let igCall = 0;
    const mockPersonalIg: SocialFetch = async () => {
      igCall++;
      if (igCall <= 2) {
        return new Response(JSON.stringify({ access_token: "ig_ll_tok", expires_in: 5184000 }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };
    await assert.rejects(
      () =>
        exchangePlatformOAuthCode({
          platform: "instagram_reels",
          code: "meta_code",
          redirectUri: "http://127.0.0.1:3000/api/v1/social/oauth/instagram_reels/callback",
          fetchImpl: mockPersonalIg,
        }),
      /Business or Creator/i
    );
    console.log("  [PASS] Check 5/6: Proactive token refresh, revoked-token expiry event, and personal IG rejection verified");

    // 6. DELETE /api/v1/social/accounts/tiktok enforces admin RBAC, wipes tokens & emits disconnected event
    const viewerDel = await deleteAccount(
      makeReq("http://127.0.0.1:3000/api/v1/social/accounts/tiktok", {
        method: "DELETE",
        token: viewerToken,
      }),
      { params: Promise.resolve({ platform: "tiktok" }) }
    );
    assert.equal(viewerDel.status, 403);

    const adminDel = await deleteAccount(
      makeReq("http://127.0.0.1:3000/api/v1/social/accounts/tiktok", {
        method: "DELETE",
        token: adminToken,
      }),
      { params: Promise.resolve({ platform: "tiktok" }) }
    );
    assert.equal(adminDel.status, 200);
    const wiped = await withTenantRls(wsId, (tx) =>
      tx.socialAccountConnection.findUnique({
        where: { tenantId_platform: { tenantId: wsId, platform: "tiktok" } },
      })
    );
    assert.equal(wiped?.status, "disconnected");
    assert.equal(wiped?.encryptedTokens, "");
    const disconnectedEvt = await withTenantRls(wsId, (tx) =>
      tx.smmDomainEvent.findFirst({
        where: { tenantId: wsId, eventType: "smm.account.disconnected.v1" },
        orderBy: { createdAt: "desc" },
      })
    );
    assert.ok(disconnectedEvt, "Expected smm.account.disconnected.v1 event");
    console.log("  [PASS] Check 6/6: Disconnect enforces workspace_admin RBAC, wipes encryptedTokens, and emits event");
    console.log("\nPhase 2 OAuth & Connected Accounts verification passed (6/6 checks).");
  } finally {
    if (wsId) {
      await withTenantRls(wsId, async (tx) => {
        await tx.socialAccountConnection.deleteMany({ where: { tenantId: wsId } });
        await tx.workspaceUser.deleteMany({
          where: { tenantId: wsId, email: "oauth-verify-viewer@msbp-smm.io" },
        });
      }).catch(() => {});
    }
    if (prevSandbox === undefined) delete process.env.SMM_SOCIAL_SANDBOX;
    else process.env.SMM_SOCIAL_SANDBOX = prevSandbox;
    if (prevDirectPost === undefined) delete process.env.TIKTOK_DIRECT_POST_ENABLED;
    else process.env.TIKTOK_DIRECT_POST_ENABLED = prevDirectPost;
    delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    delete process.env.META_APP_ID;
    delete process.env.META_APP_SECRET;
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("  [FAIL] Phase 2 OAuth verification failed:", err);
  process.exit(1);
});
